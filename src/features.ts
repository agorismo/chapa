import express, { Router, type Request } from "express";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "./db.ts";
import { account, lockUser, premium, published, pathName } from "./profiles.ts";
import { config } from "./config.ts";
import {
  cookieOptions,
  fail,
  field,
  limit,
  matches,
  password,
  signed,
  username,
} from "./auth.ts";
import { mail } from "./mail.ts";
import { billing } from "./billing.ts";
import { admin } from "./moderation.ts";
export { deletionWorker, webhook } from "./billing.ts";

export const features = Router();
features.use(mail, billing, admin);
features.get("/api/account", async (req, res) =>
  res.json(await account(signed(req).id)),
);
features.delete("/api/account", limit(900000, 10), async (req, res) => {
  const a = signed(req),
    secret = password(req.body?.password);
  if (req.body?.confirmation !== "EXCLUIR")
    fail(400, "Digite EXCLUIR para confirmar.");
  await db.begin(async (tx) => {
    const u = await lockUser(tx, a.id);
    if (u.role === "admin")
      fail(403, "Remova a permissão administrativa primeiro.");
    if (!(await matches(secret, u.password_hash)))
      fail(400, "Senha incorreta.");
    await tx`update chapa.users set deleting=true where id=${a.id}`;
    await tx`delete from chapa.sessions where user_id=${a.id}`;
    await tx`insert into chapa.deletions(user_id) values(${a.id}) on conflict do nothing`;
  });
  res
    .clearCookie(config.cookie, cookieOptions)
    .json({ message: "Conta retirada do ar. A exclusão está na fila." });
});
features.post("/api/reports", limit(3600000, 12), async (req, res) => {
  const a = signed(req),
    name = username(req.body?.username),
    reason = field(req.body?.reason, "Motivo", 1000),
    category = req.body?.category;
  if (
    reason.length < 10 ||
    !["spam", "harassment", "fraud", "copyright", "other"].includes(category)
  )
    fail(400, "Confira a categoria e o motivo.");
  const rows =
    await db`insert into chapa.reports(target_id,reporter_id,category,reason) select u.id,${a.id},${category},${reason} from chapa.users u
    where u.username=${name} and ${published} returning id`;
  if (!rows.length) fail(404, "Perfil não encontrado.");
  res.status(201).json({ message: "Denúncia enviada para revisão." });
});
const run = promisify(execFile);
let audioJobs = 0;
async function convertAudio(bytes: Buffer) {
  if (audioJobs >= 2) fail(503, "Conversor ocupado. Tente novamente.");
  audioJobs++;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "chapa-audio-"));
    const input = join(dir, "input.mp3"),
      output = join(dir, "output.mp3");
    await writeFile(input, bytes);
    await run(
      "ffmpeg",
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file",
        "-f",
        "mp3",
        "-i",
        input,
        "-map",
        "0:a:0",
        "-map_metadata",
        "-1",
        "-vn",
        "-t",
        "180",
        "-ac",
        "2",
        "-ar",
        "44100",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        output,
      ],
      { timeout: 45000, maxBuffer: 65536 },
    );
    return await readFile(output);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      fail(503, "Conversor de áudio indisponível.");
    fail(400, "O arquivo não contém áudio MP3 válido.");
  } finally {
    audioJobs--;
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
async function canUpload(req: Request) {
  const a = signed(req),
    u = await account(a.id);
  if (!u.email || u.blocked || u.deleting || !u.premium)
    fail(403, "O upload exige Premium e e-mail confirmado.");
  return a;
}
features.put(
  "/api/account/music",
  async (req, _res, next) => {
    await canUpload(req);
    next();
  },
  limit(900000, 8, { keyGenerator: (req) => String(req.auth!.id) }),
  express.raw({
    type: ["audio/mpeg", "audio/mp3", "application/octet-stream"],
    limit: "12mb",
    inflate: false,
  }),
  async (req, res) => {
    const a = signed(req),
      title = field(req.query.title, "Título", 80);
    if (
      req.query.rights !== "1" ||
      !Buffer.isBuffer(req.body) ||
      !req.body.length
    )
      fail(400, "Confirme os direitos e envie um MP3.");
    const audio = await convertAudio(req.body);
    await db.begin(async (tx) => {
      await lockUser(tx, a.id);
      if (
        !(
          await tx`select id from chapa.users u where id=${a.id} and not blocked and email is not null and ${premium}`
        ).length
      )
        fail(403, "Upload indisponível.");
      await tx`insert into chapa.music(user_id,title,audio) values(${a.id},${title},${audio}) on conflict(user_id) do update
        set title=excluded.title,audio=excluded.audio,id=excluded.id,state='pending',reason=''`;
    });
    res.json({ message: "Música recebida e enviada para revisão." });
  },
);
features.delete("/api/account/music", async (req, res) => {
  await db`delete from chapa.music where user_id=${signed(req).id}`;
  res.json({ message: "Música removida." });
});
features.get("/music/:username", async (req, res) => {
  const [m] =
    await db`select m.audio from chapa.music m join chapa.users u on u.id=m.user_id
    where username=${pathName(req)} and m.audio is not null and ((${published} and ${premium} and m.state='approved') or u.id=${req.auth?.id ?? 0} or ${req.auth?.role === "admin"})`;
  if (!m) fail(404, "Música não encontrada.");
  const buf: Buffer = m.audio;
  res
    .set({ "Cache-Control": "private, no-store", "Accept-Ranges": "bytes" })
    .type("audio/mpeg");
  const range = req.range(buf.length);
  if (range === -1) {
    res.status(416).set("Content-Range", `bytes */${buf.length}`).end();
    return;
  }
  if (Array.isArray(range) && range.type === "bytes" && range.length === 1) {
    const { start, end } = range[0];
    res
      .status(206)
      .set("Content-Range", `bytes ${start}-${end}/${buf.length}`)
      .send(buf.subarray(start, end + 1));
  } else res.send(buf);
});

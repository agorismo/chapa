import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash, scryptSync } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createServer, type AddressInfo } from "node:net";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { SMTPServer } from "smtp-server";
import postgres from "postgres";
import sharp from "sharp";

const run = promisify(execFile);
async function freePort() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}
test("Chapa com HTTP, PostgreSQL e SMTP locais", async (t) => {
  const cleanups: (() => unknown)[] = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const dir = await mkdtemp(join(tmpdir(), "chapa-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const dbPort = await freePort(),
    dbPass = randomBytes(20).toString("hex");
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, "postgres"),
    port: dbPort,
    password: dbPass,
    persistent: false,
    postgresFlags: ["-c", "unix_socket_directories="],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  cleanups.push(() => pg.stop());
  const url = `postgres://postgres:${dbPass}@127.0.0.1:${dbPort}/postgres`;
  const sql = postgres(url);
  cleanups.push(() => sql.end());
  const messages: string[] = [];
  const smtp = new SMTPServer({
    disabledCommands: ["AUTH", "STARTTLS"],
    onData(stream, _session, done) {
      let msg = "";
      stream.on("data", (chunk) => {
        msg += chunk.toString();
      });
      stream.on("end", () => {
        messages.push(msg.replace(/=\r?\n/g, "").replace(/=3D/g, "="));
        done(null);
      });
    },
  });
  const mailPort = await freePort();
  await new Promise<void>((resolve) =>
    smtp.listen(mailPort, "127.0.0.1", resolve),
  );
  cleanups.push(() => new Promise<void>((resolve) => smtp.close(resolve)));
  const port = await freePort(),
    origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    DATABASE_URL: url,
    PORT: String(port),
    APP_ORIGIN: origin,
    HOST: "127.0.0.1",
    NODE_ENV: "test",
    SMTP_URL: `smtp://127.0.0.1:${mailPort}`,
    MAIL_FROM: "chapa@example.test",
    STRIPE_SECRET_KEY: "",
    STRIPE_PRICE_ID: "",
    STRIPE_WEBHOOK_SECRET: "",
  };
  await run(process.execPath, ["scripts/migrate.ts"], { env });
  await run(process.execPath, ["scripts/migrate.ts"], { env });
  const legacyPass = "legacy-password-123";
  const sqlite = join(dir, "legacy.sqlite"),
    source = new DatabaseSync(sqlite);
  source.exec(`create table users(id integer primary key,username text,password_hash text,created_at integer);
    create table profiles(user_id integer primary key,display_name text,bio text,location text,theme text);
    create table links(id integer primary key,user_id integer,title text,url text,position integer);
    create table avatars(user_id integer primary key,image blob,version text);
    create table sessions(token_hash text,user_id integer,csrf_token text,created_at integer,expires_at integer);
    insert into profiles values(7,'Legado','bio','','cyan');insert into links values(1,7,'Site','https://example.com/',0);`);
  const salt = randomBytes(16).toString("hex"),
    raw = randomBytes(32).toString("hex");
  const encoded = scryptSync(legacyPass, salt, 64, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 67108864,
  }).toString("hex");
  source
    .prepare("insert into users values(?,?,?,?)")
    .run(7, "legado", ["scrypt-v1", salt, encoded].join("$"), Date.now());
  source
    .prepare("insert into sessions values(?,?,?,?,?)")
    .run(
      createHash("sha256").update(raw).digest("hex"),
      7,
      "a".repeat(64),
      Date.now(),
      Date.now() + 60000,
    );
  source.close();
  await t.test(
    "importação preserva conta, sessão e links e pode ser repetida",
    async () => {
      await run(process.execPath, ["scripts/import-sqlite.ts", sqlite], {
        env,
      });
      await run(process.execPath, ["scripts/import-sqlite.ts", sqlite], {
        env,
      });
      const [row] = await sql`select id,links from chapa.users`;
      assert.equal(row.id, 7);
      assert.equal(row.links[0].title, "Site");
    },
  );
  const child = spawn(process.execPath, ["src/server.ts"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stderr.on("data", (d) => {
    logs += d;
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
  });
  for (let i = 0; i < 200; i++) {
    if (child.exitCode !== null) throw Error(logs);
    if (
      await fetch(origin + "/api/session")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await delay(40);
  }
  type Login = { cookie: string; csrf: string };
  async function call(
    path: string,
    method = "GET",
    payload?: unknown,
    session?: Login,
    media?: string,
  ) {
    const headers: Record<string, string> = {
      Origin: origin,
      "X-App-Request": "chapa",
    };
    if (session) {
      headers.Cookie = session.cookie;
      headers["X-CSRF-Token"] = session.csrf;
    }
    if (payload !== undefined)
      headers["Content-Type"] = media || "application/json";
    return fetch(origin + path, {
      method,
      headers,
      body:
        payload === undefined
          ? undefined
          : media
            ? (payload as BodyInit)
            : JSON.stringify(payload),
    });
  }
  const credentials = {
    username: "richard_test",
    password: "chapa-test-password",
  };
  async function auth(path: string, payload = credentials) {
    const r = await call(path, "POST", payload);
    assert.ok(r.ok, `login ${r.status}: ${!r.ok ? await r.text() : ""}`);
    return {
      cookie: r.headers.getSetCookie()[0].split(";")[0],
      csrf: (await r.json()).csrf,
    } as Login;
  }
  const login = () => auth("/api/auth/login");
  let user = await auth("/api/auth/register");
  const { id } = await (
    await call("/api/account", "GET", undefined, user)
  ).json();
  let owner: Login;
  await t.test(
    "sessão legada, login antigo, rotas do navegador e módulos",
    async () => {
      const legacy = await (
        await call("/api/session", "GET", undefined, {
          cookie: "chapa_session=" + raw,
          csrf: "",
        })
      ).json();
      assert.equal(legacy.user.username, "legado");
      await auth("/api/auth/login", {
        username: "legado",
        password: legacyPass,
      });
      for (const p of [
        "/",
        "/conta/configuracoes",
        "/admin",
        "/assets/app.js",
        "/assets/features.js",
        "/assets/contracts.js",
        "/legado",
      ])
        assert.equal((await call(p)).status, 200, p);
      assert.equal((await call("/api/profiles/legado")).status, 200);
    },
  );
  const draft = {
    displayName: "Richard",
    bio: "Meu perfil",
    location: "SP",
    theme: "cyan",
    links: [{ title: "Site", url: "https://example.org/" }],
  };
  await t.test(
    "edição privada, CSRF, avatar e controles de publicação",
    async () => {
      assert.equal(
        (await call("/api/me", "PUT", draft, { ...user, csrf: "x" })).status,
        403,
      );
      assert.equal((await call("/api/me", "PUT", draft, user)).status, 200);
      assert.equal(
        (
          await call(
            "/api/me",
            "PUT",
            { ...draft, links: [{ title: "Link", url: "javascript:void(0)" }] },
            user,
          )
        ).status,
        400,
      );
      const png = await sharp({
        create: { width: 6, height: 6, channels: 3, background: "red" },
      })
        .png()
        .toBuffer();
      assert.equal(
        (await call("/api/me/avatar", "PUT", png, user, "image/png")).status,
        200,
      );
      assert.equal((await call("/media/richard_test")).status, 404);
      assert.equal(
        (await call("/media/richard_test", "GET", undefined, user)).headers.get(
          "content-type",
        ),
        "image/webp",
      );
      assert.equal((await call("/api/profiles/richard_test")).status, 404);
      assert.equal(
        (await call("/api/admin/overview", "GET", undefined, user)).status,
        403,
      );
      assert.equal(
        (
          await call(
            "/api/account/music?rights=1&title=T",
            "PUT",
            Buffer.from("empty"),
            user,
            "audio/mpeg",
          )
        ).status,
        403,
      );
    },
  );
  await t.test(
    "confirmação de e-mail, promoção e moderação com nova autenticação",
    async () => {
      const r = await call(
        "/api/account/email",
        "POST",
        { email: "richard@example.test", password: credentials.password },
        user,
      );
      assert.equal(r.status, 200, await r.text());
      const code = messages.at(-1)?.match(/#token=([a-f0-9]{64})/)?.[1];
      assert.ok(code);
      assert.equal(
        (await call("/api/email/verify", "POST", { token: code }, user)).status,
        200,
      );
      const adminUser = await auth("/api/auth/register", {
        username: "moderador",
        password: credentials.password,
      });
      await call(
        "/api/account/email",
        "POST",
        { email: "mod@example.test", password: credentials.password },
        adminUser,
      );
      const modCode = messages.at(-1)!.match(/#token=([a-f0-9]{64})/)![1];
      await call("/api/email/verify", "POST", { token: modCode }, adminUser);
      await run(process.execPath, ["scripts/admin.ts", "grant", "moderador"], {
        env,
      });
      owner = await auth("/api/auth/login", {
        username: "moderador",
        password: credentials.password,
      });
      const target = (
        await (
          await call("/api/admin/users/" + id, "GET", undefined, owner)
        ).json()
      ).account;
      const route = "/api/admin/users/" + id + "/action",
        action = {
          action: "approve",
          key: target.key,
          revision: target.revision,
          reason: "Ok",
        };
      assert.equal((await call(route, "POST", action, owner)).status, 403);
      assert.equal(
        (
          await call(
            "/api/admin/reauth",
            "POST",
            { password: credentials.password },
            owner,
          )
        ).status,
        200,
      );
      assert.equal((await call(route, "POST", action, owner)).status, 200);
      assert.equal((await call(route, "POST", action, owner)).status, 409);
      assert.equal((await call("/api/profiles/richard_test")).status, 200);
      assert.equal(
        (
          await call(
            "/api/reports",
            "POST",
            {
              username: "richard_test",
              category: "other",
              reason: "Revisar este perfil",
            },
            owner,
          )
        ).status,
        201,
      );
      const reports = await (
        await call("/api/admin/reports", "GET", undefined, owner)
      ).json();
      assert.equal(
        (
          await call(
            "/api/admin/reports/" + reports.items[0].id + "/resolve",
            "POST",
            {},
            owner,
          )
        ).status,
        200,
      );
    },
  );
  await t.test(
    "música exige revisão, reproduz intervalos e respeita o fim do Premium",
    async () => {
      // Simula no banco um período já concedido pelo provedor, sem criar cobrança.
      await sql`update chapa.users set subscription_state='active',premium_until=now()+interval '1 hour' where id=${id}`;
      const { stdout: mp3 } = await run(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          "anullsrc",
          "-t",
          "0.25",
          "-f",
          "mp3",
          "pipe:1",
        ],
        { encoding: "buffer" },
      );
      const r = await call(
        "/api/account/music?rights=1&title=Teste",
        "PUT",
        mp3,
        user,
        "audio/mpeg",
      );
      assert.equal(r.status, 200, await r.text());
      assert.equal((await call("/music/richard_test")).status, 404);
      const target = (
        await (
          await call("/api/admin/users/" + id, "GET", undefined, owner)
        ).json()
      ).account;
      const approval = {
        action: "approve_music",
        key: target.key,
        revision: target.revision,
        musicId: target.music.id,
      };
      assert.equal(
        (
          await call(
            "/api/admin/users/" + id + "/action",
            "POST",
            approval,
            owner,
          )
        ).status,
        200,
      );
      const range = await fetch(origin + "/music/richard_test", {
        headers: { Range: "bytes=0-31" },
      });
      assert.equal(range.status, 206);
      assert.equal((await range.arrayBuffer()).byteLength, 32);
      await sql`update chapa.users set premium_until=now() where id=${id}`;
      assert.equal((await call("/music/richard_test")).status, 404);
      assert.equal(
        (await call("/api/billing/checkout", "POST", {}, user)).status,
        503,
      );
    },
  );
  await t.test(
    "recuperação de senha revoga as sessões e exclusão retira o perfil do ar",
    async () => {
      const count = messages.length;
      assert.equal(
        (
          await call("/api/auth/forgot", "POST", {
            email: "richard@example.test",
          })
        ).status,
        200,
      );
      for (let i = 0; i < 100 && messages.length === count; i++)
        await delay(25);
      const reset = messages.at(-1)!.match(/#token=([a-f0-9]{64})/)![1];
      const next = "changed-test-password";
      assert.equal(
        (
          await call("/api/auth/reset", "POST", {
            token: reset,
            password: next,
          })
        ).status,
        200,
      );
      assert.equal(
        (
          await call("/api/auth/reset", "POST", {
            token: reset,
            password: next,
          })
        ).status,
        400,
      );
      assert.equal((await call("/api/me", "GET", undefined, user)).status, 401);
      credentials.password = next;
      user = await login();
      assert.equal(
        (
          await call(
            "/api/account",
            "DELETE",
            { password: next, confirmation: "EXCLUIR" },
            user,
          )
        ).status,
        200,
      );
      assert.equal((await call("/api/profiles/richard_test")).status, 404);
      await run(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "const {deletionWorker}=await import('./src/billing.ts');await deletionWorker();await (await import('./src/db.ts')).db.end()",
        ],
        { env },
      );
      assert.equal(
        (await sql`select id from chapa.users where id=${id}`).length,
        0,
      );
    },
  );
});

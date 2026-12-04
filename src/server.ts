import express, {
  type ErrorRequestHandler,
  type RequestHandler,
} from "express";
import helmet from "helmet";
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import { config } from "./config.ts";
import { db } from "./db.ts";
import {
  signed,
  hash,
  matches,
  dummy,
  cookieOptions,
  issue,
  makeSession,
  password,
  username,
  usernamePattern,
  linkURL,
  field,
  loadAuth,
  limit,
  fail,
  token,
} from "./auth.ts";
import { edit, profile, pathName, published } from "./profiles.ts";
import { features, deletionWorker, webhook } from "./features.ts";

const app = express();
app.disable("x-powered-by");
if (process.env.TRUST_PROXY)
  app.set(
    "trust proxy",
    process.env.TRUST_PROXY.split(",").map((v) => v.trim()),
  );
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'"],
        mediaSrc: ["'self'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: config.secure ? [] : null,
      },
    },
    strictTransportSecurity: config.secure ? { maxAge: 31536000 } : false,
    referrerPolicy: { policy: "same-origin" },
  }),
);
app.post(
  "/api/billing/webhook",
  express.raw({ type: "application/json", limit: "256kb" }),
  webhook,
);
app.use(["/api", "/media", "/music"], limit(60000, 180), loadAuth);
app.use(
  "/api",
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      (req.get("Origin") !== config.origin ||
        req.get("X-App-Request") !== "chapa")
    )
      fail(403, "Origem não autorizada.");
    next();
  },
  express.json({ limit: "64kb", inflate: false }),
);
const authLimit = limit(900000, 20);
const reserved = new Set(
  "api assets media music admin conta cadastro entrar painel login logout register settings support privacy terms".split(
    " ",
  ),
);
app.get("/api/session", (req, res) =>
  res.json(
    req.auth
      ? { user: { username: req.auth.username }, csrf: req.auth.csrf }
      : { user: null, csrf: null },
  ),
);
app.post("/api/auth/register", authLimit, async (req, res) => {
  const name = username(req.body?.username),
    value = password(req.body?.password);
  if (reserved.has(name))
    fail(409, "Esse nome de usuário não está disponível.");
  const encoded = await hash(value);
  const result = await db.begin(async (tx) => {
    const [u] =
      await tx`insert into chapa.users(username,password_hash,display_name) values(${name},${encoded},${name}) returning id`;
    return makeSession(tx, req, u.id, name);
  });
  issue(res, result, 201);
});
app.post(
  "/api/auth/login",
  authLimit,
  limit(900000, 10, {
    skipSuccessfulRequests: true,
    keyGenerator: (req) =>
      String(req.body?.username || "")
        .trim()
        .toLowerCase()
        .slice(0, 24),
  }),
  async (req, res) => {
    const name = username(req.body?.username),
      value = password(req.body?.password);
    const [u] =
      await db`select id,password_hash from chapa.users where username=${name} and not deleting`;
    const ok = await matches(value, u?.password_hash || dummy);
    if (!u || !ok) fail(401, "Usuário ou senha incorretos.");
    const result = await db.begin(async (tx) => {
      if (
        !(
          await tx`select id from chapa.users where id=${u.id} and password_hash=${u.password_hash} and not deleting for update`
        ).length
      )
        fail(401, "Entre novamente.");
      return makeSession(tx, req, u.id, name);
    });
    issue(res, result);
  },
);
app.post("/api/auth/logout", async (req, res) => {
  await db`delete from chapa.sessions where token_hash=${signed(req).token_hash}`;
  res.clearCookie(config.cookie, cookieOptions).json({ ok: true });
});
app.put("/api/me/password", authLimit, async (req, res) => {
  const a = signed(req),
    current = password(req.body?.currentPassword),
    next = password(req.body?.newPassword);
  const [u] = await db`select password_hash from chapa.users where id=${a.id}`;
  if (!u || !(await matches(current, u.password_hash)))
    fail(400, "A senha atual está incorreta.");
  const encoded = await hash(next);
  const result = await db.begin(async (tx) => {
    if (
      !(
        await tx`update chapa.users set password_hash=${encoded} where id=${a.id} and password_hash=${u.password_hash} and not deleting returning id`
      ).length
    )
      fail(409, "Entre novamente.");
    await tx`delete from chapa.email_tokens where user_id=${a.id} and kind='reset'`;
    await tx`delete from chapa.sessions where user_id=${a.id}`;
    return makeSession(tx, req, a.id, a.username);
  });
  issue(res, result);
});
app.get("/api/me", async (req, res) =>
  res.json(await profile(signed(req).username, true)),
);
app.put("/api/me", async (req, res) => {
  const a = signed(req),
    b = req.body || {};
  const name = field(b.displayName, "Nome", 40),
    bio = field(b.bio, "Bio", 160, false),
    loc = field(b.location, "Localização", 60, false);
  if (
    !["violet", "rose", "cyan"].includes(b.theme) ||
    !Array.isArray(b.links) ||
    b.links.length > 8
  )
    fail(400, "Confira o tema e os oito links permitidos.");
  const links = b.links.map((l: { title?: unknown; url?: unknown } | null) => ({
    title: field(l?.title, "Título", 40),
    url: linkURL(l?.url),
  }));
  await db.begin(async (tx) => {
    await edit(tx, a.id);
    await tx`update chapa.users set display_name=${name},bio=${bio},location=${loc},theme=${b.theme},links=${tx.json(links)} where id=${a.id}`;
  });
  res.json(await profile(a.username, true));
});
let imageJobs = 0;
app.put(
  "/api/me/avatar",
  (req, _res, next) => {
    signed(req);
    next();
  },
  limit(900000, 15, { keyGenerator: (req) => String(req.auth!.id) }),
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "2mb",
    inflate: false,
  }),
  async (req, res) => {
    const a = signed(req);
    if (!Buffer.isBuffer(req.body) || !req.body.length)
      fail(415, "Envie JPG, PNG ou WebP.");
    if (imageJobs >= 2) fail(503, "Servidor ocupado.");
    let image: Buffer;
    imageJobs++;
    try {
      const pipeline = sharp(req.body, {
        limitInputPixels: 16_000_000,
        pages: 1,
      });
      const meta = await pipeline.metadata();
      if (
        !["jpeg", "png", "webp"].includes(meta.format) ||
        (meta.pages || 1) > 1
      )
        fail(400, "Envie uma imagem estática.");
      image = await pipeline
        .rotate()
        .resize(256, 256, { fit: "cover" })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      fail(400, "Imagem inválida. Use até 16 megapixels.");
    } finally {
      imageJobs--;
    }
    await db.begin(async (tx) => {
      await edit(tx, a.id);
      await tx`insert into chapa.avatars values(${a.id},${image},${token().slice(0, 16)})
        on conflict(user_id) do update set image=excluded.image,version=excluded.version`;
    });
    res.json(await profile(a.username, true));
  },
);
app.delete("/api/me/avatar", async (req, res) => {
  const a = signed(req);
  await db.begin(async (tx) => {
    await edit(tx, a.id);
    await tx`delete from chapa.avatars where user_id=${a.id}`;
  });
  res.json(await profile(a.username, true));
});
app.get("/api/profiles/:username", async (req, res) =>
  res.json(await profile(pathName(req))),
);
app.get("/media/:username", async (req, res) => {
  const [row] =
    await db`select image from chapa.avatars a join chapa.users u on u.id=a.user_id
    where u.username=${pathName(req)} and (${published} or u.id=${req.auth?.id ?? 0} or ${req.auth?.role === "admin"})`;
  res.set("Cache-Control", "private, no-store");
  if (!row) {
    res.status(404).end();
    return;
  }
  res.type("image/webp").send(row.image);
});
app.use(features);
app.use("/api", (_req, res) =>
  res.status(404).json({ error: "Endpoint não encontrado." }),
);
const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
app.use(
  "/assets",
  express.static(path("../dist/client/"), { index: false }),
  express.static(path("../public/"), { index: false }),
);
app.get("/favicon.ico", (_req, res) => res.status(204).end());
const shell: RequestHandler = (_req, res) => {
  res.set("Cache-Control", "no-cache").sendFile(path("../public/index.html"));
};
app.get(
  [
    "/",
    "/cadastro",
    "/entrar",
    "/painel",
    "/admin",
    "/conta/configuracoes",
    "/conta/recuperar",
    "/conta/redefinir",
    "/conta/verificar",
  ],
  shell,
);
app.get("/:username", async (req, res, next) => {
  const name = pathName(req);
  const exists =
    usernamePattern.test(name) &&
    (
      await db`select 1 from chapa.users u where username=${name} and ${published}`
    ).length;
  if (exists && name !== req.params.username) {
    res.redirect(308, "/" + name);
    return;
  }
  res.status(exists ? 200 : 404);
  shell(req, res, next);
});
app.use((_req, res) => res.status(404).send("Página não encontrada."));
const errors: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status =
    err.code === "23505"
      ? 409
      : Number.isInteger(err.status) && err.status >= 400 && err.status <= 599
        ? err.status
        : 500;
  if (status >= 500) console.error("Falha na requisição", err.code || err.name);
  const msg =
    status === 500
      ? "Erro interno. Tente novamente."
      : err.code === "23505"
        ? "Esse registro já existe."
        : err.type === "entity.parse.failed"
          ? "JSON inválido."
          : err.message;
  res.status(status).json({ error: msg });
};
app.use(errors);
await db`select 1 from chapa.users limit 0`;
const server = app.listen(config.port, config.host, () =>
  console.log("Chapa disponível em", config.origin),
);
const periodic = setInterval(
  () =>
    void deletionWorker().catch(() =>
      console.error("Falha na manutenção do Chapa."),
    ),
  60000,
);
periodic.unref();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    clearInterval(periodic);
    server.close(() => void db.end());
  });

import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import Database from "better-sqlite3";
import sharp from "sharp";

import {
  createHash,
  randomBytes,
  scrypt as nodeScrypt,
  timingSafeEqual
} from "node:crypto";

import { promisify } from "node:util";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "127.0.0.1";
const PRODUCTION = process.env.NODE_ENV === "production";

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("PORT precisa ser uma porta válida.");
}

const originURL = new URL(
  process.env.APP_ORIGIN || `http://localhost:${PORT}`
);

if (
  !["http:", "https:"].includes(originURL.protocol) ||
  originURL.username ||
  originURL.password ||
  originURL.pathname !== "/" ||
  originURL.search ||
  originURL.hash
) {
  throw new Error("APP_ORIGIN deve conter apenas protocolo, domínio e porta.");
}

if (PRODUCTION && originURL.protocol !== "https:") {
  throw new Error("Em produção, APP_ORIGIN precisa usar HTTPS.");
}

const APP_ORIGIN = originURL.origin;
const SECURE_COOKIE = originURL.protocol === "https:";
const COOKIE_NAME = SECURE_COOKIE
  ? "__Host-chapa"
  : "chapa_session";

const SESSION_DURATION = 7 * 24 * 60 * 60 * 1000;

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: SECURE_COOKIE,
  sameSite: "lax",
  path: "/"
};

const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_]{2,23}$/;
const THEMES = new Set(["violet", "cyan", "rose"]);

const RESERVED_NAMES = new Set([
  "api",
  "assets",
  "media",
  "admin",
  "cadastro",
  "entrar",
  "painel",
  "login",
  "logout",
  "register",
  "settings",
  "support",
  "privacy",
  "terms"
]);

process.umask(0o077);

const DATA_DIR = resolve(ROOT, process.env.DATA_DIR || "data");
mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(join(DATA_DIR, "app.sqlite"));

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profiles (
    user_id INTEGER PRIMARY KEY
      REFERENCES users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    theme TEXT NOT NULL DEFAULT 'violet'
      CHECK (theme IN ('violet', 'cyan', 'rose'))
  );

  CREATE TABLE IF NOT EXISTS links (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL
      REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    position INTEGER NOT NULL,
    UNIQUE(user_id, position)
  );

  CREATE TABLE IF NOT EXISTS avatars (
    user_id INTEGER PRIMARY KEY
      REFERENCES users(id) ON DELETE CASCADE,
    image BLOB NOT NULL,
    version TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL
      REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS sessions_user_id
    ON sessions(user_id);

  CREATE INDEX IF NOT EXISTS sessions_expires_at
    ON sessions(expires_at);
`);

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function textField(value, label, maxLength, required = false) {
  if (typeof value !== "string") {
    throw httpError(400, `${label}: valor inválido.`);
  }

  const result = value.trim();

  if (required && !result) {
    throw httpError(400, `${label} é obrigatório.`);
  }

  if (result.length > maxLength) {
    throw httpError(
      400,
      `${label} deve ter no máximo ${maxLength} caracteres.`
    );
  }

  return result;
}

function usernameField(value) {
  const username = textField(value, "Usuário", 24, true).toLowerCase();

  if (!USERNAME_PATTERN.test(username)) {
    throw httpError(
      400,
      "Use de 3 a 24 caracteres: letras, números e _. Não comece com _."
    );
  }

  return username;
}

function passwordField(value) {
  if (
    typeof value !== "string" ||
    value.length < 12 ||
    value.length > 128
  ) {
    throw httpError(400, "A senha deve ter entre 12 e 128 caracteres.");
  }

  return value;
}

function linkURL(value) {
  const input = textField(value, "URL", 2048, true);

  if (/[\u0000-\u001f\u007f]/.test(input)) {
    throw httpError(400, "A URL contém caracteres inválidos.");
  }

  let url;

  try {
    url = new URL(input);
  } catch {
    throw httpError(400, "Informe uma URL completa, começando com https://.");
  }

  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw httpError(400, "Use uma URL HTTP ou HTTPS sem credenciais.");
  }

  if (url.href.length > 2048) {
    throw httpError(400, "A URL é muito longa.");
  }

  return url.href;
}

function randomToken() {
  return randomBytes(32).toString("hex");
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

/*
 * A sessão é aleatória. Apenas seu hash é salvo no banco.
 * O token CSRF é separado da credencial de sessão.
 */
function readSessionToken(req) {
  const cookie = (req.headers.cookie || "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));

  const token = cookie?.slice(COOKIE_NAME.length + 1) || "";

  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function validCsrf(received, expected) {
  return (
    typeof received === "string" &&
    /^[a-f0-9]{64}$/.test(received) &&
    timingSafeEqual(
      Buffer.from(received, "hex"),
      Buffer.from(expected, "hex")
    )
  );
}

/*
 * scrypt: N=2^15, r=8, p=3.
 * Limitamos o número de operações concorrentes para conter uso de memória.
 */
const scrypt = promisify(nodeScrypt);
let passwordJobs = 0;

async function derivePassword(password, salt) {
  if (passwordJobs >= 2) {
    throw httpError(503, "Servidor ocupado. Tente novamente em instantes.");
  }

  passwordJobs += 1;

  try {
    return await scrypt(password, salt, 64, {
      N: 32768,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024
    });
  } finally {
    passwordJobs -= 1;
  }
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = await derivePassword(password, salt);

  return `scrypt-v1$${salt}$${hash.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  const [version, salt, encodedHash] = storedHash.split("$");

  if (
    version !== "scrypt-v1" ||
    !/^[a-f0-9]{32}$/.test(salt || "") ||
    !/^[a-f0-9]{128}$/.test(encodedHash || "")
  ) {
    return false;
  }

  const actual = await derivePassword(password, salt);
  const expected = Buffer.from(encodedHash, "hex");

  return timingSafeEqual(actual, expected);
}

// Também executamos scrypt quando o usuário não existe.
const DUMMY_HASH = await hashPassword(randomToken());

function createSession(req, res, userId) {
  const token = randomToken();
  const csrf = randomToken();
  const now = Date.now();
  const oldToken = readSessionToken(req);

  db.transaction(() => {
    if (oldToken) {
      db.prepare("DELETE FROM sessions WHERE token_hash = ?")
        .run(tokenHash(oldToken));
    }

    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);

    // Mantém, no máximo, quatro sessões anteriores e a nova.
    db.prepare(`
      DELETE FROM sessions
      WHERE user_id = ?
        AND token_hash NOT IN (
          SELECT token_hash FROM sessions
          WHERE user_id = ?
          ORDER BY created_at DESC
          LIMIT 4
        )
    `).run(userId, userId);

    db.prepare(`
      INSERT INTO sessions (
        token_hash, user_id, csrf_token, created_at, expires_at
      ) VALUES (?, ?, ?, ?, ?)
    `).run(
      tokenHash(token),
      userId,
      csrf,
      now,
      now + SESSION_DURATION
    );
  })();

  res.cookie(COOKIE_NAME, token, {
    ...COOKIE_OPTIONS,
    maxAge: SESSION_DURATION
  });

  const user = db.prepare(
    "SELECT username FROM users WHERE id = ?"
  ).get(userId);

  return {
    user: { username: user.username },
    csrf
  };
}

function readProfile(username) {
  const row = db.prepare(`
    SELECT
      u.id,
      u.username,
      p.display_name,
      p.bio,
      p.location,
      p.theme,
      a.version AS avatar_version
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE u.username = ?
  `).get(username);

  if (!row) return null;

  const links = db.prepare(`
    SELECT title, url FROM links
    WHERE user_id = ?
    ORDER BY position ASC
  `).all(row.id);

  return {
    username: row.username,
    displayName: row.display_name,
    bio: row.bio,
    location: row.location,
    theme: row.theme,
    avatarUrl: row.avatar_version
      ? `/media/${row.username}?v=${row.avatar_version}`
      : "",
    links
  };
}

const app = express();
app.disable("x-powered-by");

const trustedProxies = process.env.TRUST_PROXY
  ?.split(",")
  .map((value) => value.trim())
  .filter(Boolean);

if (trustedProxies?.length) {
  app.set("trust proxy", trustedProxies);
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      scriptSrcAttr: ["'none'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'"],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      upgradeInsecureRequests: SECURE_COOKIE ? [] : null
    }
  },
  strictTransportSecurity: SECURE_COOKIE
    ? { maxAge: 31536000 }
    : false,
  referrerPolicy: { policy: "no-referrer" }
}));

function limiter(windowMs, limit, message, extra = {}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: message },
    ...extra
  });
}

app.use(
  ["/api", "/media"],
  limiter(60_000, 180, "Muitas requisições. Aguarde um pouco.")
);

const authLimiter = limiter(
  15 * 60_000,
  20,
  "Muitas tentativas de acesso. Aguarde 15 minutos."
);

const accountLoginLimiter = limiter(
  15 * 60_000,
  10,
  "Muitas tentativas para este usuário. Aguarde 15 minutos.",
  {
    skipSuccessfulRequests: true,
    keyGenerator: (req) => {
      const username = req.body?.username;

      return typeof username === "string"
        ? username.trim().toLowerCase().slice(0, 24)
        : "invalid-user";
    }
  }
);

const uploadLimiter = limiter(
  15 * 60_000,
  15,
  "Limite de alterações de avatar atingido. Tente mais tarde.",
  {
    keyGenerator: (req) => String(req.auth.user_id)
  }
);

app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");

  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    if (
      req.get("Origin") !== APP_ORIGIN ||
      req.get("X-App-Request") !== "chapa"
    ) {
      return next(httpError(403, "Origem da requisição não autorizada."));
    }
  }

  next();
});

app.use("/api", express.json({
  limit: "64kb",
  inflate: false
}));

app.use("/api", (req, res, next) => {
  req.auth = null;

  const token = readSessionToken(req);

  if (token) {
    req.auth = db.prepare(`
      SELECT
        s.token_hash,
        s.user_id,
        s.csrf_token,
        u.username
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(tokenHash(token), Date.now()) || null;
  }

  next();
});

function requireUser(req, res, next) {
  if (!req.auth) {
    return next(httpError(401, "Sua sessão expirou. Entre novamente."));
  }

  if (!["GET", "HEAD"].includes(req.method)) {
    if (!validCsrf(req.get("X-CSRF-Token"), req.auth.csrf_token)) {
      return next(httpError(
        403,
        "Sessão de segurança desatualizada. Recarregue a página."
      ));
    }
  }

  next();
}

app.get("/api/session", (req, res) => {
  res.json(req.auth
    ? {
        user: { username: req.auth.username },
        csrf: req.auth.csrf_token
      }
    : {
        user: null,
        csrf: null
      }
  );
});

app.post("/api/auth/register", authLimiter, async (req, res) => {
  const username = usernameField(req.body?.username);
  const password = passwordField(req.body?.password);

  if (RESERVED_NAMES.has(username)) {
    throw httpError(409, "Esse nome de usuário não está disponível.");
  }

  if (db.prepare("SELECT id FROM users WHERE username = ?").get(username)) {
    throw httpError(409, "Esse nome de usuário já está em uso.");
  }

  const passwordHash = await hashPassword(password);

  const userId = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO users (username, password_hash, created_at)
      VALUES (?, ?, ?)
    `).run(username, passwordHash, Date.now());

    const id = Number(result.lastInsertRowid);

    db.prepare(`
      INSERT INTO profiles (user_id, display_name)
      VALUES (?, ?)
    `).run(id, username);

    return id;
  })();

  res.status(201).json(createSession(req, res, userId));
});

app.post(
  "/api/auth/login",
  authLimiter,
  accountLoginLimiter,
  async (req, res) => {
    const username = usernameField(req.body?.username);
    const password = passwordField(req.body?.password);

    const user = db.prepare(
      "SELECT id, password_hash FROM users WHERE username = ?"
    ).get(username);

    const valid = await verifyPassword(
      password,
      user?.password_hash || DUMMY_HASH
    );

    if (!user || !valid) {
      throw httpError(401, "Usuário ou senha incorretos.");
    }

    res.json(createSession(req, res, user.id));
  }
);

app.post("/api/auth/logout", requireUser, (req, res) => {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?")
    .run(req.auth.token_hash);

  res.clearCookie(COOKIE_NAME, COOKIE_OPTIONS);
  res.json({ ok: true });
});

app.get("/api/me", requireUser, (req, res) => {
  res.json(readProfile(req.auth.username));
});

app.put("/api/me", requireUser, (req, res) => {
  const body = req.body || {};

  const displayName = textField(body.displayName, "Nome", 40, true);
  const bio = textField(body.bio, "Bio", 160);
  const location = textField(body.location, "Localização", 60);

  if (!THEMES.has(body.theme)) {
    throw httpError(400, "Tema inválido.");
  }

  if (!Array.isArray(body.links) || body.links.length > 8) {
    throw httpError(400, "Você pode cadastrar até oito links.");
  }

  const links = body.links.map((link) => ({
    title: textField(link?.title, "Título do link", 40, true),
    url: linkURL(link?.url)
  }));

  /*
   * O proprietário vem SOMENTE da sessão.
   * Não aceitamos userId ou username do navegador para escolher quem editar.
   */
  const userId = req.auth.user_id;

  db.transaction(() => {
    db.prepare(`
      UPDATE profiles
      SET display_name = ?, bio = ?, location = ?, theme = ?
      WHERE user_id = ?
    `).run(displayName, bio, location, body.theme, userId);

    db.prepare("DELETE FROM links WHERE user_id = ?").run(userId);

    const insertLink = db.prepare(`
      INSERT INTO links (user_id, title, url, position)
      VALUES (?, ?, ?, ?)
    `);

    links.forEach((link, position) => {
      insertLink.run(userId, link.title, link.url, position);
    });
  })();

  res.json(readProfile(req.auth.username));
});

app.put(
  "/api/me/password",
  requireUser,
  authLimiter,
  async (req, res) => {
    const currentPassword = passwordField(req.body?.currentPassword);
    const newPassword = passwordField(req.body?.newPassword);

    const user = db.prepare(
      "SELECT password_hash FROM users WHERE id = ?"
    ).get(req.auth.user_id);

    if (!await verifyPassword(currentPassword, user.password_hash)) {
      throw httpError(400, "A senha atual está incorreta.");
    }

    const newHash = await hashPassword(newPassword);

    db.transaction(() => {
      const result = db.prepare(`
        UPDATE users
        SET password_hash = ?
        WHERE id = ? AND password_hash = ?
      `).run(newHash, req.auth.user_id, user.password_hash);

      if (!result.changes) {
        throw httpError(409, "A senha já foi alterada. Entre novamente.");
      }

      db.prepare("DELETE FROM sessions WHERE user_id = ?")
        .run(req.auth.user_id);
    })();

    // Revoga as sessões anteriores e entrega uma sessão nova.
    res.json(createSession(req, res, req.auth.user_id));
  }
);

let imageJobs = 0;

app.put(
  "/api/me/avatar",
  requireUser,
  uploadLimiter,
  express.raw({
    type: ["image/jpeg", "image/png", "image/webp"],
    limit: "2mb",
    inflate: false
  }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      throw httpError(415, "Envie uma imagem JPG, PNG ou WebP.");
    }

    if (imageJobs >= 2) {
      throw httpError(503, "Servidor ocupado. Tente enviar novamente.");
    }

    let image;
    imageJobs += 1;

    try {
      const pipeline = sharp(req.body, {
        limitInputPixels: 16_000_000,
        pages: 1
      });

      const metadata = await pipeline.metadata();

      if (
        !["jpeg", "png", "webp"].includes(metadata.format) ||
        (metadata.pages || 1) > 1
      ) {
        throw httpError(400, "Use uma imagem estática JPG, PNG ou WebP.");
      }

      image = await pipeline
        .rotate()
        .resize(256, 256, { fit: "cover" })
        .webp({ quality: 82 })
        .toBuffer();
    } catch (error) {
      if (error.status) throw error;

      throw httpError(
        400,
        "Imagem inválida ou grande demais. Limite: 16 megapixels."
      );
    } finally {
      imageJobs -= 1;
    }

    db.prepare(`
      INSERT INTO avatars (user_id, image, version)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        image = excluded.image,
        version = excluded.version
    `).run(
      req.auth.user_id,
      image,
      randomBytes(8).toString("hex")
    );

    res.json(readProfile(req.auth.username));
  }
);

app.delete("/api/me/avatar", requireUser, (req, res) => {
  db.prepare("DELETE FROM avatars WHERE user_id = ?")
    .run(req.auth.user_id);

  res.json(readProfile(req.auth.username));
});

app.get("/api/profiles/:username", (req, res) => {
  const username = req.params.username.toLowerCase();

  if (!USERNAME_PATTERN.test(username)) {
    throw httpError(404, "Perfil não encontrado.");
  }

  const profile = readProfile(username);

  if (!profile) {
    throw httpError(404, "Perfil não encontrado.");
  }

  res.json(profile);
});

app.get("/media/:username", (req, res) => {
  const row = db.prepare(`
    SELECT a.image
    FROM avatars a
    JOIN users u ON u.id = a.user_id
    WHERE u.username = ?
  `).get(req.params.username.toLowerCase());

  if (!row) {
    return res.status(404).end();
  }

  res
    .set("Cache-Control", "public, max-age=300")
    .type("image/webp")
    .send(row.image);
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Endpoint não encontrado." });
});

app.use("/assets", express.static(join(ROOT, "public"), {
  dotfiles: "deny",
  index: false,
  maxAge: 0
}));

app.get("/favicon.ico", (req, res) => res.status(204).end());

function sendApp(req, res) {
  res.set("Cache-Control", "no-cache");
  res.sendFile(join(ROOT, "public", "index.html"));
}

app.get(["/", "/cadastro", "/entrar", "/painel"], sendApp);

app.get("/:username", (req, res) => {
  const username = req.params.username.toLowerCase();

  const exists = USERNAME_PATTERN.test(username) &&
    db.prepare("SELECT id FROM users WHERE username = ?").get(username);

  if (exists && req.params.username !== username) {
    return res.redirect(308, `/${username}`);
  }

  res.status(exists ? 200 : 404);
  sendApp(req, res);
});

app.use((req, res) => {
  res.status(404).type("text").send("Página não encontrada.");
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const message = String(error.message || "");

  if (message.includes("PUBLISHING_LOCKED")) {
    return res.status(403).json({
      error:
        "Publicação indisponível. Confirme seu e-mail e verifique se a conta está suspensa."
    });
  }

  if (message.includes("ACCOUNT_DELETING")) {
    return res.status(403).json({
      error: "A exclusão desta conta está em andamento."
    });
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return res.status(409).json({
      error: "Esse registro já existe. Confira os dados e tente novamente."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      error: "Arquivo ou conteúdo maior que o limite permitido."
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "O conteúdo enviado não é um JSON válido."
    });
  }

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("Erro na requisição:", error.code || error.name);
  }

  return res.status(status).json({
    error:
      status === 500
        ? "Erro interno. Tente novamente."
        : error.message
  });
});app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const message = String(error.message || "");

  if (message.includes("PUBLISHING_LOCKED")) {
    return res.status(403).json({
      error:
        "Publicação indisponível. Confirme seu e-mail e verifique se a conta está suspensa."
    });
  }

  if (message.includes("ACCOUNT_DELETING")) {
    return res.status(403).json({
      error: "A exclusão desta conta está em andamento."
    });
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return res.status(409).json({
      error: "Esse registro já existe. Confira os dados e tente novamente."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      error: "Arquivo ou conteúdo maior que o limite permitido."
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "O conteúdo enviado não é um JSON válido."
    });
  }

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("Erro na requisição:", error.code || error.name);
  }

  return res.status(status).json({
    error:
      status === 500
        ? "Erro interno. Tente novamente."
        : error.message
  });
});app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const message = String(error.message || "");

  if (message.includes("PUBLISHING_LOCKED")) {
    return res.status(403).json({
      error:
        "Publicação indisponível. Confirme seu e-mail e verifique se a conta está suspensa."
    });
  }

  if (message.includes("ACCOUNT_DELETING")) {
    return res.status(403).json({
      error: "A exclusão desta conta está em andamento."
    });
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return res.status(409).json({
      error: "Esse registro já existe. Confira os dados e tente novamente."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      error: "Arquivo ou conteúdo maior que o limite permitido."
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "O conteúdo enviado não é um JSON válido."
    });
  }

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("Erro na requisição:", error.code || error.name);
  }

  return res.status(status).json({
    error:
      status === 500
        ? "Erro interno. Tente novamente."
        : error.message
  });
});app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const message = String(error.message || "");

  if (message.includes("PUBLISHING_LOCKED")) {
    return res.status(403).json({
      error:
        "Publicação indisponível. Confirme seu e-mail e verifique se a conta está suspensa."
    });
  }

  if (message.includes("ACCOUNT_DELETING")) {
    return res.status(403).json({
      error: "A exclusão desta conta está em andamento."
    });
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return res.status(409).json({
      error: "Esse registro já existe. Confira os dados e tente novamente."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      error: "Arquivo ou conteúdo maior que o limite permitido."
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "O conteúdo enviado não é um JSON válido."
    });
  }

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("Erro na requisição:", error.code || error.name);
  }

  return res.status(status).json({
    error:
      status === 500
        ? "Erro interno. Tente novamente."
        : error.message
  });
});app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);

  const message = String(error.message || "");

  if (message.includes("PUBLISHING_LOCKED")) {
    return res.status(403).json({
      error:
        "Publicação indisponível. Confirme seu e-mail e verifique se a conta está suspensa."
    });
  }

  if (message.includes("ACCOUNT_DELETING")) {
    return res.status(403).json({
      error: "A exclusão desta conta está em andamento."
    });
  }

  if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
    return res.status(409).json({
      error: "Esse registro já existe. Confira os dados e tente novamente."
    });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      error: "Arquivo ou conteúdo maior que o limite permitido."
    });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "O conteúdo enviado não é um JSON válido."
    });
  }

  const status =
    Number.isInteger(error.status) &&
    error.status >= 400 &&
    error.status <= 599
      ? error.status
      : 500;

  if (status >= 500) {
    console.error("Erro na requisição:", error.code || error.name);
  }

  return res.status(status).json({
    error:
      status === 500
        ? "Erro interno. Tente novamente."
        : error.message
  });
});

const cleanupTimer = setInterval(() => {
  try {
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?")
      .run(Date.now());
  } catch (error) {
    console.error("Falha ao limpar sessões:", error);
  }
}, 10 * 60_000);

cleanupTimer.unref();

const server = app.listen(PORT, HOST, () => {
  console.log(`chapa disponível em ${APP_ORIGIN}`);
});

let closing = false;

function shutdown() {
  if (closing) return;
  closing = true;

  clearInterval(cleanupTimer);

  const deadline = setTimeout(() => {
    console.error("Encerramento forçado após o limite de espera.");
    process.exit(1);
  }, 60_000);

  deadline.unref();

  server.close(async () => {
    try {
      await features.close();
      db.close();

      clearTimeout(deadline);
      process.exit(0);
    } catch (error) {
      console.error("Falha no encerramento:", error.code || error.name);
      process.exit(1);
    }
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction, CookieOptions } from "express";
import { rateLimit, type Options } from "express-rate-limit";
import { db, type Tx } from "./db.ts";
import { config } from "./config.ts";

export function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}
export function field(
  value: unknown,
  label: string,
  max: number,
  required = true,
) {
  if (
    typeof value !== "string" ||
    value.trim().length > max ||
    (required && !value.trim())
  )
    fail(400, `${label} inválido.`);
  return value.trim();
}
export const usernamePattern = /^[a-z0-9][a-z0-9_]{2,23}$/;
export function username(value: unknown) {
  const name = field(value, "Usuário", 24).toLowerCase();
  if (!usernamePattern.test(name))
    fail(400, "Use de 3 a 24 letras, números e _. Não comece com _.");
  return name;
}
export function password(value: unknown) {
  if (typeof value !== "string" || value.length < 12 || value.length > 128)
    fail(400, "A senha deve ter entre 12 e 128 caracteres.");
  return value;
}
export function linkURL(value: unknown) {
  const input = field(value, "URL", 2048);
  const u = URL.parse(input);
  if (
    !u ||
    !["https:", "http:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    /[\u0000-\u001f\u007f]/.test(input) ||
    u.href.length > 2048
  )
    fail(400, "Use uma URL HTTP ou HTTPS sem credenciais.");
  return u.href;
}
export const token = () => randomBytes(32).toString("hex");
export const digest = (raw: string) =>
  createHash("sha256").update(raw).digest("hex");
let jobs = 0;
async function derive(value: string, salt: string) {
  if (jobs >= 2) fail(503, "Servidor ocupado. Tente novamente.");
  jobs++;
  try {
    return await new Promise<Buffer>((resolve, reject) =>
      scrypt(
        value,
        salt,
        64,
        { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
        (err, hash) => (err ? reject(err) : resolve(hash)),
      ),
    );
  } finally {
    jobs--;
  }
}
export async function hash(value: string) {
  const salt = randomBytes(16).toString("hex");
  return ["scrypt-v1", salt, (await derive(value, salt)).toString("hex")].join(
    "$",
  );
}
export async function matches(value: string, hash: string) {
  const [version, salt, encoded] = hash.split("$");
  return (
    version === "scrypt-v1" &&
    /^[a-f0-9]{32}$/.test(salt) &&
    /^[a-f0-9]{128}$/.test(encoded) &&
    timingSafeEqual(await derive(value, salt), Buffer.from(encoded, "hex"))
  );
}
export const dummy = await hash(token());
export const limit = (
  windowMs: number,
  max: number,
  extra: Partial<Options> = {},
) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Muitas tentativas. Aguarde um pouco." },
    ...extra,
  });
export type Auth = {
  id: number;
  username: string;
  role: string;
  csrf: string;
  token_hash: string;
  reauth: boolean;
};
declare global {
  namespace Express {
    interface Request {
      auth?: Auth;
    }
  }
}
export const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: config.secure,
  sameSite: "lax",
  path: "/",
};
function sessionHash(req: Request) {
  const cookie = (req.headers.cookie || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(config.cookie + "="));
  const raw = cookie?.slice(config.cookie.length + 1);
  return raw && /^[a-f0-9]{64}$/.test(raw) ? digest(raw) : null;
}
export async function loadAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  const h = sessionHash(req);
  if (h)
    [req.auth] = await db<
      Auth[]
    >`select u.id,u.username,u.role,s.csrf,s.token_hash, coalesce(s.reauth_until>now(),false) reauth
    from chapa.sessions s join chapa.users u on u.id=s.user_id where token_hash=${h} and expires_at>now() and not deleting`;
  next();
}
export function signed(req: Request) {
  if (!req.auth) fail(401, "Sua sessão expirou. Entre novamente.");
  if (!["GET", "HEAD"].includes(req.method)) {
    const csrf = req.get("X-CSRF-Token") || "";
    if (
      !/^[0-9a-f]{64}$/.test(csrf) ||
      !timingSafeEqual(Buffer.from(csrf), Buffer.from(req.auth.csrf))
    )
      fail(403, "Recarregue a página e tente novamente.");
  }
  return req.auth;
}
export async function makeSession(
  tx: Tx,
  req: Request,
  id: number,
  username: string,
) {
  await tx`select id from chapa.users where id=${id} for update`;
  const raw = token(),
    csrf = token();
  await tx`delete from chapa.sessions where token_hash=${sessionHash(req)} or
    (user_id=${id} and token_hash not in (select token_hash from chapa.sessions where user_id=${id} and expires_at>now() order by created_at desc, token_hash limit 4))`;
  await tx`insert into chapa.sessions(token_hash,user_id,csrf) values(${digest(raw)},${id},${csrf})`;
  return { raw, session: { user: { username }, csrf } };
}
export function issue(
  res: Response,
  result: Awaited<ReturnType<typeof makeSession>>,
  status = 200,
) {
  res
    .cookie(config.cookie, result.raw, {
      ...cookieOptions,
      maxAge: 7 * 86400000,
    })
    .status(status)
    .json(result.session);
}

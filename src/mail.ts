import { Router } from "express";
import nodemailer from "nodemailer";
import { config } from "./config.ts";
import { db } from "./db.ts";
import {
  digest,
  fail,
  field,
  hash,
  limit,
  matches,
  password,
  signed,
  token,
} from "./auth.ts";
import { lockUser } from "./profiles.ts";

export const mail = Router();
const transport =
  process.env.SMTP_URL && process.env.MAIL_FROM
    ? nodemailer.createTransport(process.env.SMTP_URL)
    : null;
function email(value: unknown) {
  const address = field(value, "E-mail", 254).toLowerCase();
  if (!/^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/.test(address))
    fail(400, "E-mail inválido.");
  return address;
}
async function deliver(kind: "verify" | "reset", address: string, raw: string) {
  if (!transport) fail(503, "O envio de e-mail ainda não foi configurado.");
  const verify = kind === "verify";
  await transport.sendMail({
    from: process.env.MAIL_FROM,
    to: address,
    subject: verify
      ? "Confirme seu e-mail no Chapa"
      : "Redefina sua senha no Chapa",
    text: `Abra o endereço para ${verify ? "confirmar seu e-mail" : "redefinir sua senha"} em até 30 minutos.\n\n${config.origin}/conta/${verify ? "verificar" : "redefinir"}#token=${raw}`,
  });
}
const throttle = limit(900000, 12);
mail.post("/api/account/email", throttle, async (req, res) => {
  const a = signed(req),
    address = email(req.body?.email),
    secret = password(req.body?.password);
  if (!transport) fail(503, "O envio de e-mail ainda não foi configurado.");
  const raw = token();
  await db.begin(async (tx) => {
    const u = await lockUser(tx, a.id);
    if (!(await matches(secret, u.password_hash)))
      fail(400, "Senha incorreta.");
    await tx`update chapa.users set pending_email=${address} where id=${a.id}`;
    await tx`insert into chapa.email_tokens values(${a.id},'verify',${digest(raw)},${address},now()+interval '30 minutes')
      on conflict(user_id,kind) do update set token_hash=excluded.token_hash,email=excluded.email,expires_at=excluded.expires_at`;
  });
  try {
    await deliver("verify", address, raw);
  } catch {
    await db`insert into chapa.mail_failures(user_id) values(${a.id})`;
    fail(503, "Falha no envio. Tente novamente.");
  }
  res.json({
    message: "Confira sua caixa de entrada para confirmar o endereço.",
  });
});
mail.post("/api/email/verify", throttle, async (req, res) => {
  const a = signed(req),
    raw = field(req.body?.token, "Token", 64);
  await db.begin(async (tx) => {
    const u = await lockUser(tx, a.id);
    const [t] =
      await tx`delete from chapa.email_tokens where kind='verify' and user_id=${a.id} and token_hash=${digest(raw)} and expires_at>now() returning email`;
    if (!t || t.email !== u.pending_email)
      fail(400, "Link inválido ou expirado.");
    await tx`update chapa.users set email=${t.email},pending_email=null where id=${a.id}`;
    await tx`delete from chapa.email_tokens where user_id=${a.id} and kind='reset'`;
  });
  res.json({ message: "E-mail confirmado." });
});
mail.post("/api/auth/forgot", throttle, async (req, res) => {
  const address = email(req.body?.email),
    raw = token();
  if (!transport) fail(503, "O envio de e-mail ainda não foi configurado.");
  const [row] =
    await db`insert into chapa.email_tokens(user_id,kind,token_hash,email,expires_at)
    select id,'reset',${digest(raw)},email,now()+interval '30 minutes' from chapa.users where email=${address} and not deleting
    on conflict(user_id,kind) do update set token_hash=excluded.token_hash,email=excluded.email,expires_at=excluded.expires_at returning user_id`;
  if (row)
    void deliver("reset", address, raw)
      .catch(async () => {
        await db`insert into chapa.mail_failures(user_id) values(${row.user_id})`;
      })
      .catch(() => console.error("Falha ao registrar envio."));
  res.json({
    message:
      "Se este e-mail estiver vinculado a uma conta, você receberá instruções.",
  });
});
mail.post("/api/auth/reset", throttle, async (req, res) => {
  const raw = field(req.body?.token, "Token", 64),
    value = password(req.body?.password);
  await db.begin(async (tx) => {
    const [u] =
      await tx`select u.id from chapa.users u join chapa.email_tokens t on t.user_id=u.id
      where t.kind='reset' and t.token_hash=${digest(raw)} and t.email=u.email and t.expires_at>now() and not u.deleting for update of u`;
    if (!u) fail(400, "Link inválido ou expirado.");
    const removed =
      await tx`delete from chapa.email_tokens where user_id=${u.id} and kind='reset' and token_hash=${digest(raw)} returning user_id`;
    if (!removed.length) fail(400, "Link inválido ou expirado.");
    await tx`update chapa.users set password_hash=${await hash(value)} where id=${u.id}`;
    await tx`delete from chapa.sessions where user_id=${u.id}`;
    await tx`delete from chapa.email_tokens where user_id=${u.id}`;
  });
  res.json({ message: "Senha redefinida. Entre com a nova senha." });
});

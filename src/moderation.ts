import { Router, type Request } from "express";
import { db, type Tx } from "./db.ts";
import { signed, fail, field, matches, password, limit } from "./auth.ts";
import { account, profile, lockUser } from "./profiles.ts";

export const admin = Router();
admin.use("/api/admin", (req, _res, next) => {
  if (signed(req).role !== "admin")
    fail(403, "Acesso administrativo necessário.");
  next();
});
function id(value: unknown) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
    fail(400, "Identificador inválido.");
  return n;
}
async function recent(tx: Tx, req: Request) {
  const a = signed(req);
  if (
    !(
      await tx`select 1 from chapa.sessions s join chapa.users u on u.id=s.user_id where s.token_hash=${a.token_hash}
    and u.role='admin' and not u.deleting and s.reauth_until>now() and s.expires_at>now() for share of s,u`
    ).length
  )
    fail(403, "Confirme sua senha no painel.");
  return a;
}
admin.post("/api/admin/reauth", limit(900000, 10), async (req, res) => {
  const a = signed(req),
    secret = password(req.body?.password);
  const [u] = await db`select password_hash from chapa.users where id=${a.id}`;
  if (!u || !(await matches(secret, u.password_hash)))
    fail(403, "Senha incorreta.");
  await db`update chapa.sessions set reauth_until=now()+interval '5 minutes' where token_hash=${a.token_hash}`;
  res.json({ message: "Ações autorizadas por cinco minutos." });
});
admin.get("/api/admin/overview", async (_req, res) => {
  const [[counts], deletions, audit] = await Promise.all([
    db`select count(*)::int as users,count(*) filter(where review='pending' and not deleting)::int as "pendingProfiles",
      (select count(*)::int from chapa.music where state='pending') as "pendingMusic",
      (select count(*)::int from chapa.reports where not resolved) as reports,
      (select count(*)::int from chapa.mail_failures) as "failedMail",
      (select count(*)::int from chapa.deletions) as "deletionJobs" from chapa.users`,
    db`select username,attempts,last_error from chapa.deletions d join chapa.users u on u.id=d.user_id order by retry_at limit 50`,
    db`select a.action,a.reason,a.created_at,t.username target,b.username actor from chapa.audit a
      left join chapa.users t on t.id=a.target_id left join chapa.users b on b.id=a.actor_id order by a.id desc limit 50`,
  ]);
  res.json({ counts, deletions, audit });
});
admin.get("/api/admin/users", async (req, res) => {
  const before = req.query.before ? id(req.query.before) : null,
    q = field(req.query.q ?? "", "Busca", 24, false).toLowerCase();
  const rows =
    await db`select u.id,username,review,blocked,deleting,m.state music_state from chapa.users u left join chapa.music m on m.user_id=u.id
    where (${before}::integer is null or u.id<${before}) and starts_with(username,${q}) order by u.id desc limit 26`;
  res.json({
    items: rows.slice(0, 25),
    next: rows.length > 25 ? rows[24].id : null,
  });
});
admin.get("/api/admin/reports", async (req, res) => {
  const before = req.query.before ? id(req.query.before) : null;
  const rows =
    await db`select r.id,target_id,username,category,reason,r.created_at from chapa.reports r join chapa.users u on u.id=target_id
    where not resolved and (${before}::integer is null or r.id<${before}) order by r.id desc limit 26`;
  res.json({
    items: rows.slice(0, 25),
    next: rows.length > 25 ? rows[24].id : null,
  });
});
admin.post("/api/admin/reports/:id/resolve", async (req, res) => {
  await db.begin(async (tx) => {
    const a = await recent(tx, req);
    const [row] =
      await tx`update chapa.reports set resolved=true where id=${id(req.params.id)} and not resolved returning target_id`;
    if (row)
      await tx`insert into chapa.audit(actor_id,target_id,action) values(${a.id},${row.target_id},'resolve_report')`;
  });
  res.json({ ok: true });
});
admin.get("/api/admin/users/:id", async (req, res) => {
  const u = await account(id(req.params.id));
  res.json({ account: u, profile: await profile(u.username, true) });
});
admin.post("/api/admin/users/:id/action", async (req, res) => {
  const target = id(req.params.id),
    b = req.body || {},
    reason = field(b.reason ?? "", "Motivo", 500, false);
  await db.begin(async (tx) => {
    const a = await recent(tx, req),
      u = await lockUser(tx, target);
    if (b.key !== u.account_key || b.revision !== u.revision)
      fail(409, "O perfil mudou. Abra a revisão novamente.");
    if (b.action === "approve_music" || b.action === "reject_music") {
      const approved = b.action === "approve_music";
      const [row] =
        await tx`update chapa.music set state=${approved ? "approved" : "rejected"},reason=${reason},
        audio=case when ${approved} then audio else null end where user_id=${target} and id::text=${String(b.musicId)} and audio is not null returning id`;
      if (!row) fail(409, "A música mudou. Abra a revisão novamente.");
    } else if (b.action === "approve" || b.action === "reject") {
      if (b.action === "approve" && !u.email)
        fail(409, "O e-mail ainda não foi confirmado.");
      await tx`update chapa.users set review=${b.action === "approve" ? "approved" : "rejected"},review_reason=${reason} where id=${target}`;
    } else if (b.action === "suspend" || b.action === "restore") {
      await tx`update chapa.users set blocked=${b.action === "suspend"} where id=${target}`;
    } else fail(400, "Ação inválida.");
    await tx`update chapa.users set revision=revision+1 where id=${target}`;
    await tx`insert into chapa.audit(actor_id,target_id,action,reason) values(${a.id},${target},${b.action},${reason})`;
  });
  res.json({ ok: true });
});

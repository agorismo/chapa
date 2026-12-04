import { db, type Tx } from "./db.ts";
import { fail } from "./auth.ts";
import type { Request } from "express";

export const billingEnabled = Boolean(
  process.env.STRIPE_SECRET_KEY &&
  process.env.STRIPE_PRICE_ID &&
  process.env.STRIPE_WEBHOOK_SECRET,
);
export async function account(id: number) {
  const [a] =
    await db`select u.id,username,role,email,legacy_published as "legacyPublished",pending_email as "pendingEmail",review,review_reason as "reviewReason",revision,
    account_key as key,blocked,deleting,customer is not null as "hasCustomer",subscription_state as "subscriptionState",
    premium_until as "premiumUntil", ${billingEnabled}::boolean as "billingEnabled",
    coalesce(subscription_state in ('active','trialing') and premium_until>now(),false) as premium,
    (select jsonb_build_object('id',m.id,'title',m.title,'state',m.state,'reason',m.reason,
      'url',case when m.audio is not null then '/music/'||u.username||'?v='||m.id end)
     from chapa.music m where m.user_id=u.id) as music from chapa.users u where u.id=${id}`;
  if (!a) fail(404, "Conta não encontrada.");
  return a;
}
export const published = db`(u.email is not null or u.legacy_published) and u.review='approved' and not u.blocked and not u.deleting`;
export const premium = db`u.subscription_state in ('active','trialing') and u.premium_until>now()`;
export async function profile(name: string, privateView = false) {
  const [row] =
    await db`select u.username,u.display_name as "displayName",u.bio,u.location,u.theme,u.links,
    coalesce('/media/'||u.username||'?v='||a.version,'') as "avatarUrl",
    coalesce(${premium},false) as premium,
    case when m.state='approved' and ${premium} then '/music/'||u.username||'?v='||m.id end as "musicUrl",
    m.title as "musicTitle" from chapa.users u left join chapa.avatars a on a.user_id=u.id
    left join chapa.music m on m.user_id=u.id and m.state='approved' and ${premium}
    where u.username=${name} and (${privateView} or (${published}))`;
  if (!row) fail(404, "Perfil não encontrado.");
  return row;
}
export async function lockUser(tx: Tx, id: number) {
  const [u] = await tx`select * from chapa.users where id=${id} for update`;
  if (!u || u.deleting) fail(403, "Conta indisponível.");
  return u;
}
export async function edit(tx: Tx, id: number) {
  const u = await lockUser(tx, id);
  if (u.blocked) fail(403, "A publicação está suspensa.");
  await tx`update chapa.users set legacy_published=false,review='pending',review_reason='',revision=revision+1 where id=${id}`;
  return u;
}
export function pathName(req: Request) {
  return String(req.params.username).toLowerCase();
}

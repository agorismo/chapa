import Stripe from "stripe";
import { Router, type RequestHandler } from "express";
import { account, billingEnabled, lockUser } from "./profiles.ts";
import { db, type Tx } from "./db.ts";
import { fail, signed, limit } from "./auth.ts";
import { config } from "./config.ts";

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY, {
      timeout: 10000,
      maxNetworkRetries: 1,
    })
  : null;
function provider() {
  if (!stripe || !billingEnabled) fail(503, "Cobrança ainda não configurada.");
  return stripe;
}
async function refresh(tx: Tx, id: number, customer: string) {
  const subscriptions = await provider().subscriptions.list({
    customer,
    status: "all",
    limit: 100,
  });
  const candidates = subscriptions.data.filter((s) =>
    s.items.data.some((i) => i.price.id === process.env.STRIPE_PRICE_ID),
  );
  const subscription =
    candidates.find((s) => ["active", "trialing"].includes(s.status)) ||
    candidates[0];
  const period = subscription?.items.data.find(
    (i) => i.price.id === process.env.STRIPE_PRICE_ID,
  )?.current_period_end;
  const state = subscription?.status || "none";
  await tx`update chapa.users set subscription_state=${state},premium_until=${period ? new Date(period * 1000) : null} where id=${id}`;
  return state;
}
export const billing = Router();
billing.use("/api/billing", limit(60000, 15));
billing.post("/api/billing/refresh", async (req, res) => {
  const a = signed(req);
  await db.begin(async (tx) => {
    const u = await lockUser(tx, a.id);
    if (u.customer) await refresh(tx, a.id, u.customer);
  });
  res.json(await account(a.id));
});
billing.post("/api/billing/checkout", async (req, res) => {
  const a = signed(req);
  const url = await db.begin(async (tx) => {
    const u = await lockUser(tx, a.id);
    if (!u.email || u.blocked || u.review !== "approved")
      fail(403, "Confirme seu e-mail e aguarde a aprovação.");
    const service = provider();
    let customer: string = u.customer;
    if (!customer) {
      const record = await service.customers.create(
        { email: u.email, metadata: { chapa: u.account_key } },
        { idempotencyKey: "customer-" + u.account_key },
      );
      customer = record.id;
      await tx`update chapa.users set customer=${customer} where id=${a.id}`;
    }
    const state = await refresh(tx, a.id, customer);
    if (!["none", "canceled", "incomplete_expired"].includes(state))
      fail(409, "Acesse o portal da sua assinatura.");
    if (u.checkout_url && new Date(u.checkout_until) > new Date())
      return u.checkout_url;
    const checkout = await service.checkout.sessions.create(
      {
        customer,
        mode: "subscription",
        line_items: [{ price: process.env.STRIPE_PRICE_ID!, quantity: 1 }],
        success_url: config.origin + "/conta/configuracoes?checkout=retorno",
        cancel_url: config.origin + "/conta/configuracoes",
      },
      {
        idempotencyKey:
          "checkout-" +
          u.account_key +
          "-" +
          String(
            u.checkout_until?.getTime() ?? Math.floor(Date.now() / 86400000),
          ),
      },
    );
    await tx`update chapa.users set checkout_url=${checkout.url},checkout_until=${new Date(checkout.expires_at * 1000)} where id=${a.id}`;
    return checkout.url;
  });
  res.json({ url });
});
billing.post("/api/billing/portal", async (req, res) => {
  const a = signed(req);
  const [u] =
    await db`select customer from chapa.users where id=${a.id} and not deleting`;
  if (!u?.customer) fail(400, "Cliente de cobrança não encontrado.");
  const portal = await provider().billingPortal.sessions.create({
    customer: u.customer,
    return_url: config.origin + "/conta/configuracoes",
  });
  res.json({ url: portal.url });
});
export const webhook: RequestHandler = async (req, res) => {
  const service = provider();
  let event: Stripe.Event;
  try {
    event = service.webhooks.constructEvent(
      req.body,
      req.get("stripe-signature") || "",
      process.env.STRIPE_WEBHOOK_SECRET!,
    );
  } catch {
    fail(400, "Assinatura de webhook inválida.");
  }
  if (
    event.type.startsWith("customer.subscription.") ||
    event.type === "checkout.session.completed" ||
    event.type === "invoice.paid" ||
    event.type === "invoice.payment_failed"
  ) {
    const object = event.data.object;
    if ("customer" in object && typeof object.customer === "string") {
      const customer = object.customer;
      await db.begin(async (tx) => {
        const [u] =
          await tx`select id from chapa.users where customer=${customer} and not deleting for update`;
        if (u) await refresh(tx, u.id, customer);
      });
    }
  }
  res.json({ received: true });
};
export async function deletionWorker() {
  await db`delete from chapa.sessions where expires_at<=now()`;
  await db`delete from chapa.email_tokens where expires_at<=now()`;
  for (let i = 0; i < 10; i++) {
    const processed = await db.begin(async (tx) => {
      const [job] =
        await tx`select d.user_id,u.customer from chapa.deletions d join chapa.users u on u.id=d.user_id
        where retry_at<=now() order by retry_at limit 1 for update of d skip locked`;
      if (!job) return false;
      try {
        if (job.customer) {
          try {
            await provider().customers.del(job.customer);
          } catch (e) {
            if (!(
              e instanceof Stripe.errors.StripeInvalidRequestError &&
              e.code === "resource_missing"
            ))
              throw e;
          }
        }
      } catch {
        await tx`update chapa.deletions set attempts=attempts+1,last_error='Cobrança indisponível.',retry_at=now()+interval '5 minutes' where user_id=${job.user_id}`;
        return true;
      }
      await tx`delete from chapa.users where id=${job.user_id} and deleting`;
      return true;
    });
    if (!processed) break;
  }
}

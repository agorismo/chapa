import { db } from "../src/db.ts";
const [action, input] = process.argv.slice(2);
try {
  if (!["grant", "revoke"].includes(action) || !input)
    throw new Error("Uso: npm run admin -- grant|revoke usuario");
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(239819312)`;
    const [u] =
      await tx`select * from chapa.users where username=${input.trim().toLowerCase()} for update`;
    if (!u || u.deleting) throw new Error("Conta indisponível.");
    const role = action === "grant" ? "admin" : "user";
    if (u.role === role) return;
    if (action === "grant" && (!u.email || u.blocked))
      throw new Error("Confirme o e-mail e verifique a suspensão da conta.");
    if (
      action === "revoke" &&
      !(
        await tx`select 1 from chapa.users where role='admin' and not deleting and id<>${u.id} limit 1`
      ).length
    )
      throw new Error("Promova outro administrador antes de remover o último.");
    await tx`update chapa.users set role=${role} where id=${u.id}`;
    await tx`delete from chapa.sessions where user_id=${u.id}`;
    await tx`insert into chapa.audit(target_id,action) values(${u.id},${action + "_admin"})`;
  });
  console.log("Permissão conferida.");
} finally {
  await db.end();
}

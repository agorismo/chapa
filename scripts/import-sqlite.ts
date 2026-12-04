import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { createHash } from "node:crypto";
import { db } from "../src/db.ts";

const filename = process.argv[2];
if (!filename) throw new Error("Uso: npm run db:import -- /caminho/app.sqlite");
const source = new DatabaseSync(filename, { readOnly: true });
type Row = Record<string, SQLOutputValue>;
const canonical = ["users", "profiles", "links", "avatars", "sessions"];
const digest = createHash("sha256");
function number(row: Row, key: string) {
  const value = Number(row[key]);
  if (!Number.isSafeInteger(value))
    throw new Error("Número inválido em " + key);
  return value;
}
function string(row: Row, key: string) {
  if (typeof row[key] !== "string") throw new Error("Texto inválido em " + key);
  return row[key];
}
try {
  source.exec("BEGIN");
  const tables = source
    .prepare(
      "select name from sqlite_master where type='table' and name not like 'sqlite_%'",
    )
    .all()
    .map((v) => String(v.name));
  if (
    canonical.some((n) => !tables.includes(n)) ||
    tables.some((n) => !canonical.includes(n))
  ) {
    throw new Error(
      "O esquema não corresponde ao SQLite desta versão do Chapa. A importação foi interrompida antes de alterar o destino.",
    );
  }
  // Uma única leitura consistente também inclui os dados presentes no WAL.
  for (const table of canonical) {
    digest.update(table);
    for (const row of source
      .prepare(`select * from ${table} order by rowid`)
      .iterate()) {
      for (const value of Object.values(row)) {
        const bytes =
          value instanceof Uint8Array
            ? Buffer.from(value)
            : Buffer.from(JSON.stringify(value));
        digest.update(String(bytes.byteLength) + ":").update(bytes);
      }
    }
  }
  const fingerprint = digest.digest("hex");
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(239819313)`;
    await tx`lock table chapa.users in share row exclusive mode`;
    if (
      (
        await tx`select 1 from chapa.legacy_imports where fingerprint=${fingerprint}`
      ).length
    ) {
      console.log("Esta cópia já foi importada.");
      return;
    }
    if ((await tx`select 1 from chapa.users limit 1`).length)
      throw new Error(
        "O destino já possui contas. A importação exige um destino vazio.",
      );
    if (source.prepare("pragma foreign_key_check").get())
      throw new Error("O SQLite contém referências inválidas.");
    const userCount = source.prepare("select count(*) total from users").get()!
      .total;
    const profiles = source.prepare(
      "select u.*,p.display_name,p.bio,p.location,p.theme from users u join profiles p on p.user_id=u.id order by u.id",
    );
    const links = source.prepare(
      "select title,url from links where user_id=? order by position",
    );
    let count = 0;
    for (const u of profiles.iterate()) {
      const id = number(u, "id"),
        items = links
          .all(id)
          .map((l) => ({ title: string(l, "title"), url: string(l, "url") }));
      await tx`insert into chapa.users(id,username,password_hash,created_at,display_name,bio,location,theme,links,legacy_published,review)
        values(${id},${string(u, "username")},${string(u, "password_hash")},${new Date(number(u, "created_at"))},${string(u, "display_name")},
        ${string(u, "bio")},${string(u, "location")},${string(u, "theme")},${tx.json(items)},true,'approved')`;
      count++;
    }
    if (count !== Number(userCount))
      throw new Error("Há contas sem perfil no arquivo de origem.");
    for (const a of source.prepare("select * from avatars").iterate()) {
      if (!(a.image instanceof Uint8Array)) throw new Error("Avatar inválido.");
      await tx`insert into chapa.avatars values(${number(a, "user_id")},${Buffer.from(a.image)},${string(a, "version")})`;
    }
    for (const s of source
      .prepare("select * from sessions where expires_at>?")
      .iterate(Date.now())) {
      await tx`insert into chapa.sessions(token_hash,user_id,csrf,created_at,expires_at) values(${string(s, "token_hash")},${number(s, "user_id")},
        ${string(s, "csrf_token")},${new Date(number(s, "created_at"))},${new Date(number(s, "expires_at"))})`;
    }
    await tx`select setval(pg_get_serial_sequence('chapa.users','id'),coalesce(max(id),1),count(*)>0) from chapa.users`;
    await tx`insert into chapa.legacy_imports values(${fingerprint},now())`;
    console.log("Contas importadas:", count);
  });
} finally {
  source.close();
  await db.end();
}

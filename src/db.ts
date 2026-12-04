import postgres from "postgres";

const url = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
if (!url)
  throw new Error("Configure DATABASE_URL com a conexão Postgres do Supabase.");
const address = new URL(url);
const local = ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname);
const ca = process.env.DATABASE_CA?.replace(/\\n/g, "\n");
// O modo de TLS vem da aplicação, inclusive quando a URL foi copiada do painel.
address.searchParams.delete("sslmode");
address.searchParams.delete("ssl");
export const db = postgres(address.toString(), {
  max: 5,
  prepare: false,
  connect_timeout: 10,
  ssl: local && !ca ? false : { rejectUnauthorized: true, ...(ca && { ca }) },
});
export type Tx = postgres.TransactionSql;

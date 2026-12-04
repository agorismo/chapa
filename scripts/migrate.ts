import { readdir, readFile } from "node:fs/promises";
import { db } from "../src/db.ts";
const dir = new URL("../supabase/migrations/", import.meta.url);
try {
  await db.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(239819311)`;
    let [{ installed }] =
      await tx`select to_regclass('chapa.migrations') is not null as installed`;
    for (const name of (await readdir(dir))
      .filter((n) => n.endsWith(".sql"))
      .sort()) {
      if (
        installed &&
        (await tx`select 1 from chapa.migrations where name=${name}`).length
      )
        continue;
      await tx.unsafe(await readFile(new URL(name, dir), "utf8"));
      await tx`insert into chapa.migrations(name) values(${name}) on conflict do nothing`;
      installed = true;
      console.log("Migração aplicada:", name);
    }
  });
} finally {
  await db.end();
}

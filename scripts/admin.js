import Database from "better-sqlite3";

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  ".."
);

const DATA_DIR = resolve(
  ROOT,
  process.env.DATA_DIR || "data"
);

const filename = join(DATA_DIR, "app.sqlite");

const [action, rawUsername] = process.argv.slice(2);

const username = String(rawUsername || "")
  .trim()
  .toLowerCase();

let db;

try {
  if (
    !["grant", "revoke"].includes(action) ||
    !/^[a-z0-9][a-z0-9_]{2,23}$/.test(username)
  ) {
    throw new Error(
      "Uso: node --env-file=.env scripts/admin.js grant|revoke nome_do_usuario"
    );
  }

  if (!existsSync(filename)) {
    throw new Error(
      "Banco não encontrado. Inicie a aplicação e crie uma conta primeiro."
    );
  }

  db = new Database(filename, {
    fileMustExist: true
  });

  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  const migrated = db.prepare(`
    SELECT 1
    FROM sqlite_master
    WHERE type = 'table' AND name = 'feature_accounts'
  `).get();

  if (!migrated) {
    throw new Error(
      "A atualização ainda não foi aplicada. Inicie o servidor com features.js."
    );
  }

  const result = db.transaction(() => {
    const account = db.prepare(`
      SELECT
        u.id,
        u.username,
        a.role,
        a.email,
        a.blocked,
        a.deleting
      FROM users u
      JOIN feature_accounts a ON a.user_id = u.id
      WHERE u.username = ?
    `).get(username);

    if (!account) {
      throw new Error("Conta não encontrada.");
    }

    if (account.deleting) {
      throw new Error("Não altere permissões de uma conta em exclusão.");
    }

    const targetRole = action === "grant" ? "admin" : "user";

    if (account.role === targetRole) {
      return `@${username} já possui o papel ${targetRole}.`;
    }

    if (action === "grant") {
      if (!account.email) {
        throw new Error("Confirme o e-mail dessa conta antes da promoção.");
      }

      if (account.blocked) {
        throw new Error("A conta está suspensa.");
      }
    } else {
      const administrators = db.prepare(`
        SELECT count(*) AS total
        FROM feature_accounts
        WHERE role = 'admin' AND deleting = 0
      `).get().total;

      if (administrators <= 1) {
        throw new Error(
          "Crie outro administrador antes de remover o último."
        );
      }
    }

    db.prepare(`
      UPDATE feature_accounts
      SET role = ?
      WHERE user_id = ?
    `).run(targetRole, account.id);

    // Também remove autorizações administrativas associadas,
    // por meio da relação ON DELETE CASCADE.
    db.prepare("DELETE FROM sessions WHERE user_id = ?")
      .run(account.id);

    db.prepare(`
      INSERT INTO audit_log(
        actor_id,
        target_id,
        action,
        reason,
        created_at
      ) VALUES (NULL, ?, ?, ?, ?)
    `).run(
      account.id,
      action === "grant" ? "grant_admin" : "revoke_admin",
      "Alteração realizada pelo terminal do servidor.",
      Date.now()
    );

    return `@${username} agora possui o papel ${targetRole}. Entre novamente.`;
  })();

  console.log(result);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (db) db.close();
}
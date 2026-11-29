import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createMemoryRepo } from "../../src/db/memoryRepo.ts";
import { createStoreRepo, type StoreAdapter } from "../../src/db/storeRepo.ts";
import {
  COLUMNS,
  emptyData,
  TABLES,
  type StoreData,
} from "../../src/db/schema.ts";
import { storeChanges } from "../../src/db/sqliteRepo.ts";
export function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}
export function sqliteAdapter(): StoreAdapter {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "0001_init.sql",
    "0002_add_subtitle.sql",
    "0003_fsrs_review.sql",
    "0004_folders.sql",
    "0005_reliable_learning.sql",
    "0006_article_kind.sql",
  ])
    db.exec(
      readFileSync(
        new URL("../../src-tauri/migrations/" + file, import.meta.url),
        "utf8",
      ),
    );
  return {
    async load() {
      const data = emptyData();
      for (const t of TABLES)
        data[t] = db.prepare("SELECT * FROM " + t).all() as StoreData[typeof t];
      return {
        data,
        revision: Number(
          db.prepare("SELECT revision FROM data_meta").get()!.revision,
        ),
      };
    },
    async commit(before, next, revision, replace) {
      db.exec("BEGIN");
      try {
        assert.equal(
          Number(db.prepare("SELECT revision FROM data_meta").get()!.revision),
          revision,
        );
        const changes = storeChanges(before, next, replace).sort((a, b) => {
          const order = (x: typeof a) =>
            x.deleted
              ? 7 - TABLES.indexOf(x.table)
              : 8 + TABLES.indexOf(x.table);
          return order(a) - order(b);
        });
        for (const c of changes) {
          const keys =
            c.table === "vocab_sources" ? ["vocab_id", "note_id"] : ["id"];
          if (c.deleted)
            db.prepare(
              `DELETE FROM ${c.table} WHERE ${keys.map((k) => k + "=?").join(" AND ")}`,
            ).run(...keys.map((k) => String(c.row[k])));
          else {
            const cols = COLUMNS[c.table];
            db.prepare(
              `INSERT INTO ${c.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) ON CONFLICT (${keys.join(",")}) DO UPDATE SET ${cols.map((c) => c + "=excluded." + c).join(",")}`,
            ).run(...cols.map((k) => c.row[k] as string | number | null));
          }
        }
        db.prepare("UPDATE data_meta SET revision=?").run(revision + 1);
        db.exec("COMMIT");
        return revision + 1;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
export const repoFactories = [
  ["memory", () => createMemoryRepo(memoryStorage())],
  ["sqlite", () => createStoreRepo(sqliteAdapter())],
] as const;

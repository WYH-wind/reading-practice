import { invoke } from "@tauri-apps/api/core";
import { createStoreRepo, type StoreAdapter } from "./storeRepo";
import { rowKey, TABLES, type StoreData, type Row, type Table } from "./schema";
export interface StoreChange {
  table: Table;
  row: Row;
  deleted: boolean;
}
export function storeChanges(
  before: StoreData,
  after: StoreData,
  replace = false,
): StoreChange[] {
  const changes: StoreChange[] = [];
  if (replace)
    return TABLES.flatMap((table) => [
      ...before[table].map((row) => ({ table, row, deleted: true })),
      ...after[table].map((row) => ({ table, row, deleted: false })),
    ]);
  for (const table of TABLES) {
    const old = new Map(before[table].map((r) => [rowKey(table, r), r]));
    const next = new Map(after[table].map((r) => [rowKey(table, r), r]));
    for (const [key, row] of old)
      if (!next.has(key)) changes.push({ table, row, deleted: true });
    for (const [key, row] of next)
      if (JSON.stringify(row) !== JSON.stringify(old.get(key)))
        changes.push({ table, row, deleted: false });
  }
  return changes;
}
export function createSqliteAdapter(): StoreAdapter {
  return {
    load: () => invoke<{ data: StoreData; revision: number }>("store_load"),
    commit: (before, next, revision, replace) =>
      invoke<number>("store_commit", {
        expectedRevision: revision,
        changes: storeChanges(before, next, replace),
      }),
  };
}
export function createSqliteRepo() {
  return createStoreRepo(createSqliteAdapter());
}

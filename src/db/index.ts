import { isTauri } from "./env";
import { createSqliteRepo } from "./sqliteRepo";
import { createMemoryRepo } from "./memoryRepo";
export const repo = isTauri ? createSqliteRepo() : createMemoryRepo();

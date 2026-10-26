import { isTauri } from "./env";
import type { AppRepo } from "./repo";
import { repo as sqliteRepo } from "./sqliteRepo";
import { repo as memoryRepo } from "./memoryRepo";

export const repo: AppRepo = isTauri ? sqliteRepo : memoryRepo;

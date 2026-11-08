import { APP_VERSION } from "../version";
import { isTauri } from "../db/env";
/** Record categories only. Never retain exception text, article content, paths or credentials. */
type Failure =
  "storage-write" | "render" | "unhandled-error" | "unhandled-promise";
const failures: { at: string; category: Failure }[] = [];
export function recordFailure(category: Failure) {
  failures.push({ at: new Date().toISOString(), category });
  if (failures.length > 50) failures.shift();
}
export function diagnosticsSnapshot(counts: Record<string, number>) {
  return {
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    storage: isTauri ? "sqlite" : "browser",
    language: navigator.language,
    online: navigator.onLine,
    counts,
    failures: [...failures],
    privacy:
      "No article text, vocabulary, file paths, conversations, API endpoints or credentials are included. Errors contain categories only; this session only.",
  };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = (path: string) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");
test("[REL-01] 应用、npm/Rust 清单和锁文件版本保持一致", () => {
  const pkg = JSON.parse(read("package.json")),
    lock = JSON.parse(read("package-lock.json")),
    tauri = JSON.parse(read("src-tauri/tauri.conf.json"));
  const cargo = read("src-tauri/Cargo.toml").match(
      /name = "reading-practice"\s+version = "([^"]+)"/,
    )![1],
    cargoLock = read("src-tauri/Cargo.lock").match(
      /name = "reading-practice"\s+version = "([^"]+)"/,
    )![1];
  for (const version of [
    lock.version,
    lock.packages[""].version,
    tauri.version,
    cargo,
    cargoLock,
  ])
    assert.equal(version, pkg.version);
});
test("[REL-02] 离线资源与第三方声明存在且版本正确", () => {
  const version = JSON.parse(read("package.json")).version;
  assert.equal(
    existsSync(new URL("../public/dict-mini.json", import.meta.url)),
    true,
  );
  assert.ok(
    read("public/THIRD_PARTY_NOTICES.txt").startsWith(`阅读练习 ${version}`),
  );
  const dict = JSON.parse(read("public/dict-mini.json"));
  assert.ok(dict.words.length > 50000);
  assert.equal(Array.isArray(dict.words), true);
});

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { resolve, join, relative } from "node:path";
import { createHash } from "node:crypto";
const root = process.cwd(),
  out = resolve(process.argv[2] ?? "artifacts/tests");
mkdirSync(out, { recursive: true });
const startedAt = new Date().toISOString(),
  steps = [];
function run(name, cmd, args, extraEnv = {}) {
  const start = Date.now();
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", ...extraEnv },
    maxBuffer: 20 * 1024 * 1024,
  });
  const output = (
    (result.stdout ?? "") +
    "\n" +
    (result.stderr ?? "") +
    (result.error ? "\n" + result.error.message : "")
  )
    .replaceAll(root, "<workspace>")
    .replace(/\u001b\[[0-9;]*m/g, "");
  writeFileSync(join(out, name + ".txt"), output);
  steps.push({
    name,
    command: [cmd, ...args].join(" "),
    exitCode: result.status ?? 1,
    durationMs: Date.now() - start,
    log: name + ".txt",
  });
  console.log(
    `${result.status === 0 ? "PASS" : "FAIL"} ${name} (${Date.now() - start}ms)`,
  );
  return output;
}
const files = readdirSync("tests")
  .filter((f) => /\.test\.tsx?$/.test(f))
  .sort()
  .map((f) => "tests/" + f);
run("types", "npm", ["run", "typecheck"]);
run("format", "npm", ["run", "format:check"]);
run("node", "node", [
  "--import",
  "tsx",
  "--test",
  "--test-timeout=15000",
  "--test-reporter=spec",
  "--test-reporter=junit",
  "--test-reporter-destination=stdout",
  "--test-reporter-destination=" + join(out, "node-results.xml"),
  ...files,
]);
const legacy = run("legacy", "npm", ["run", "test:legacy"]);
const rust = run("rust", "cargo", [
  "test",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "--offline",
]);
run("rust-format", "cargo", [
  "fmt",
  "--manifest-path",
  "src-tauri/Cargo.toml",
  "--check",
]);
for (const tz of ["UTC", "Asia/Shanghai", "America/New_York"])
  run(
    "timezone-" + tz.replaceAll("/", "-"),
    "node",
    ["--import", "tsx", "--test", "tests/activity.test.ts"],
    { TZ: tz },
  );
run("benchmark", "node", [
  "--import",
  "tsx",
  "scripts/benchmark.ts",
  join(out, "benchmark.json"),
]);
run("build", "npm", ["run", "build"]);
run("whitespace", "git", ["diff", "--check"]);
const decode = (s) =>
  s
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
const xml = readFileSync(join(out, "node-results.xml"), "utf8");
const cases = [
  ...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g),
].map(([, attrs, body = ""]) => {
  const meta = Object.fromEntries(
    [...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [
      key,
      decode(value),
    ]),
  );
  return {
    id: meta.name?.match(/\[([A-Z]+-\d+)\]/)?.[1] ?? "unclassified",
    name: meta.name,
    file: meta.file ? relative(root, meta.file) : undefined,
    status: /<failure|<error/.test(body)
      ? "failed"
      : /<skipped/.test(body)
        ? "skipped"
        : "passed",
    timeSeconds: Number(meta.time ?? 0),
  };
});
const legacyCounts = [...legacy.matchAll(/(\d+) passed, (\d+) failed/g)].map(
  (m) => ({ passed: Number(m[1]), failed: Number(m[2]) }),
);
const rustCounts = [
  ...rust.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/g),
].map((m) => ({ passed: Number(m[1]), failed: Number(m[2]) }));
const counts = (rows) => ({
  passed: rows.reduce((n, r) => n + r.passed, 0),
  failed: rows.reduce((n, r) => n + r.failed, 0),
});
const hash = createHash("sha256");
function hashFiles(dir) {
  for (const name of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = join(dir, name.name);
    if (name.isDirectory()) hashFiles(path);
    else if (name.isFile()) {
      hash.update(relative(root, path));
      hash.update(readFileSync(path));
    }
  }
}
for (const dir of ["src", "tests", "src-tauri/src", "src-tauri/migrations"])
  hashFiles(dir);
for (const file of [
  "package.json",
  "package-lock.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "src-tauri/tauri.conf.json",
  "src-tauri/capabilities/default.json",
])
  hash.update(readFileSync(file));
const summary = {
  startedAt,
  completedAt: new Date().toISOString(),
  version: JSON.parse(readFileSync("package.json", "utf8")).version,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  sourceSha256: hash.digest("hex"),
  scope:
    "Node unit/contracts/React DOM, native Rust integration and production build. Isolated synthetic fixtures; mocked AI transport; not real-service or full native GUI acceptance.",
  nodeTests: {
    total: cases.length,
    passed: cases.filter((c) => c.status === "passed").length,
    failed: cases.filter((c) => c.status === "failed").length,
    skipped: cases.filter((c) => c.status === "skipped").length,
    logicalCaseIds: new Set(cases.map((c) => c.id)).size,
  },
  legacy: counts(legacyCounts),
  rust: counts(rustCounts),
  steps,
  cases,
};
if (cases.length === 0 || cases.some((c) => c.id === "unclassified")) {
  console.error("JUnit cases missing stable identifiers");
  steps.push({ name: "case-identifiers", exitCode: 1 });
}
writeFileSync(
  join(out, "summary.json"),
  JSON.stringify(summary, null, 2) + "\n",
);
const table =
  "| 编号 | 用例 / 适配器 | 实际结果 | 耗时 ms |\n| --- | --- | --- | ---: |\n" +
  cases
    .map(
      (c) =>
        `| ${c.id} | ${c.name.replaceAll("|", "\\|")} | ${c.status} | ${(c.timeSeconds * 1000).toFixed(2)} |`,
    )
    .join("\n");
writeFileSync(
  join(out, "自动用例执行明细.md"),
  `# 自动用例执行明细\n\n版本 ${summary.version}，${summary.completedAt}。\n\nNode ${summary.nodeTests.passed}/${cases.length}；原有算法 ${summary.legacy.passed}；Rust ${summary.rust.passed}。同一编号的 memory/sqlite 为两次独立执行。\n\n${table}\n`,
);
console.log(
  JSON.stringify(
    {
      out,
      node: summary.nodeTests,
      legacy: summary.legacy,
      rust: summary.rust,
    },
    null,
    2,
  ),
);
process.exitCode = steps.some((s) => s.exitCode !== 0) ? 1 : 0;

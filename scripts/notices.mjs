import {
  readFileSync,
  writeFileSync,
  readdirSync,
  existsSync,
  statSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const sections = [
  `阅读练习 ${lock.version} — Third-party notices\nGenerated from installed locked dependencies. Platform-conditional Rust dependencies are included conservatively.\n`,
];
function notice(dir) {
  return readdirSync(dir)
    .filter((n) => /^(licen[sc]e|copying|notice|copyright)(\.|$|-)/i.test(n))
    .filter((n) => statSync(join(dir, n)).isFile())
    .map((n) => `\n${n}\n${readFileSync(join(dir, n), "utf8")}`)
    .join("\n");
}
for (const [path, meta] of Object.entries(lock.packages)) {
  if (!path || meta.dev || !existsSync(join(path, "package.json"))) continue;
  const p = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  sections.push(
    `${p.name}@${p.version}\nLicense: ${p.license ?? meta.license ?? "See upstream"}\n${notice(path)}`,
  );
}
const cargo = JSON.parse(
  execFileSync(
    "cargo",
    [
      "metadata",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--offline",
      "--format-version",
      "1",
    ],
    { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 },
  ),
);
const inventory = cargo.packages
  .filter((p) => p.source)
  .map((p) => ({
    name: p.name,
    version: p.version,
    license: p.license,
    repository: p.repository,
  }));
writeFileSync(
  "docs/upgrade-2026-11-08/rust-dependency-inventory.json",
  JSON.stringify(inventory, null, 2) + "\n",
);
for (const p of cargo.packages.filter((p) => p.source)) {
  sections.push(
    `${p.name}@${p.version}\nLicense: ${p.license ?? "See upstream"}\nSource: ${p.repository ?? p.source}\n${notice(dirname(p.manifest_path))}`,
  );
}
sections.push(
  "ECDICT mini — derived from skywind3000/ECDICT\nSource: https://github.com/skywind3000/ECDICT\nGenerated with scripts/build-dict.mjs; filtered vocabulary and inflection mappings.\n" +
    readFileSync("docs/ECDICT-LICENSE.txt", "utf8"),
);
writeFileSync(
  "public/THIRD_PARTY_NOTICES.txt",
  sections.join("\n\n" + "=".repeat(72) + "\n\n") + "\n",
);
console.log(`Collected ${sections.length - 1} dependency notices.`);

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import {
  sanitizeArticleHtml,
  textOf,
  ensureArticleHtml,
} from "../src/lib/html.ts";
import { readFileSync } from "node:fs";
type Node = DefaultTreeAdapterTypes.Node;
const cases: [string, string][] = [
  ["SEC-01", '<p><BR ONMOUSEOVER="bad()">x<img src=x onerror=bad()></p>'],
  [
    "SEC-02",
    "<p><script>bad()</script><style>body{display:none}</style>safe</p>",
  ],
  [
    "SEC-03",
    '<svg><a onload="bad()">unsafe</a></svg><math><mtext>unsafe</mtext></math><p>safe</p>',
  ],
  [
    "SEC-04",
    '<div><iframe srcdoc="bad"></iframe><form><input autofocus onfocus=bad()></form><p>safe</p></div>',
  ],
  [
    "SEC-05",
    '<p><a href="javascript:bad()"><b style="color:red">safe</b></a><template>unsafe</template></p>',
  ],
  [
    "SEC-06",
    '<p><strong onclick="bad()">unclosed<p>next<!-- comment -->&lt;script&gt;',
  ],
];
for (const [id, payload] of cases)
  test(`[${id}] 危险/畸形 HTML 重建为零属性允许标签且二次净化稳定`, () => {
    const clean = sanitizeArticleHtml(payload);
    const allowed = new Set([
      "p",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "u",
      "br",
    ]);
    function walk(node: Node) {
      if ("tagName" in node) {
        assert.equal(allowed.has(node.tagName), true);
        assert.deepEqual(node.attrs, []);
        assert.equal(node.namespaceURI, "http://www.w3.org/1999/xhtml");
      }
      if ("childNodes" in node) node.childNodes.forEach(walk);
    }
    walk(parseFragment(clean));
    assert.equal(sanitizeArticleHtml(clean), clean);
    assert.ok(
      textOf(clean).includes("safe") || id === "SEC-01" || id === "SEC-06",
    );
  });
test("[SEC-07] 普通文本中的标签和实体只作为可见字符保存", () => {
  const input = "Use <img src=x onerror=bad()> & keep literal text";
  assert.equal(textOf(ensureArticleHtml(input)), input);
});
test("[SEC-08] 生产 CSP 允许本地词典，禁用远程脚本和任意前端 SQL/文件权限", () => {
  const config = JSON.parse(
    readFileSync(
      new URL("../src-tauri/tauri.conf.json", import.meta.url),
      "utf8",
    ),
  );
  const directives = new Map<string, string[]>(
    config.app.security.csp
      .split(";")
      .map((d: string) => d.trim().split(/\s+/))
      .filter((a: string[]) => a[0])
      .map(([name, ...values]: string[]) => [name, values]),
  );
  assert.ok(directives.get("connect-src")!.includes("'self'"));
  assert.deepEqual(directives.get("script-src"), ["'self'"]);
  assert.deepEqual(directives.get("object-src"), ["'none'"]);
  const permissions = JSON.parse(
    readFileSync(
      new URL("../src-tauri/capabilities/default.json", import.meta.url),
      "utf8",
    ),
  ).permissions as string[];
  assert.equal(
    permissions.some((p) => /^(sql|fs|dialog):/.test(p)),
    false,
  );
  assert.equal(permissions.includes("allow-read-text-file"), false);
  assert.equal(permissions.includes("allow-write-text-file"), false);
});

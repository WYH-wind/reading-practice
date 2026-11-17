import { test } from "node:test";
import { strict as assert } from "node:assert";
import { paragraphNavigationGroups } from "../src/lib/highlight.ts";

test("中文短段可合并索引，标题、编号和英文保留边界", () => {
  const blocks = [
    { tag: "p", text: "这是第一句中文。" },
    { tag: "p", text: "这是紧接着的第二句。" },
    { tag: "h2", text: "新的标题" },
    { tag: "p", text: "一、独立编号段落" },
    { tag: "p", text: "This is an English paragraph." },
    { tag: "p", text: "Another English paragraph." },
  ];
  assert.deepEqual(paragraphNavigationGroups(blocks), [
    [0, 1],
    [2],
    [3],
    [4],
    [5],
  ]);
  assert.equal(blocks[1].text, "这是紧接着的第二句。");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyData,
  normalizeBackup,
  type StoreData,
} from "../src/db/schema.ts";
import { clone } from "../src/db/storeRepo.ts";
import { parseBackup } from "../src/lib/backup.ts";
const time = "2026-11-08T00:00:00.000Z";
function fixture(): StoreData {
  const data = emptyData(),
    base = { id: "a", created_at: time, updated_at: time, deleted_at: null };
  data.articles = [
    {
      ...base,
      title: "Article",
      content: '<p>hello <br onmouseover="bad()"> world</p>',
      status: "new",
    },
  ];
  data.notes = [
    {
      ...base,
      id: "n",
      article_id: "a",
      paragraph_index: 0,
      start_offset: 0,
      end_offset: 5,
      selected_text: "hello",
      note_text: "你好",
      style: "underline",
    },
  ];
  data.vocabulary = [{ ...base, id: "v", term: " Hello ", status: "learning" }];
  data.vocab_sources = [{ vocab_id: "v", note_id: "n", updated_at: time }];
  return data;
}
test("[SCH-01] v1 默认字段迁移、HTML 清洗、词条规范和未知列剥离", () => {
  const input = fixture();
  input.version = 1;
  input.articles[0].sql_injection = "DROP TABLE articles";
  const data = normalizeBackup(input);
  assert.equal(data.version, 2);
  assert.equal(data.articles[0].subtitle, "");
  assert.equal(data.articles[0].revision, 1);
  assert.equal(data.notes[0].end_paragraph_index, 0);
  assert.equal(data.vocabulary[0].review_enabled, 1);
  assert.equal(data.vocabulary[0].term, "hello");
  assert.equal(data.vocab_sources[0].source_snapshot, "{}");
  assert.equal(data.articles[0].sql_injection, undefined);
  assert.equal(String(data.articles[0].content).includes("onmouseover"), false);
});
const invalid: [string, string, (d: StoreData) => void][] = [
  [
    "SCH-02",
    "未知未来版本",
    (d) => {
      d.version = 999;
    },
  ],
  [
    "SCH-03",
    "缺少必需表",
    (d) => {
      delete (d as any).notes;
    },
  ],
  [
    "SCH-04",
    "表不是数组",
    (d) => {
      (d as any).articles = {};
    },
  ],
  [
    "SCH-05",
    "重复主键",
    (d) => {
      d.articles.push(clone(d.articles[0]));
    },
  ],
  [
    "SCH-06",
    "标识含控制字符",
    (d) => {
      d.articles[0].id = "bad\n";
    },
  ],
  [
    "SCH-07",
    "非法日期",
    (d) => {
      d.articles[0].created_at = "yesterday";
    },
  ],
  [
    "SCH-08",
    "错误状态枚举",
    (d) => {
      d.articles[0].status = "unknown";
    },
  ],
  [
    "SCH-09",
    "文章引用缺失目录",
    (d) => {
      d.articles[0].folder_id = "missing";
    },
  ],
  [
    "SCH-10",
    "笔记引用缺失文章",
    (d) => {
      d.notes[0].article_id = "missing";
    },
  ],
  [
    "SCH-11",
    "反向标注范围",
    (d) => {
      d.notes[0].start_offset = 10;
    },
  ],
  [
    "SCH-12",
    "小数段落索引",
    (d) => {
      d.notes[0].paragraph_index = 0.5;
    },
  ],
  [
    "SCH-13",
    "出处引用缺失词汇",
    (d) => {
      d.vocab_sources[0].vocab_id = "missing";
    },
  ],
  [
    "SCH-14",
    "规范后词条重复",
    (d) => {
      d.vocabulary.push({ ...d.vocabulary[0], id: "v2", term: "hello" });
    },
  ],
  [
    "SCH-15",
    "空词条",
    (d) => {
      d.vocabulary[0].term = " ";
    },
  ],
  [
    "SCH-16",
    "凭据混入客户端备份",
    (d) => {
      d.clientData = { "rp.ai.key": "sentinel-not-a-real-key" };
    },
  ],
  [
    "SCH-17",
    "客户端值不是字符串",
    (d) => {
      (d as any).clientData = { "reading-practice.font": 24 };
    },
  ],
  [
    "SCH-18",
    "评分越界",
    (d) => {
      d.review_logs = [
        {
          id: "r",
          vocab_id: "v",
          rating: 5,
          reviewed_at: time,
          before_card: null,
          after_card: "{}",
          before_due: null,
          after_due: time,
          undone_at: null,
        },
      ];
    },
  ],
];
for (const [id, label, alter] of invalid)
  test(`[${id}] 拒绝${label}，不改动传入数据`, () => {
    const input = fixture();
    alter(input);
    const before = clone(input);
    assert.throws(() => normalizeBackup(input), /备份校验失败/);
    assert.deepEqual(input, before);
  });
test("[SCH-19] 空对象、数组、非法 JSON 均被拒绝", () => {
  for (const value of [null, [], "x", {}, 42])
    assert.throws(() => normalizeBackup(value));
  assert.throws(() => parseBackup('{"bad"'), /不是有效的 JSON/);
});
test("[SCH-20] 客户端允许字段正常往返，规范化保持幂等", () => {
  const input = fixture();
  input.clientData = {
    "reading-practice.font": "20",
    "rp.ai.chat.a": "[]",
    "rp.ai.baseUrl": "https://example.test/v1",
  };
  const normalized = normalizeBackup(input);
  assert.deepEqual(normalizeBackup(normalized), normalized);
  assert.deepEqual(parseBackup(JSON.stringify(normalized)), normalized);
});

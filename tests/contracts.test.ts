import { test } from "node:test";
import assert from "node:assert/strict";
import { repoFactories, memoryStorage } from "./helpers/store.ts";
import { createMemoryRepo } from "../src/db/memoryRepo.ts";
import { clone } from "../src/db/storeRepo.ts";
import { normalizeBackup } from "../src/db/schema.ts";
import { buildVocabCsv } from "../src/lib/backup.ts";
import { blockTexts } from "../src/lib/html.ts";
import type { AppRepo } from "../src/db/repo.ts";
async function fixture(r: AppRepo, word = "hello") {
  const article = await r.create({
    title: "Case article",
    subtitle: "",
    content: `${word} world\n\nSecond paragraph.`,
  });
  const note = await r.createNote({
    articleId: article.id,
    paragraphIndex: 0,
    startOffset: 0,
    endOffset: word.length,
    selectedText: word,
    noteText: "释义",
    style: "underline",
    quotePrefix: "",
    quoteSuffix: " world",
    collect: true,
  });
  return { article, note, vocab: (await r.listVocab())[0] };
}
for (const [name, create] of repoFactories) {
  test(`${name} [ART-01] 空标题取正文，正文搜索解码实体且忽略标签`, async () => {
    const r = create();
    const a = await r.create({
      title: " ",
      subtitle: " subtitle ",
      content:
        "<h2>Reading &amp; thought</h2><p><strong>HELLO</strong> world</p>",
    });
    assert.equal(a.title, "Reading & thought");
    assert.equal(a.subtitle, "subtitle");
    assert.deepEqual(
      (await r.list({ query: "hello world", sort: "title" })).map((a) => a.id),
      [a.id],
    );
    assert.equal((await r.list({ query: "strong", sort: "date" })).length, 0);
  });
  test(`${name} [ART-02] 空正文被拒绝且原资料和修订均不变`, async () => {
    const r = create(),
      { article } = await fixture(r);
    await assert.rejects(
      () => r.create({ title: "bad", subtitle: "", content: "<p> </p>" }),
      /正文不能为空/,
    );
    await assert.rejects(
      () => r.update(article.id, { title: "bad", subtitle: "", content: "" }),
      /正文不能为空/,
    );
    assert.equal((await r.get(article.id))!.title, article.title);
    assert.equal((await r.listRevisions(article.id)).length, 0);
  });
  test(`${name} 练习类型与列表格式一起保存和恢复，标注仍按原段落定位`, async () => {
    const r = create();
    const { article, note } = await fixture(r);
    assert.equal(article.kind, "article");
    await r.update(article.id, {
      ...article,
      kind: "practice",
      content:
        "<ul><li><strong>hello</strong> world</li></ul><blockquote>Second paragraph.</blockquote>",
      expectedRevision: article.revision,
    });
    const restored = create();
    await restored.importAll(await r.exportAll(), "overwrite");
    const result = (await restored.get(article.id))!;
    assert.equal(result.kind, "practice");
    assert.match(
      result.content,
      /^<ul><li><strong>hello<\/strong> world<\/li><\/ul><blockquote>/,
    );
    const annotation = (await restored.listByArticle(article.id)).find(
      (n) => n.id === note.id,
    )!;
    assert.equal(annotation.anchorStatus, "anchored");
    assert.equal(annotation.paragraphIndex, 0);
    assert.equal(annotation.startOffset, 0);
  });
  test(`${name} [ART-03] 同修订并发保存只接受一次，失败后队列仍可用`, async () => {
    const r = create(),
      { article } = await fixture(r);
    const input = (title: string) => ({
      title,
      subtitle: "",
      content: article.content,
      expectedRevision: article.revision,
    });
    const outcomes = await Promise.allSettled([
      r.update(article.id, input("first")),
      r.update(article.id, input("second")),
    ]);
    assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
    assert.equal((await r.get(article.id))!.revision, 2);
    assert.equal((await r.listRevisions(article.id)).length, 1);
    await r.update(article.id, { ...input("third"), expectedRevision: 2 });
    assert.equal((await r.get(article.id))!.title, "third");
  });
  test(`${name} [ART-04] 修订快照保持旧标题正文，读取结果不能改写仓库`, async () => {
    const r = create(),
      { article } = await fixture(r);
    const read = await r.get(article.id);
    read!.title = "tampered";
    assert.equal((await r.get(article.id))!.title, article.title);
    await r.update(article.id, {
      title: "new",
      subtitle: "new subtitle",
      content: "changed",
    });
    const [revision] = await r.listRevisions(article.id);
    assert.equal(revision.title, article.title);
    assert.equal(revision.content, article.content);
    assert.equal(revision.revision, 1);
  });
  test(`${name} [FLD-01] 同名文件夹不能通过重命名产生，允许原名和首尾空格`, async () => {
    const r = create(),
      a = await r.createFolder("A"),
      b = await r.createFolder("B");
    await r.renameFolder(a.id, " A ");
    await assert.rejects(() => r.renameFolder(b.id, " A "), /同名/);
    assert.deepEqual(
      (await r.listFolders()).map((f) => f.name),
      ["A", "B"],
    );
  });
  test(`${name} [FLD-02] 批量归类含失效文章必须全部失败，删除目录不删除文章`, async () => {
    const r = create(),
      { article } = await fixture(r),
      folder = await r.createFolder("Reading");
    await assert.rejects(() =>
      r.setArticlesFolder([article.id, "missing"], folder.id),
    );
    assert.equal((await r.get(article.id))!.folderId, null);
    await r.setArticlesFolder([article.id], folder.id);
    await r.removeFolder(folder.id);
    assert.equal((await r.get(article.id))!.folderId, null);
    assert.equal((await r.listFolders()).length, 0);
  });
  test(`${name} [NOTE-01] UTF-16 表情选区、非法偏移与陈旧原文校验`, async () => {
    const r = create(),
      a = await r.create({
        title: "unicode",
        subtitle: "",
        content: "A😀 hello",
      });
    const input = {
      articleId: a.id,
      paragraphIndex: 0,
      startOffset: 1,
      endOffset: 3,
      selectedText: "😀",
      noteText: "emoji",
      style: "highlight" as const,
      quotePrefix: "A",
      quoteSuffix: " hello",
    };
    await r.createNote(input);
    for (const patch of [
      { startOffset: -1 },
      { paragraphIndex: 3 },
      { endOffset: 99 },
      { startOffset: 1.5 },
      { selectedText: "wrong" },
    ])
      await assert.rejects(() => r.createNote({ ...input, ...patch }));
    assert.equal((await r.listByArticle(a.id)).length, 1);
  });
  test(`${name} [NOTE-02] 原文删除使标注未定位，手动重定位保留身份和笔记`, async () => {
    const r = create(),
      { article, note } = await fixture(r);
    await r.update(article.id, {
      title: "replaced",
      subtitle: "",
      content: "nothing matches",
    });
    assert.equal((await r.listByArticle(article.id))[0].anchorStatus, "orphan");
    await r.relocateNote(note.id, {
      paragraphIndex: 0,
      startOffset: 0,
      endOffset: 7,
      selectedText: "nothing",
      quotePrefix: "",
      quoteSuffix: " matches",
    });
    const [moved] = await r.listByArticle(article.id);
    assert.equal(moved.id, note.id);
    assert.equal(moved.noteText, "释义");
    assert.equal(moved.anchorStatus, "anchored");
  });
  test(`${name} [NOTE-03] 还原笔记同时恢复软删除文章，词汇和历史保留`, async () => {
    const r = create(),
      { article, note } = await fixture(r);
    const activities = await r.listActivity();
    await r.removeNote(note.id);
    await r.remove(article.id);
    await r.restore("note", note.id);
    assert.ok(await r.get(article.id));
    assert.equal((await r.listByArticle(article.id)).length, 1);
    assert.equal((await r.listVocab())[0].sources[0].archived, false);
    assert.deepEqual(await r.listActivity(), activities);
    await assert.rejects(() => r.purge("article", article.id), /只能/);
  });
  test(`${name} [VOC-01] 重复收录不重置排程，不重复出处，取消收藏不暂停复习`, async () => {
    const r = create(),
      { note, vocab } = await fixture(r);
    await r.reviewVocab(vocab.id, 3, "first");
    const before = (await r.listVocab())[0];
    await r.collectNote(note.id);
    await r.collectNote(note.id);
    await r.updateVocab(vocab.id, { favorite: false });
    const after = (await r.listVocab())[0];
    assert.equal(after.fsrsCard, before.fsrsCard);
    assert.equal(after.dueAt, before.dueAt);
    assert.equal(after.sources.length, 1);
    assert.equal(after.reviewEnabled, true);
  });
  test(`${name} [VOC-02] 暂停与掌握排除到期数，恢复学习与复习开关须明确`, async () => {
    const r = create(),
      { vocab } = await fixture(r);
    assert.equal((await r.reviewCounts()).due, 1);
    await r.updateVocab(vocab.id, { reviewEnabled: false });
    assert.equal((await r.reviewCounts()).due, 0);
    await assert.rejects(() => r.reviewVocab(vocab.id, 3));
    await r.updateVocab(vocab.id, { reviewEnabled: true, status: "mastered" });
    assert.equal((await r.reviewCounts()).due, 0);
    await r.updateVocab(vocab.id, { status: "learning", reviewEnabled: true });
    assert.equal((await r.reviewCounts()).fresh, 1);
  });
  test(`${name} [EXP-01] CSV 导出独立释义，包括彻底删除原文后的词汇`, async () => {
    const r = create(),
      { article, vocab } = await fixture(r);
    await r.updateVocab(vocab.id, {
      definition: '更新释义，含 "引号"\n第二行',
    });
    await r.remove(article.id);
    await r.purge("article", article.id);
    const items = await r.listVocab();
    assert.equal(items.length, 1);
    assert.equal(items[0].sources.length, 0);
    const csv = buildVocabCsv(items, []);
    assert.ok(csv.includes('更新释义，含 ""引号""\n第二行'));
  });
  test(`${name} [REV-01] 并发评分幂等，重复请求参数不匹配拒绝`, async () => {
    const r = create(),
      { vocab } = await fixture(r);
    const results = await Promise.all([
      r.reviewVocab(vocab.id, 3, "same"),
      r.reviewVocab(vocab.id, 3, "same"),
    ]);
    assert.deepEqual(results[0], results[1]);
    assert.equal((await r.listReviewLog()).length, 1);
    await assert.rejects(() => r.reviewVocab(vocab.id, 4, "same"), /不匹配/);
    assert.equal(
      (await r.listActivity()).reduce((n, d) => n + d.reviews, 0),
      1,
    );
  });
  test(`${name} [REV-02] 撤销恢复卡片、到期数和学习次数，不能二次撤销`, async () => {
    const r = create(),
      { vocab } = await fixture(r);
    const result = await r.reviewVocab(vocab.id, 3);
    await r.undoReview(result.logId);
    await assert.rejects(() => r.undoReview(result.logId), /撤销/);
    assert.equal((await r.listVocab())[0].fsrsCard, null);
    assert.equal((await r.reviewCounts()).due, 1);
    assert.equal(
      (await r.listActivity()).reduce((n, d) => n + d.reviews, 0),
      0,
    );
  });
  test(`${name} [BAK-01] 导入预览不写入，追加保留旧内容，较新模式重定位锚点`, async () => {
    const r = create(),
      { article, note } = await fixture(r);
    const backup = await r.exportAll(),
      incoming = clone(backup);
    incoming.articles[0].content = "prefix hello world";
    incoming.articles[0].title = "newer";
    incoming.articles[0].updated_at = "2099-01-01T00:00:00Z";
    incoming.articles[0].revision = 2;
    const report = await r.previewImport(incoming, "newer");
    assert.ok(report.updated > 0);
    assert.equal((await r.get(article.id))!.title, article.title);
    await r.importAll(incoming, "merge");
    assert.equal((await r.get(article.id))!.title, article.title);
    await r.importAll(incoming, "newer");
    const moved = (await r.listByArticle(article.id)).find(
      (n) => n.id === note.id,
    )!;
    assert.equal(moved.startOffset, 7);
    assert.equal(moved.anchorStatus, "anchored");
    assert.equal(
      blockTexts((await r.get(article.id))!.content)[0],
      "prefix hello world",
    );
  });
  test(`${name} [BAK-02] 错误导入不改变任意表，完整备份可以重新校验`, async () => {
    const r = create();
    await fixture(r);
    const before = await r.exportAll(),
      bad = clone(before);
    bad.notes[0].article_id = "missing";
    await assert.rejects(() => r.importAll(bad, "overwrite"), /缺失/);
    const after = await r.exportAll();
    delete (before as any).exportedAt;
    delete (after as any).exportedAt;
    assert.deepEqual(after, before);
    assert.doesNotThrow(() =>
      normalizeBackup({ ...after, exportedAt: new Date().toISOString() }),
    );
  });
}
test("[CON-01] 两个窗口并发保存冲突后重载，重试不覆盖另一窗口的新数据", async () => {
  const storage = memoryStorage(),
    a = createMemoryRepo(storage);
  const article = await a.create({
    title: "old",
    subtitle: "",
    content: "hello",
  });
  const b = createMemoryRepo(storage);
  await b.get(article.id);
  await a.update(article.id, {
    title: "from A",
    subtitle: "",
    content: "A",
    expectedRevision: 1,
  });
  await assert.rejects(
    () =>
      b.update(article.id, {
        title: "from B",
        subtitle: "",
        content: "B",
        expectedRevision: 1,
      }),
    /另一窗口/,
  );
  assert.equal((await b.get(article.id))!.title, "from A");
  await assert.rejects(
    () =>
      b.update(article.id, {
        title: "stale",
        subtitle: "",
        content: "B",
        expectedRevision: 1,
      }),
    /其他编辑/,
  );
  await b.update(article.id, {
    title: "retry",
    subtitle: "",
    content: "B",
    expectedRevision: 2,
  });
  assert.equal(
    (await createMemoryRepo(storage).get(article.id))!.title,
    "retry",
  );
});

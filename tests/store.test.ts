import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createStoreRepo,
  clone,
  type StoreAdapter,
} from "../src/db/storeRepo.ts";
import { emptyData } from "../src/db/schema.ts";
import type { AppRepo } from "../src/db/repo.ts";
import { repoFactories } from "./helpers/store.ts";
for (const [name, create] of repoFactories) {
  test(name + " [CORE-01]：编辑身份、锚点、收词、历史与恢复契约", async () => {
    const r: AppRepo = create();
    const a = await r.create({
      title: "A",
      subtitle: "",
      content: "hello world\n\nsecond paragraph",
    });
    const n = await r.createNote({
      articleId: a.id,
      paragraphIndex: 0,
      startOffset: 0,
      endOffset: 5,
      selectedText: "hello",
      noteText: "你好",
      style: "underline",
      quotePrefix: "",
      quoteSuffix: " world",
    });
    assert.equal((await r.listVocab()).length, 0, "标注不再强制收词");
    await r.collectNote(n.id);
    await r.updateNote(n.id, { noteText: "新的含义", style: "underline" });
    const v = (await r.listVocab())[0];
    assert.equal(v.sources[0].noteText, "新的含义");
    await r.updateVocab(v.id, { favorite: false });
    const review = await r.reviewVocab(v.id, 3, "same-request");
    const again = await r.reviewVocab(v.id, 3, "same-request");
    assert.equal(review.logId, again.logId);
    assert.equal((await r.listReviewLog()).length, 1, "幂等");
    await assert.rejects(
      () => r.reviewVocab(v.id, 3, "different-request"),
      "未到期不接受第二次评分",
    );
    await r.undoReview(review.logId);
    assert.equal((await r.listVocab())[0].fsrsCard, null);
    const before = await r.get(a.id);
    await r.update(a.id, {
      title: "A2",
      subtitle: "",
      content: "prefix hello world\n\nsecond paragraph",
      expectedRevision: before!.revision,
    });
    assert.equal((await r.listByArticle(a.id))[0].startOffset, 7);
    assert.equal((await r.listRevisions(a.id)).length, 1);
    await assert.rejects(() =>
      r.update(a.id, {
        title: "wrong",
        subtitle: "",
        content: "bad",
        expectedRevision: 1,
      }),
    );
    const backup = await r.exportAll();
    await r.importAll(backup, "overwrite");
    assert.equal((await r.listVocab())[0].sources[0].noteText, "新的含义");
    assert.equal(
      (await r.get(a.id))!.status,
      (await r.list({ query: "", sort: "date" }))[0].status,
    );
    const activity = await r.listActivity();
    await r.removeNote(n.id);
    assert.equal((await r.listVocab()).length, 1);
    assert.equal((await r.listVocab())[0].sources[0].archived, true);
    await r.remove(a.id);
    assert.deepEqual(await r.listActivity(), activity, "删除不抹去学习历史");
    assert.equal((await r.listTrash()).length, 2);
    await r.restore("article", a.id);
    assert.ok(await r.get(a.id));
    const invalid = clone(backup);
    invalid.notes[0].article_id = "missing";
    await assert.rejects(() => r.importAll(invalid, "overwrite"));
    assert.ok(await r.get(a.id));
  });
  test(name + " [CORE-02]：跨段锚点与同词不同标识合并", async () => {
    const r = create();
    const a = await r.create({
      title: "span",
      subtitle: "",
      content: "one hello\n\nsecond world",
    });
    const n = await r.createNote({
      articleId: a.id,
      paragraphIndex: 0,
      endParagraphIndex: 1,
      startOffset: 4,
      endOffset: 6,
      selectedText: "hello\n\nsecond",
      noteText: "跨段",
      style: "highlight",
      quotePrefix: "one ",
      quoteSuffix: " world",
    });
    await r.update(a.id, {
      title: "span",
      subtitle: "",
      content: "intro\n\none hello\n\nsecond world",
      expectedRevision: 1,
    });
    const moved = (await r.listByArticle(a.id))[0];
    assert.equal(moved.paragraphIndex, 1);
    assert.equal(moved.endParagraphIndex, 2);
    assert.equal(moved.id, n.id);
    const single = await r.createNote({
      articleId: a.id,
      paragraphIndex: 2,
      startOffset: 7,
      endOffset: 12,
      selectedText: "world",
      noteText: "世界",
      style: "underline",
      quotePrefix: "second ",
      quoteSuffix: "",
      collect: true,
    });
    const backup = await r.exportAll();
    const v = backup.vocabulary[0],
      old = String(v.id);
    v.id = "other-id";
    for (const s of backup.vocab_sources)
      if (s.vocab_id === old) s.vocab_id = "other-id";
    const preview = await r.previewImport(backup, "merge");
    assert.ok(preview.conflicts.length);
    await r.importAll(backup, "merge");
    assert.equal((await r.listVocab()).length, 1);
    assert.equal((await r.listVocab())[0].sources[0].noteId, single.id);
  });
  test(
    name + " [CORE-03]：旧备份重复合并、覆盖唯一键交换与删除历史",
    async () => {
      const r = create();
      const a = await r.create({
        title: "first",
        subtitle: "",
        content: "hello world",
      });
      const input = {
        articleId: a.id,
        paragraphIndex: 0,
        startOffset: 0,
        endOffset: 5,
        selectedText: "hello",
        noteText: "你好",
        style: "underline" as const,
        quotePrefix: "",
        quoteSuffix: " world",
        collect: true,
      };
      const n = await r.createNote(input);
      await assert.rejects(() => r.createNote({ ...input, startOffset: -1 }));
      await assert.rejects(() =>
        r.relocateNote(n.id, {
          paragraphIndex: 0,
          startOffset: 1,
          endOffset: 5,
          selectedText: "hello",
          quotePrefix: "",
          quoteSuffix: "",
        }),
      );
      const first = (await r.listVocab())[0];
      await r.createNote({
        ...input,
        startOffset: 6,
        endOffset: 11,
        selectedText: "world",
        quotePrefix: "hello ",
        quoteSuffix: "",
      });
      const full = await r.exportAll();
      [full.vocabulary[0].term, full.vocabulary[1].term] = [
        full.vocabulary[1].term,
        full.vocabulary[0].term,
      ];
      await r.importAll(full, "overwrite");
      assert.equal(
        (await r.listVocab()).length,
        2,
        "覆盖在同一事务内处理唯一键交换",
      );
      const legacy = await r.exportAll();
      legacy.version = 1;
      legacy.activity_events = [];
      legacy.review_logs = [];
      legacy.articles[0].id = "legacy-article";
      for (const note of legacy.notes) {
        note.article_id = "legacy-article";
        note.id = "legacy-" + note.id;
      }
      for (const source of legacy.vocab_sources)
        source.note_id = "legacy-" + source.note_id;
      await r.importAll(legacy, "merge");
      const activities = await r.listActivity();
      await r.importAll(legacy, "merge");
      assert.deepEqual(await r.listActivity(), activities, "旧历史只导入一次");
      await r.reviewVocab(first.id, 3);
      const before = await r.listActivity();
      await r.removeVocab(first.id);
      await r.purge("vocabulary", first.id);
      assert.deepEqual(
        await r.listActivity(),
        before,
        "彻底删除词汇仍保留真实复习次数",
      );
    },
  );
}
test("[CORE-04] 持久化失败不会发布未落盘的内存状态", async () => {
  let fail = false;
  let data = emptyData();
  const adapter: StoreAdapter = {
    load: async () => ({ data: clone(data), revision: 0 }),
    commit: async (_before, next) => {
      if (fail) throw new Error("disk full");
      data = clone(next);
      return 0;
    },
  };
  const repo = createStoreRepo(adapter);
  const a = await repo.create({ title: "kept", subtitle: "", content: "old" });
  fail = true;
  await assert.rejects(() =>
    repo.update(a.id, { title: "lost", subtitle: "", content: "new" }),
  );
  assert.equal((await repo.get(a.id))!.title, "kept");
});

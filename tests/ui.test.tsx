import React from "react";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, next) {
    if (url.endsWith(".css"))
      return { format: "module", source: "export {};", shortCircuit: true };
    return next(url, context);
  },
});
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
for (const key of [
  "window",
  "document",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "NodeFilter",
  "Text",
  "Document",
  "DOMParser",
  "MutationObserver",
  "DOMRect",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "getComputedStyle",
] as const) {
  Object.defineProperty(globalThis, key, {
    value: (dom.window as any)[key],
    configurable: true,
    writable: true,
  });
}
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
Object.defineProperty(globalThis, "CSS", {
  value: { escape: (value: string) => value },
  configurable: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
globalThis.requestAnimationFrame = (fn: FrameRequestCallback) =>
  setTimeout(() => fn(Date.now()), 0) as unknown as number;
globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);
const { render, fireEvent, screen, waitFor, cleanup } =
  await import("@testing-library/react");
afterEach(() => cleanup());
const { default: ArticleEditor } =
  await import("../src/pages/ArticleEditor.tsx");
const { default: Dialog } = await import("../src/components/Dialog.tsx");
const { repo } = await import("../src/db/index.ts");
const { navigateSafely } = await import("../src/lib/navigation.ts");

test("[UI-01] 编辑器父属性变化也不能把 A 草稿写入 B", async () => {
  const a = await repo.create({
      title: "article A",
      subtitle: "",
      content: "hello A",
    }),
    b = await repo.create({
      title: "article B",
      subtitle: "",
      content: "hello B",
    });
  let saved = false;
  const ui = render(
    <ArticleEditor
      article={a}
      onClose={() => {}}
      onSaved={() => {
        saved = true;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "edited A" },
  });
  ui.rerender(
    <ArticleEditor
      article={b}
      onClose={() => {}}
      onSaved={() => {
        saved = true;
      }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "保存文章" }));
  await waitFor(() => assert.equal(saved, true));
  assert.equal((await repo.get(a.id))!.title, "edited A");
  assert.equal((await repo.get(b.id))!.title, "article B");
  cleanup();
});
test("[UI-02] 侧栏导航必须先解决未保存草稿，取消会留在原编辑会话", async () => {
  const a = await repo.create({
    title: "guard article",
    subtitle: "",
    content: "original body",
  });
  render(<ArticleEditor article={a} onClose={() => {}} onSaved={() => {}} />);
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "unsaved title" },
  });
  let moved = false;
  const action = navigateSafely(() => {
    moved = true;
  });
  await screen.findByRole("button", { name: "继续编辑" });
  assert.equal(moved, false);
  fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
  await action;
  assert.equal(moved, false);
  const next = navigateSafely(() => {
    moved = true;
  });
  await screen.findByRole("button", { name: "保存后离开" });
  fireEvent.click(screen.getByRole("button", { name: "保存后离开" }));
  await next;
  assert.equal(moved, true);
  assert.equal((await repo.get(a.id))!.title, "unsaved title");
  cleanup();
});
test("[UI-03] 统一对话框能处理 Escape 并恢复原焦点", async () => {
  const trigger = document.createElement("button");
  document.body.appendChild(trigger);
  trigger.focus();
  let closed = false;
  const ui = render(
    <Dialog
      title="Focus test"
      onClose={() => {
        closed = true;
      }}
    >
      <button>first</button>
      <button>last</button>
    </Dialog>,
  );
  assert.equal(screen.getByRole("dialog").getAttribute("aria-modal"), "true");
  fireEvent.keyDown(document, { key: "Escape" });
  assert.equal(closed, true);
  ui.unmount();
  assert.equal(document.activeElement, trigger);
  trigger.remove();
  cleanup();
});

test("[UI-04] 叠加对话框只响应最上层 Escape，Tab 保持在可见操作内", async () => {
  let outer = 0,
    inner = 0;
  render(
    <Dialog
      title="outer"
      onClose={() => {
        outer++;
      }}
    >
      <button>outer action</button>
      <Dialog
        title="inner"
        onClose={() => {
          inner++;
        }}
      >
        <button>inner first</button>
        <button>inner last</button>
      </Dialog>
    </Dialog>,
  );
  const first = screen.getByRole("button", { name: "inner first" }),
    last = screen.getByRole("button", { name: "inner last" });
  for (const el of [first, last])
    Object.defineProperty(el, "getClientRects", {
      value: () => [{ width: 80, height: 30 }],
    });
  await waitFor(() => assert.equal(document.activeElement === first, true));
  last.focus();
  fireEvent.keyDown(document, { key: "Tab" });
  assert.equal(document.activeElement === first, true);
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
  assert.equal(document.activeElement === last, true);
  fireEvent.keyDown(document, { key: "Escape" });
  assert.equal(inner, 1);
  assert.equal(outer, 0);
  cleanup();
});

test("[UI-05] 放弃草稿会清除草稿且保留已保存正文", async () => {
  const { loadDraft } = await import("../src/lib/drafts.ts");
  const a = await repo.create({
    title: "discard fixture",
    subtitle: "",
    content: "kept body",
  });
  let closed = false;
  render(
    <ArticleEditor
      article={a}
      onClose={() => {
        closed = true;
      }}
      onSaved={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "discard me" },
  });
  await waitFor(() => assert.equal(loadDraft(a.id)?.title, "discard me"));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  fireEvent.click(await screen.findByRole("button", { name: "放弃草稿" }));
  await waitFor(() => assert.equal(closed, true));
  assert.equal(loadDraft(a.id), null);
  assert.equal((await repo.get(a.id))!.title, "discard fixture");
  cleanup();
});
test("[UI-06] 修订冲突保留草稿，另存后保留外部新版本", async () => {
  const a = await repo.create({
    title: "conflict fixture",
    subtitle: "",
    content: "initial",
  });
  let saved = false;
  render(
    <ArticleEditor
      article={a}
      onClose={() => {}}
      onSaved={() => {
        saved = true;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "my draft copy" },
  });
  await repo.update(a.id, {
    title: "external update",
    subtitle: "",
    content: "external",
    expectedRevision: a.revision,
  });
  fireEvent.click(screen.getByRole("button", { name: "保存文章" }));
  await screen.findByText(/文章已在其他编辑会话更新/);
  assert.equal(
    (screen.getByLabelText("标题") as HTMLInputElement).value,
    "my draft copy",
  );
  const copy = screen.getByRole("button", { name: "保存为新文章" });
  fireEvent.click(copy);
  await waitFor(() => assert.equal(saved, true));
  assert.equal((await repo.get(a.id))!.title, "external update");
  assert.equal(
    (await repo.list({ query: "my draft copy", sort: "date" })).length,
    1,
  );
  cleanup();
});
test("[UI-07] 保存失败保留输入并允许重试成功", async () => {
  const a = await repo.create({
    title: "failure fixture",
    subtitle: "",
    content: "kept",
  });
  let saved = false;
  const update = repo.update;
  render(
    <ArticleEditor
      article={a}
      onClose={() => {}}
      onSaved={() => {
        saved = true;
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "retry title" },
  });
  repo.update = async () => {
    throw new Error("fixture disk failure");
  };
  try {
    fireEvent.click(screen.getByRole("button", { name: "保存文章" }));
    await screen.findByText("fixture disk failure");
    assert.equal(
      (screen.getByLabelText("标题") as HTMLInputElement).value,
      "retry title",
    );
    assert.equal(saved, false);
  } finally {
    repo.update = update;
  }
  fireEvent.click(screen.getByRole("button", { name: "保存文章" }));
  await waitFor(() => assert.equal(saved, true));
  assert.equal((await repo.get(a.id))!.title, "retry title");
  cleanup();
});
test("[UI-08] 连续评分和长按仅写一次，等待学习步可撤销", async () => {
  const { default: ReviewPage } = await import("../src/pages/ReviewPage.tsx");
  const a = await repo.create({
    title: "review fixture",
    subtitle: "",
    content: "zebrafixture word",
  });
  await repo.createNote({
    articleId: a.id,
    paragraphIndex: 0,
    startOffset: 0,
    endOffset: 12,
    selectedText: "zebrafixture",
    noteText: "可验证的答案",
    style: "underline",
    quotePrefix: "",
    quoteSuffix: " word",
    collect: true,
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ words: [], forms: {} }), {
      headers: { "content-type": "application/json" },
    });
  try {
    render(<ReviewPage onReviewed={() => {}} onOpenArticle={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /开始本批次/ }));
    fireEvent.click(await screen.findByRole("button", { name: /显示答案/ }));
    await screen.findByText("可验证的答案");
    fireEvent.keyDown(document, { key: "3" });
    fireEvent.keyDown(document, { key: "3" });
    fireEvent.keyDown(document, { key: "3", repeat: true });
    await screen.findByText("本批次暂时完成");
    const logs = await repo.listReviewLog();
    assert.equal(logs.length, 1);
    assert.equal((await repo.reviewCounts()).due, 0);
    fireEvent.click(screen.getByRole("button", { name: /撤销上一张/ }));
    await screen.findByRole("button", { name: /显示答案/ });
    assert.equal((await repo.reviewCounts()).due, 1);
    assert.ok((await repo.listReviewLog())[0].undoneAt);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
  }
});
test("[UI-09] 目录保存错误必须出现在当前弹窗内并保留名称输入", async () => {
  const { default: LibraryPage } = await import("../src/pages/LibraryPage.tsx");
  const { within } = await import("@testing-library/react");
  await repo.createFolder("ui-folder-A");
  await repo.createFolder("ui-folder-B");
  render(<LibraryPage onOpen={() => {}} dueCount={0} onGoReview={() => {}} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "管理文件夹ui-folder-B" }),
  );
  const dialog = await screen.findByRole("dialog", { name: "管理文件夹" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "名称" }), {
    target: { value: "ui-folder-A" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
  const alert = await within(dialog).findByRole("alert");
  assert.ok(alert.textContent?.includes("同名"));
  assert.equal(
    (within(dialog).getByRole("textbox", { name: "名称" }) as HTMLInputElement)
      .value,
    "ui-folder-A",
  );
});

test("文章阅读页只开放 Markdown 正文导出", async () => {
  const { default: ReaderPage } = await import("../src/pages/ReaderPage.tsx");
  const article = await repo.create({
    title: "导出测试",
    subtitle: "",
    content: "测试正文",
  });
  render(
    <ReaderPage
      id={article.id}
      onBack={() => {}}
      onNavigate={() => {}}
      onOpenSettings={() => {}}
    />,
  );
  fireEvent.click(await screen.findByText("更多"));
  fireEvent.click(await screen.findByRole("button", { name: "导出文章" }));
  assert.equal(screen.queryByRole("button", { name: "Word · .docx" }), null);
  assert.equal(screen.queryByRole("button", { name: "PDF · .pdf" }), null);
  assert.equal(screen.queryByRole("button", { name: "图片 · .png" }), null);
  assert.ok(screen.getByRole("button", { name: "Markdown · .md" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  fireEvent.click(screen.getByText("更多"));
  fireEvent.click(screen.getByRole("button", { name: "历史" }));
  assert.ok(await screen.findByRole("dialog", { name: "文章修订历史" }));
});

test("日历仅改倒计时也保护草稿，切换编辑不会覆盖输入", async () => {
  localStorage.setItem(
    "reading-practice.calendar.entries",
    JSON.stringify([
      {
        id: "one",
        date: new Date().toLocaleDateString("sv-SE"),
        text: "第一条",
        countdown: false,
      },
      {
        id: "two",
        date: new Date().toLocaleDateString("sv-SE"),
        text: "第二条",
        countdown: false,
      },
    ]),
  );
  const { default: CalendarPage } =
    await import("../src/pages/CalendarPage.tsx");
  render(<CalendarPage />);
  fireEvent.click(screen.getByText("文字记录与倒计时"));
  await screen.findByText("第一条");
  fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[0]);
  await screen.findByLabelText("编辑记录");
  fireEvent.click(screen.getByRole("checkbox", { name: "显示倒计时" }));
  fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[1]);
  fireEvent.click(await screen.findByRole("button", { name: "继续编辑" }));
  assert.equal(
    (screen.getByLabelText("编辑记录") as HTMLTextAreaElement).value,
    "第一条",
  );
  assert.equal(
    (screen.getByRole("checkbox", { name: "显示倒计时" }) as HTMLInputElement)
      .checked,
    true,
  );
  await waitFor(() =>
    assert.equal(screen.queryByRole("button", { name: "继续编辑" }), null),
  );
  fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[1]);
  fireEvent.click(await screen.findByRole("button", { name: "保存后离开" }));
  await waitFor(() =>
    assert.equal(
      (screen.getByLabelText("编辑记录") as HTMLTextAreaElement).value,
      "第二条",
    ),
  );
  assert.equal(
    JSON.parse(localStorage.getItem("reading-practice.calendar.entries")!)[0]
      .countdown,
    true,
  );
  localStorage.removeItem("reading-practice.calendar.entries");
});

test("日历清空已有文本后离开，校验失败时保留输入和记录", async () => {
  const key = "reading-practice.calendar.entries";
  const original = JSON.stringify([
    {
      id: "one",
      date: new Date().toLocaleDateString("sv-SE"),
      text: "原记录",
      countdown: false,
    },
  ]);
  localStorage.setItem(key, original);
  const { default: CalendarPage } =
    await import("../src/pages/CalendarPage.tsx");
  render(<CalendarPage />);
  fireEvent.click(screen.getByText("文字记录与倒计时"));
  await screen.findByText("原记录");
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  const input = (await screen.findByLabelText(
    "编辑记录",
  )) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "" } });
  let moved = false;
  const pending = navigateSafely(() => {
    moved = true;
  });
  fireEvent.click(await screen.findByRole("button", { name: "保存后离开" }));
  await pending;
  assert.equal(moved, false);
  assert.equal(input.value, "");
  assert.equal(localStorage.getItem(key), original);
  assert.ok(await screen.findByText("请填写记录内容后保存。"));
  localStorage.removeItem(key);
});

test("日历保存失败时不得切换日期并保留输入", async () => {
  const key = "reading-practice.calendar.entries";
  localStorage.removeItem(key);
  const { default: CalendarPage } =
    await import("../src/pages/CalendarPage.tsx");
  render(<CalendarPage />);
  fireEvent.click(screen.getByText("文字记录与倒计时"));
  const input = (await screen.findByLabelText(
    "添加记录",
  )) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "未保存内容" } });
  const proto = Object.getPrototypeOf(localStorage),
    original = proto.setItem;
  proto.setItem = function (k: string, v: string) {
    if (k === key) throw new Error("quota");
    return original.call(this, k, v);
  };
  try {
    const day = screen
      .getAllByRole("button", { name: /学习活动/ })
      .find((el) => el.getAttribute("aria-pressed") === "false")!;
    fireEvent.click(day);
    fireEvent.click(await screen.findByRole("button", { name: "保存后离开" }));
    await screen.findByText(
      "保存失败，请检查本地存储空间。输入内容仍保留在页面中。",
    );
    assert.equal(input.value, "未保存内容");
    assert.equal(day.getAttribute("aria-pressed"), "false");
    assert.equal(localStorage.getItem(key), null);
  } finally {
    proto.setItem = original;
  }
});

test("从词汇出处打开文章后返回词汇，而非文章库", async () => {
  const article = await repo.create({
    title: "来源返回测试",
    subtitle: "",
    content: "navigationfixture text",
  });
  await repo.createNote({
    articleId: article.id,
    paragraphIndex: 0,
    startOffset: 0,
    endOffset: 17,
    selectedText: "navigationfixture",
    noteText: "导航测试词",
    style: "underline",
    quotePrefix: "",
    quoteSuffix: " text",
    collect: true,
  });
  const oldScroll = dom.window.HTMLElement.prototype.scrollTo;
  dom.window.HTMLElement.prototype.scrollTo = function () {};
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ words: [], forms: {} }), {
      headers: { "content-type": "application/json" },
    });
  try {
    const { default: App } = await import("../src/App.tsx");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "词汇" }));
    fireEvent.click(
      await screen.findByRole("button", { name: /^navigationfixture/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "定位原文" }));
    fireEvent.click(await screen.findByRole("button", { name: /返回词汇/ }));
    await screen.findByRole("heading", { name: "词汇库" });
    assert.equal(
      screen.getByRole("button", { name: "词汇" }).getAttribute("aria-current"),
      "page",
    );
  } finally {
    cleanup();
    dom.window.HTMLElement.prototype.scrollTo = oldScroll;
    globalThis.fetch = originalFetch;
  }
});

test("保存并阅读使用已保存文章的身份，保存失败不跳转", async () => {
  const article = await repo.create({
    title: "保存阅读测试",
    subtitle: "",
    content: "可阅读正文",
  });
  let opened: { id: string; read: boolean } | null = null;
  const update = repo.update;
  render(
    <ArticleEditor
      article={article}
      onClose={() => {}}
      onSaved={(id, read) => {
        opened = { id, read };
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "修改后" },
  });
  repo.update = async () => {
    throw new Error("保存失败 fixture");
  };
  try {
    fireEvent.click(screen.getByRole("button", { name: "保存并阅读" }));
    await screen.findByText("保存失败 fixture");
    assert.equal(opened, null);
    assert.equal(
      (screen.getByLabelText("标题") as HTMLInputElement).value,
      "修改后",
    );
  } finally {
    repo.update = update;
  }
  fireEvent.click(screen.getByRole("button", { name: "保存并阅读" }));
  await waitFor(() => assert.deepEqual(opened, { id: article.id, read: true }));
  assert.equal((await repo.get(article.id))?.title, "修改后");
});

test("文章列表保存并阅读后直接打开刚才保存的文章", async () => {
  const article = await repo.create({
    title: "列表保存阅读",
    subtitle: "",
    content: "正文测试",
  });
  const oldScroll = dom.window.HTMLElement.prototype.scrollTo;
  dom.window.HTMLElement.prototype.scrollTo = function () {};
  try {
    const { default: App } = await import("../src/App.tsx");
    render(<App />);
    fireEvent.click(
      await screen.findByRole("button", { name: "编辑文章列表保存阅读" }),
    );
    fireEvent.change(screen.getByLabelText("标题"), {
      target: { value: "列表保存阅读完成" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存并阅读" }));
    await screen.findByRole("heading", { name: "列表保存阅读完成" });
    assert.ok(screen.getByRole("button", { name: /返回文章/ }));
    assert.equal((await repo.get(article.id))?.title, "列表保存阅读完成");
    assert.equal(screen.queryByRole("button", { name: "继续编辑" }), null);
  } finally {
    cleanup();
    dom.window.HTMLElement.prototype.scrollTo = oldScroll;
  }
});
test("新建后继续编辑，快捷键保存到同一条练习并保留新草稿的身份", async () => {
  const { saveDraft, loadDraft } = await import("../src/lib/drafts.ts");
  saveDraft({
    articleId: null,
    baseRevision: 1,
    title: "连续编辑练习",
    subtitle: "",
    content: "<p>正文</p>",
    updatedAt: new Date().toISOString(),
  });
  const saved: Array<{ id: string; stay: boolean }> = [];
  render(
    <ArticleEditor
      article={null}
      onClose={() => assert.fail("普通保存应留在编辑器")}
      onSaved={(id, _read, stay) => {
        saved.push({ id, stay });
      }}
    />,
  );
  fireEvent.change(screen.getByLabelText("类型"), {
    target: { value: "practice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存文章" }));
  await screen.findByRole("heading", { name: "编辑文章" });
  const id = saved[0].id;
  assert.equal(saved[0].stay, true);
  assert.equal(loadDraft(null), null);
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "连续编辑练习更新" },
  });
  await waitFor(() => assert.equal(loadDraft(id)?.baseRevision, 1));
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "连续编辑练习" },
  });
  await waitFor(() => assert.equal(loadDraft(id), null));
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "连续编辑练习更新" },
  });
  fireEvent.keyDown(document, { key: "s", metaKey: true });
  await waitFor(() => assert.equal(saved.length, 2));
  assert.deepEqual(saved[1], { id, stay: true });
  const article = (await repo.get(id))!;
  assert.equal(article.title, "连续编辑练习更新");
  assert.equal(article.kind, "practice");
  assert.equal(article.revision, 2);
  assert.equal(loadDraft(id), null);
});

test("文章库按需展开筛选、批量管理和文件夹", async () => {
  const a = await repo.create({
    title: "界面整理测试",
    subtitle: "",
    content: "测试正文",
  });
  const { default: LibraryPage } = await import("../src/pages/LibraryPage.tsx");
  localStorage.removeItem("reading-practice.library");
  render(<LibraryPage onOpen={() => {}} dueCount={0} onGoReview={() => {}} />);
  await screen.findByRole("button", { name: "编辑文章界面整理测试" });
  assert.equal(
    !!screen.queryByRole("checkbox", { name: "选择文章界面整理测试" }),
    false,
  );
  fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: "选择文章界面整理测试" }),
  );
  assert.ok(screen.getByText("已选 1 篇"));
  fireEvent.click(screen.getByRole("button", { name: "完成批量管理" }));
  assert.equal(!!screen.queryByText("已选 1 篇"), false);
  fireEvent.click(screen.getByText("筛选与排序"));
  fireEvent.change(screen.getByLabelText("文章排序"), {
    target: { value: "title" },
  });
  assert.ok(screen.getByText("筛选与排序 · 已调整"));
  fireEvent.click(screen.getByText("文件夹"));
  assert.equal(screen.getByText("文件夹").closest("details")?.open, false);
  fireEvent.click(screen.getByText("文件夹"));
  assert.equal(screen.getByText("文件夹").closest("details")?.open, true);
  const menu = screen
    .getByLabelText("更多操作界面整理测试")
    .closest("details")!;
  fireEvent.click(screen.getByLabelText("更多操作界面整理测试"));
  const { within } = await import("@testing-library/react");
  fireEvent.click(within(menu).getByRole("button", { name: "删除文章" }));
  const confirmation = await screen.findByRole("dialog", { name: "确认操作" });
  fireEvent.click(within(confirmation).getByRole("button", { name: "取消" }));
  assert.equal((await repo.get(a.id))?.title, "界面整理测试");
});

test("完成阅读后仅在有到期词汇时提供复习入口", async () => {
  const { default: ReaderPage } = await import("../src/pages/ReaderPage.tsx");
  const article = await repo.create({
    title: "完成后下一步",
    subtitle: "",
    content: "Reading finished.",
  });
  let reviewed = false,
    returned = false;
  render(
    <ReaderPage
      id={article.id}
      onBack={() => {}}
      onOpenSettings={() => {}}
      onGoLibrary={() => {
        returned = true;
      }}
      onGoReview={() => {
        reviewed = true;
      }}
      dueCount={2}
    />,
  );
  assert.equal(screen.queryByRole("button", { name: /开始复习/ }), null);
  fireEvent.click(await screen.findByRole("button", { name: "标记完成" }));
  fireEvent.click(await screen.findByRole("button", { name: "开始复习 · 2" }));
  assert.equal(reviewed, true);
  fireEvent.click(screen.getByRole("button", { name: "返回文章列表" }));
  assert.equal(returned, true);
  assert.equal((await repo.get(article.id))?.status, "learned");
});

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
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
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

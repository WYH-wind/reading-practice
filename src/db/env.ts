/** Tauri v2 运行时注入 __TAURI_INTERNALS__；纯浏览器（vite dev 调试）为 false */
export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

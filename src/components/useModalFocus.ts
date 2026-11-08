import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
let sequence = 0;
const stack: { id: string; order: number }[] = [];
/** Shared focus boundary for dialogs and the narrow-window reader drawer. */
export function useModalFocus(
  ref: RefObject<HTMLElement>,
  onClose: () => void,
  enabled = true,
  busy = false,
) {
  const id = useId(),
    close = useRef(onClose),
    order = useRef(0);
  if (!order.current) order.current = ++sequence;
  close.current = onClose;
  useLayoutEffect(() => {
    if (!enabled) return;
    const previous = document.activeElement as HTMLElement | null;
    stack.push({ id, order: order.current });
    stack.sort((a, b) => a.order - b.order);
    const frame = requestAnimationFrame(() => {
      if (stack[stack.length - 1]?.id !== id) return;
      ref.current
        ?.querySelector<HTMLElement>(
          '[autofocus],input,textarea,button,[tabindex="0"]',
        )
        ?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const i = stack.findIndex((entry) => entry.id === id);
      if (i >= 0) stack.splice(i, 1);
      if (previous?.isConnected) previous.focus();
    };
  }, [id, enabled]);
  useEffect(() => {
    if (!enabled) return;
    function key(e: KeyboardEvent) {
      if (stack[stack.length - 1]?.id !== id) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!busy) close.current();
      }
      if (e.key === "Tab") {
        const list = [
          ...(ref.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"],[contenteditable="true"]',
          ) ?? []),
        ].filter((el) => el.getClientRects().length);
        if (!list.length) {
          e.preventDefault();
          ref.current?.focus();
          return;
        }
        const first = list[0],
          last = list[list.length - 1];
        if (
          e.shiftKey &&
          (document.activeElement === first ||
            !ref.current?.contains(document.activeElement))
        ) {
          e.preventDefault();
          last.focus();
        } else if (
          !e.shiftKey &&
          (document.activeElement === last ||
            !ref.current?.contains(document.activeElement))
        ) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [id, enabled, busy]);
}

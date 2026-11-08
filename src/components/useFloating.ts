import { useLayoutEffect, useState, type RefObject } from "react";
export function useFloating(
  rect: DOMRect,
  ref: RefObject<HTMLElement>,
  above = false,
) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    function update() {
      const el = ref.current;
      if (!el) return;
      const { width: w, height: h } = el.getBoundingClientRect();
      const margin = 10;
      const left = Math.max(
        margin,
        Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - margin),
      );
      let top = above ? rect.top - h - 8 : rect.bottom + 8;
      if (top < margin) top = rect.bottom + 8;
      if (top + h > innerHeight - margin) top = rect.top - h - 8;
      setPos({
        left,
        top: Math.max(margin, Math.min(top, innerHeight - h - margin)),
      });
    }
    update();
    const observer = new ResizeObserver(update);
    if (ref.current) observer.observe(ref.current);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [rect, ref, above]);
  return pos;
}

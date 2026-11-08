import { useCallback, useEffect, useRef } from "react";
import { registerNavigationGuard } from "../lib/navigation";
import { usePrompt } from "./Confirm";
export function useLeaveGuard(
  dirty: boolean,
  onSave: () => Promise<boolean>,
  onDiscard: () => void,
  busy = false,
) {
  const { prompt, dialog } = usePrompt(),
    ref = useRef({ onSave, onDiscard, busy });
  ref.current = { onSave, onDiscard, busy };
  const check = useCallback(async () => {
    if (ref.current.busy) return false;
    if (!dirty) return true;
    const action = await prompt(
      "还有未保存的修改。可以保存后离开，或放弃这次草稿。",
      [
        { label: "继续编辑", value: "cancel" },
        { label: "放弃草稿", value: "discard", danger: true },
        { label: "保存后离开", value: "save", primary: true },
      ],
      "保存修改",
    );
    if (action === "save") return ref.current.onSave();
    if (action === "discard") {
      ref.current.onDiscard();
      return true;
    }
    return false;
  }, [dirty, prompt]);
  useEffect(
    () => (dirty ? registerNavigationGuard(check) : undefined),
    [dirty, check],
  );
  return { check, dialog };
}

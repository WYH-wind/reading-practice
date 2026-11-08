import { useCallback, useEffect, useRef, useState } from "react";
import Dialog from "./Dialog";
type Choice = {
  label: string;
  value: string;
  danger?: boolean;
  primary?: boolean;
};
export function usePrompt() {
  const [state, setState] = useState<{
    message: string;
    choices: Choice[];
    title: string;
  } | null>(null);
  const pending = useRef<((v: string) => void) | null>(null);
  const resolve = useCallback((value: string) => {
    pending.current?.(value);
    pending.current = null;
    setState(null);
  }, []);
  useEffect(
    () => () => {
      pending.current?.("cancel");
    },
    [],
  );
  const prompt = useCallback(
    (message: string, choices: Choice[], title = "确认操作") =>
      new Promise<string>((resolve) => {
        pending.current?.("cancel");
        pending.current = resolve;
        setState({ message, choices, title });
      }),
    [],
  );
  return {
    prompt,
    dialog: state ? (
      <Dialog title={state.title} onClose={() => resolve("cancel")}>
        <p className="confirm-message">{state.message}</p>
        <div className="modal-actions">
          {state.choices.map((c) => (
            <button
              key={c.value}
              className={
                "btn" +
                (c.danger ? " btn-danger" : c.primary ? " btn-primary" : "")
              }
              onClick={() => resolve(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </Dialog>
    ) : null,
  };
}
export function useConfirm() {
  const { prompt, dialog } = usePrompt();
  const confirm = useCallback(
    async (message: string, label = "删除") =>
      (await prompt(message, [
        { label: "取消", value: "cancel" },
        { label, value: "yes", danger: !label.includes("保存") },
      ])) === "yes",
    [prompt],
  );
  return { confirm, dialog };
}

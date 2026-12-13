// Calls a chat component's handlers for the chat shortcuts (web/chat/shortcuts.ts), whichever
// element has the focus. Each component that owns an action registers for it, so a page with no
// send box still gets the text size and the settings menu.
import { useEffect, useRef } from "react";
import { type ShortcutAction, shortcutFor } from "../../chat/shortcuts.ts";

export type ShortcutHandlers = Partial<Record<ShortcutAction, () => void>>;

export function useChatShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const action = shortcutFor(event, {
        tag: target?.tagName ?? "",
        editable: target?.isContentEditable ?? false,
        inDialog: Boolean(target?.closest("dialog, [role=dialog]")),
      });
      const run = action && latest.current[action];
      if (!run) return;
      // So that the key is not typed into a box that just took the focus.
      event.preventDefault();
      run();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
}

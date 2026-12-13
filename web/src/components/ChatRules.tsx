// The channel's chat rules as a modal card with a Got it button. It opens when a viewer first
// focuses the send box in a channel with rules they have not agreed to, and from the Chat rules
// row of the settings menu. Escape closes it without agreeing. The state is in
// web/src/chat-rules.ts and the agreement in web/chat/rules.ts.
import { useEffect, useId, useRef } from "react";
import type { Rules } from "../../chat/rules.ts";

interface Props {
  rules: Rules;
  close: (agreed: boolean) => void;
}

export function ChatRulesCard({ rules, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  // Got it closes the dialog like Escape does, so the browser gives the focus back; only then
  // does the card go.
  const agreed = useRef(false);

  // Opens as a modal, and gives the focus back to what had it.
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className="chat-card chat-rules"
      aria-labelledby={heading}
      onClose={() => close(agreed.current)}
    >
      <h3 id={heading}>Chat rules</h3>
      <p className="chat-rules-text">{rules.text}</p>
      <button
        type="button"
        className="btn fill chat-rules-agree"
        onClick={() => {
          agreed.current = true;
          dialog.current?.close();
        }}
      >
        Got it
      </button>
    </dialog>
  );
}

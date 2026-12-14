// A read-only value with a Copy button. The button says Copied for a moment; when the clipboard
// refuses, the text is selected so it can be copied by hand. A field that holds a stream key is
// marked secret, so that analytics leave it out (components/secret.ts).

import { useEffect, useId, useRef, useState } from "react";
import { copyText } from "../copy.ts";
import { secret } from "./secret.ts";

const copiedFor = 2000;

interface Props {
  label: string;
  value: string;
  /** The value is or holds a stream key. */
  secret?: boolean;
}

export function CopyField({ label, value, secret: isSecret = false }: Props) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    window.clearTimeout(timer.current);
    if (await copyText(navigator.clipboard, value)) {
      setState("copied");
      timer.current = window.setTimeout(() => setState("idle"), copiedFor);
    } else {
      input.current?.focus();
      input.current?.select();
      setState("failed");
    }
  };

  return (
    <div className="copy-field">
      <label htmlFor={id}>{label}</label>
      <div className="copy-row">
        <input
          {...(isSecret ? secret("mono copy-input") : { className: "mono copy-input" })}
          id={id}
          ref={input}
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          className="btn"
          type="button"
          aria-label={`${state === "copied" ? "Copied" : "Copy"} ${label}`}
          onClick={copy}
        >
          {state === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      {state === "failed" && (
        <p role="status" className="hint">
          Copying did not work. The text is selected: copy it by hand.
        </p>
      )}
    </div>
  );
}

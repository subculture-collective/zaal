// A channel's round badge wherever channels are listed: its avatar, or its initial when it has
// none or the image does not load (#364). The choice is avatarView's. Either way the badge keeps
// its class's size, so rows do not jump. It is decoration: the channel's name is always beside it,
// so the image has no alt text and the initial is hidden from assistive technology.
import { useState } from "react";
import { avatarView } from "../avatar.ts";

export function Avatar({
  name,
  url,
  className = "badge",
}: {
  name: string;
  /** The channel's `avatar_url`; empty or missing for none. */
  url: string | null | undefined;
  /** The size class: `badge` (36 px, sized further by its place) or `side-badge`. */
  className?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const view = avatarView(name, url, failed);
  if (view.kind === "initial") {
    return (
      <span className={className} aria-hidden="true">
        {view.letter}
      </span>
    );
  }
  return (
    <img
      className={className}
      src={view.src}
      alt=""
      loading="lazy"
      decoding="async"
      // A pasted URL can point anywhere, so it learns nothing about the page.
      referrerPolicy="no-referrer"
      onError={() => setFailed(view.src)}
    />
  );
}

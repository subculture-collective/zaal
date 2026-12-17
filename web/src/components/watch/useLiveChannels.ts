// The channels live now, from /api/directory, asked again every 10 s.

import { useEffect, useState } from "react";
import { subscribeDirectory } from "../../directory-poll.ts";
import type { Channel } from "../Directory.tsx";

/** Undefined until the first answer. */
export function useLiveChannels(): Channel[] | undefined {
  const [channels, setChannels] = useState<Channel[] | undefined>();
  useEffect(
    () =>
      subscribeDirectory((channels) => {
        if (channels) setChannels(channels);
      }),
    [],
  );
  return channels;
}

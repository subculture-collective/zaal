import type { ChannelEvent } from "./channel-events.ts";
import { followPoll, type Poll } from "./polls.ts";

/** The alert for a closed poll, or nothing when nobody voted. */
export function pollResult(poll: Poll): ChannelEvent | undefined {
  const most = Math.max(...poll.votes);
  if (!(most > 0)) return;
  return {
    id: `poll:${poll.id}`,
    at: Date.parse(poll.ends_at) * 1000,
    type: "poll.result",
    name: poll.choices.filter((_, i) => poll.votes[i] === most).join(" and "),
    amount: String(most),
  };
}

// No event says a poll closed, so follow the channel's poll and report one that was seen open.
// A poll that closed before the source loaded is old news.
export function pollResults(receive: (event: ChannelEvent) => void) {
  let watched = "";
  let feed: ReturnType<typeof followPoll> | undefined;
  let open = "";
  return {
    refresh: () => feed?.refresh(),
    watch(channel: string) {
      if (channel === watched) return;
      feed?.stop();
      watched = channel;
      open = "";
      feed = channel
        ? followPoll(channel, (poll) => {
            if (!poll) return;
            if (Date.parse(poll.ends_at) > Date.now()) open = poll.id;
            else if (poll.id === open) {
              open = "";
              const result = pollResult(poll);
              if (result) receive(result);
            }
          })
        : undefined;
    },
  };
}

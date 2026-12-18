import { api } from "./account-api.ts";

export interface Poll {
  id: string;
  question: string;
  choices: string[];
  cost: number;
  ends_at: string;
  votes: number[];
  voted: boolean;
}
export interface StartPoll {
  question: string;
  choices: string[];
  seconds: number;
  cost: number;
}

function path(channel: string) {
  return `/api/polls/${encodeURIComponent(channel)}`;
}

export function startPoll(channel: string, body: StartPoll) {
  return api("POST", path(channel), body);
}

export function castVote(channel: string, poll: Poll, choice: number) {
  return api("POST", `${path(channel)}/votes`, {
    poll: poll.id,
    request: crypto.randomUUID(),
    choice,
    extra: poll.voted,
  });
}

// Chat and OBS receive a hint for each change. Batch bursts of votes,
// reread on expiry and recover missed events after a connection drops.
export function followPoll(channel: string, show: (p: Poll | null) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let end: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  function refresh() {
    if (stopped || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      const n = ++latest;
      void api<Poll | null>("GET", path(channel))
        .then((p) => {
          if (stopped || n !== latest) return;
          show(p);
          clearTimeout(end);
          const left = p ? Date.parse(p.ends_at) - Date.now() : 0;
          if (left > 0) end = setTimeout(refresh, left);
        })
        .catch(() => {
          /* Retry on the next tick. */
        });
    }, 200);
  }
  refresh();
  const fallback = setInterval(refresh, 15000);
  return {
    refresh,
    stop() {
      stopped = true;
      clearInterval(fallback);
      clearTimeout(timer);
      clearTimeout(end);
    },
  };
}

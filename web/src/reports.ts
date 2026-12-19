// Reports of a channel, a past broadcast, a clip, a chat message or a chatter: what a viewer may pick as the reason, sending one to
// controld's /api/reports, and the open reports moderators read. The calls are described in
// control/README.md#reports.

import { watchPage } from "./channel.ts";

export type ReportTarget =
  | { type: "channel"; id: string }
  /** A past broadcast: `id` is `<stream>/<recording>`. */
  | { type: "broadcast"; id: string }
  /** A clip: `id` is the clip's id. */
  | { type: "clip"; id: string }
  /** A chat message: `id` is `<channel>/<message id>`; `chat` is what the viewer saw. */
  | { type: "chat_message"; id: string; chat: ChatSeen }
  /** A chatter: `id` is `<channel>/<account id>`. */
  | { type: "chat_user"; id: string };

/** What a viewer saw of a chat message; chat expires, so the report keeps it. */
export interface ChatSeen {
  /** The sender's account. */
  user_id: string;
  text: string;
  /** When the chat service received the message, in Unix milliseconds. */
  sent_at_ms: number;
}

/** The reasons controld takes, with how the form words them. */
export const REPORT_REASONS = [
  { value: "spam", label: "Spam or scam" },
  { value: "harassment", label: "Harassment or bullying" },
  { value: "hate", label: "Hateful content" },
  { value: "sexual", label: "Sexual content" },
  { value: "violence", label: "Violence or dangerous acts" },
  { value: "self_harm", label: "Self-harm" },
  { value: "other", label: "Something else" },
] as const;

export const MAX_NOTE = 500;

/** What a report of a chat message or a chatter kept. */
export interface ChatEvidence {
  channel: string;
  user_id: string;
  user: string;
  /** For a message only. */
  text?: string;
  sent_at?: string;
}

export interface OpenReport {
  id: number;
  reporter: string;
  target_type: string;
  target_id: string;
  reason: string;
  note: string;
  created_at: string;
  chat?: ChatEvidence;
}

/** Sends a report; throws with controld's reason if it refuses. */
export async function sendReport(
  target: ReportTarget,
  reason: string,
  note: string,
): Promise<void> {
  const response = await fetch("/api/reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      target_type: target.type,
      target_id: target.id,
      reason,
      note,
      ...("chat" in target && { chat: target.chat }),
    }),
  });
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(error ?? `report: ${response.status}`);
  }
}

/** The open reports, newest first; throws if the account may not read them. */
export async function openReports(signal?: AbortSignal): Promise<OpenReport[]> {
  const response = await fetch("/api/reports", { signal });
  if (!response.ok) throw new Error(`reports: ${response.status}`);
  return ((await response.json()) as { reports: OpenReport[] }).reports;
}

/** How a reason reads in the list. */
export function reasonLabel(reason: string): string {
  return REPORT_REASONS.find((r) => r.value === reason)?.label ?? reason;
}

/** The page a moderator opens to see what a report is about, if it has one. */
export function targetPage(
  report: Pick<OpenReport, "target_type" | "target_id" | "chat">,
): string | undefined {
  if (report.chat) return watchPage(report.chat.channel);
  return report.target_type === "clip"
    ? `/clips/${encodeURIComponent(report.target_id)}`
    : undefined;
}

/**
 * What a report is about, in a line: "channel alice", "broadcast alice.hang, 20260101T120000Z",
 * "message from bob in alice.hang" or "chatter bob in alice.hang".
 */
export function describeTarget(
  report: Pick<OpenReport, "target_type" | "target_id" | "chat">,
): string {
  const { chat } = report;
  if (chat) {
    return `${report.target_type === "chat_message" ? "message from" : "chatter"} ${chat.user} in ${chat.channel}`;
  }
  return `${report.target_type} ${report.target_id.replace("/", ", ")}`;
}

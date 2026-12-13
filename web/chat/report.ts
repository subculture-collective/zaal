// What a report from the chat carries (web/src/components/ChatReport.tsx). No DOM, so it runs
// under `node --test`. Chat expires, so the report keeps what the viewer saw.
import type { ReportTarget } from "../src/reports.ts";

/** What a report is about, as far as the chat knows. */
export type ChatReportTarget =
  | {
      kind: "message";
      line: { id: string; userId: string; user: string; text: string; receivedAtMs: number };
    }
  | { kind: "user"; userId: string; name: string };

/** Whether the viewer, named `viewer`, is the one named `name`; nobody can report themselves. */
export function isSelf(viewer: string | null, name: string): boolean {
  return viewer?.toLowerCase() === name.toLowerCase();
}

/** The report to send for a target in a chat channel (`chat:<stream>`). */
export function reportFor(channel: string, target: ChatReportTarget): ReportTarget {
  const stream = channel.replace(/^chat:/, "");
  if (target.kind === "user") return { type: "chat_user", id: `${stream}/${target.userId}` };
  const { line } = target;
  return {
    type: "chat_message",
    id: `${stream}/${line.id}`,
    chat: { user_id: line.userId, text: line.text, sent_at_ms: line.receivedAtMs },
  };
}

// What chat:screentest answers. An empty action is a message that would pass.
export type ScreenTest = { action: string; rule: string; logged: string[] | null };

const outcomes: Record<string, string> = {
  hold: "Would be held for review",
  delete: "Would be deleted",
  timeout: "Would time out the sender",
};

export function testResult({ action, rule, logged }: ScreenTest): string {
  const outcome = action ? `${outcomes[action]}: ${rule}.` : "Would pass.";
  return logged?.length ? `${outcome} Logged only: ${logged.join(", ")}.` : outcome;
}

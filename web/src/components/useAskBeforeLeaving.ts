// Asks before a page is left while a part of it has something to lose. The router takes one blocker
// at a time, so the parts give their questions here and the page asks them all at once.

import { useEffect, useId } from "react";
import { useBlocker } from "react-router";

const questions = new Map<string, string>();

/** What to ask before the page is left, or false while nothing would be lost. */
export function useAskBeforeLeaving(question: string | false) {
  const key = useId();
  useEffect(() => {
    if (!question) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    questions.set(key, question);
    addEventListener("beforeunload", warn);
    return () => {
      questions.delete(key);
      removeEventListener("beforeunload", warn);
    };
  }, [key, question]);
}

/** Asks the questions, once in a page that has them. A change of section leaves nothing. */
export function useLeaveGuard() {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      questions.size > 0 &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    // A busy page gets here late, when what would have been lost may be over already.
    if (questions.size === 0) blocker.proceed();
    else if (confirm([...questions.values()].join("\n\n"))) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
}

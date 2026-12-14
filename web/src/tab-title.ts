// The browser tab's title, which two parts of the watch page write: the page itself says what
// is playing, and the chat puts a count of unread mentions in front. Each sets its own part
// here and the tab shows both, so neither overwrites the other.
export interface TabTitle {
  /** The title without a count; the count in front of it stays. */
  setBase(title: string): void;
  /** The number of unread mentions to show in front of the title; zero shows none. */
  setUnread(count: number): void;
}

/** A tab title that reads and writes through `read` and `write`. */
export function createTabTitle(read: () => string, write: (title: string) => void): TabTitle {
  // Until the page names itself, what the tab says when the first count arrives.
  let base: string | undefined;
  let unread = 0;
  // The count is added here and never stripped from a title, which a streamer may start with
  // "(2) ".
  const show = () => {
    const title = base ?? read();
    write(unread > 0 ? `(${unread}) ${title}` : title);
  };
  return {
    setBase(title) {
      base = title;
      show();
    },
    setUnread(count) {
      base ??= read();
      unread = count;
      show();
    },
  };
}

/** The title of this page's tab. */
export const tabTitleOfPage = createTabTitle(
  () => document.title,
  (title) => {
    document.title = title;
  },
);

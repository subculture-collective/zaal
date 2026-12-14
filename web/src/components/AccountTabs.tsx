// The account page's tabs (#391). The selected tab is the address fragment, so a link opens it
// and the back button returns to the one before. Every panel stays mounted and the others are
// hidden, so a half-filled form or an enrolment in progress survives a trip to another tab.

import { type ReactNode, useSyncExternalStore } from "react";
import { type AccountTab, hashOf, tabAfterKey, tabFromHash, tabLabels } from "../account-tabs.ts";

const subscribe = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};
const currentHash = () => window.location.hash;

const tabId = (tab: AccountTab) => `account-tab-${tab}`;
const panelId = (tab: AccountTab) => `account-panel-${tab}`;

interface Props {
  tabs: readonly AccountTab[];
  panels: Record<AccountTab, ReactNode>;
}

export function AccountTabs({ tabs, panels }: Props) {
  const hash = useSyncExternalStore(subscribe, currentHash, () => "");
  const selected = tabFromHash(hash, tabs);

  const choose = (tab: AccountTab) => {
    if (tab !== selected) window.location.hash = hashOf(tab);
  };

  return (
    <>
      <div role="tablist" aria-label="Account" className="account-tabs">
        {tabs.map((tab) => (
          <button
            key={tab}
            id={tabId(tab)}
            type="button"
            role="tab"
            aria-selected={tab === selected}
            aria-controls={panelId(tab)}
            tabIndex={tab === selected ? 0 : -1}
            onClick={() => choose(tab)}
            onKeyDown={(event) => {
              const next = tabAfterKey(tabs, tab, event.key);
              if (!next) return;
              event.preventDefault();
              choose(next);
              document.getElementById(tabId(next))?.focus();
            }}
          >
            {tabLabels[tab]}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab}
          id={panelId(tab)}
          role="tabpanel"
          aria-labelledby={tabId(tab)}
          hidden={tab !== selected}
        >
          {panels[tab]}
        </div>
      ))}
    </>
  );
}

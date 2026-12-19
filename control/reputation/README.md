# Site admin account review

**Proposed v1, off by default.** The owner must review the weights, correction
process and [viewer disclosure](../../site/viewer-guide/index.html#rules)
before enabling it. Only the disposable browser test stack opts in here.
For an approved installation set `REPUTATION_ENABLED=true` on controld and
restart it. Unset it and restart to disable reads and decisions. Cleanup
continues while disabled.

Open **Account reputation** in the moderation console. Select a chatter or
enter an exact account name, then choose **Review account**. A lower score
suggests a closer look. There is no threshold for taking action. The score
cannot change access, chat, recommendations, roles or moderation decisions.

## What counts

Check the original chat audit action and any appeal before confirming a
distinct incident. The source shows the chat audit sequence and ban revision
separated by a slash. A current site admin other than the person who issued
the ban and the affected account must confirm it. Leave it pending if the
evidence is unclear. Exclude duplicates, mistakes and coordinated bans.
Exclusion wins over confirmation permanently for that source, even if two
admins submit at once. It leaves the actual ban alone.

Only retained, active chat bans qualify. The review reads the exact account's
chat audit entries and checks the current ban revision in JetStream. It never
uses private notes, message text, reports, flags or shares, suspected evasion,
addresses, network matches or personal characteristics. A successful appeal
(including a shortened ban), unban, replacement or deleted source removes the
old contribution and explanation on the next lookup. A replacement needs a
fresh decision. An unsuccessful appeal adds nothing.

## Calculation and examples

Start from 100. For each confirmed ban less than 30 days old subtract 20.
From 30 days through just before 90 days subtract 10. At 90 days the ban
drops out. Age runs in 24-hour periods from the original action, regardless
of the review date. Count each source once and at most the newest confirmed
ban per UTC calendar day across all channels. Stop at zero. Without a counting
incident the result is **Insufficient history**, with no numeric value.

As of 18 December 2026 at noon UTC, all examples use noon UTC actions.

| Account history | Result |
| --- | --- |
| New account or only pending bans | Insufficient history |
| Confirmed 17 December ban, shared five times | 80 |
| Two confirmed bans on 17 December across channels | 80 |
| Confirmed bans on 17 December and 18 November | 70 |
| December ban overturned, November ban stands | 90 |
| Only a 19 September ban remains, now 90 days old | Insufficient history |

The daily cap limits coordinated activity but cannot identify the same
incident repeated across days. Check for that during review. Do not count
a ban merely because other channels acted.

## Privacy and corrections

Every request checks the current site role. The admin-only
`HEAD /api/admin/reputation` reports availability. `GET` on
`/api/admin/reputation/{name}` returns one calculation with newest bans
first. There is no bulk ranking or score filter. `POST` to the same path
takes the displayed source and an action of `confirm` or `exclude`.
The browser requests a fresh review after each decision. A source outage
returns an error. No score snapshot is stored.

For a correction request, verify the account and action, check the appeal
outcome, exclude any incorrect source and reopen the review to check the
result. Handle changes to the underlying ban through the normal appeal
process. The private Postgres table `reputation_audit` records each read and
decision with the admin, account, time and decision source. It sends no chat
events. Hourly cleanup removes entries after 90 days. Deleting the reviewed
account removes its entries, and deleting the reviewer clears their ID.
Chat's separate audit log retains source actions for up to a year.

# Channel levels

Open **Channel levels** on a channel page. The owner can rename the five
chat badges and turn on a leaderboard. A signed-in viewer can hide their
entry even before the owner enables the board. Hiding affects the board
only. Badges are still visible in chat.

| Lifetime credits | Default badge |
| ---: | --- |
| 0 | Newcomer |
| 300 | Regular |
| 1,000 | Local |
| 5,000 | Veteran |
| 10,000 | Legend |

Only positive ledger amounts in this channel count. Spending points keeps
the badge. The leaderboard lists the top 20 visible accounts with credits.
It starts off. The levels migration stores names, the switch and individual
opt-outs. It never copies totals.

Under `/api/channels/{name}/levels`, GET returns the settings and visible
leaders. PUT replaces the five labels (1–20 characters each) and leaderboard
switch for the owner. PUT to `/privacy` with `{"hidden":true}` hides the
current account. POST to `/badges` accepts up to 200 sender UUIDs and returns
only their badge labels. Chat refreshes visible labels when the owner saves,
when senders change and every 30 seconds to pick up new credits.

# Channel giveaways

On the producer desk, the channel owner opens **Giveaways**, describes
the prize and chooses a duration (15–3,600 seconds) and 1–50 winners.
One giveaway runs at a time. The streamer provides every prize. Entry
never needs money.

Viewers sign in and click **Enter giveaway** in chat or send `!enter`.
The owner can choose another keyword starting with `!` and up to 32
letters, digits or hyphens. Existing built-ins, clip commands and custom
replies take precedence. Chat displays the exact command, the closing
time and the requirements.

- Set any combination of full days following, minutes watched live and
  channel points. Zero disables a requirement. Unfollowing resets follow age.
- A points entry asks for confirmation on the button. In chat include the
  advertised price, for example `!enter 100`. The button and chat share
  one entry per account and one debit. A failed entry costs nothing.
- Chat commands use the admitted JetStream intake, including approved
  holds. A delayed message cannot enter a later giveaway. Both the message
  time and the server's entry check must fall inside the window.

## Draws and history

Controld checks for ended giveaways every second and resumes after a
restart. It generates a fresh 32-byte seed with Go's `crypto/rand` for
each draw. To reproduce a draw, remove previous winners, concatenate
the seed bytes with each entrant's 16 UUID bytes, and sort by SHA-256
of those bytes in ascending order. The UUID breaks ties. Take up to the
requested number of winners. An empty draw still records its seed.

The Zaal bot announces winners in groups of ten through chatd's moderated
sender. It retries transport failures and rate limits. The owner can
reroll from the remaining entrants without charging anyone again.
**Recent draws** shows the latest 30 giveaways, including each round's
winners, seed and time. A reroll replaces the selection and keeps earlier
rounds in history.

The hourly retention job deletes entries 30 days after closing. Rerolls
stop at that deadline. Draw records and winner references remain.
Deleting a viewer removes their entries and replaces their name in draw
history with “deleted user”. Deleting the channel removes its giveaway data.

## Storage and checks

The giveaway goose migration runs after points. It carries completed watch
intervals and partial intervals across stream changes in `giveaway_watch`
with a trigger on decreases of `point_watch.watched_ms`. The current
remainder counts too. A cap or a zero award does not stop the clock.
For viewing before the migration, only recorded five-minute watch awards
and the current remainder are recoverable.

Run `make check-go`, `make check-web` and, with the local e2e dependencies
installed, `cd web && npm run e2e -- e2e/giveaway.spec.ts --project=main --workers=1`.

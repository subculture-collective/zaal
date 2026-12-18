# Channel polls

A streamer can start a poll on the producer desk. Moderators can type
`/help` in that channel's chat and choose **Open poll desk**. Either can
also type one of these commands in chat.

```text
/poll 60 | Next map? | Forest | Ocean
/poll 90 25 | Next map? | Forest | Ocean | Desert
```

The first number is the duration in seconds (5 to 3,600). The optional
second number is the price of each extra vote in channel points. Omit it
or use zero for one vote per account. Give 2 to 5 distinct choices. The
question can have up to 120 characters and each choice up to 60.

One poll runs at a time. Sign in and vote in chat. The first vote is free.
The button for an extra vote shows its price and asks for confirmation.
The latest results remain available after time runs out.

## Show results in OBS

From the owner's desk, choose **Pair poll browser source**. Add the
displayed URL ending in `/poll.html` to OBS. While off air, use **Interact**
to paste the single-use code and choose **Pair**. The code expires in
five minutes. The source uses the existing channel event credential and
can reconnect after a reload. Keep the code out of the URL.

## API and storage

GET `/api/polls/{channel}` returns the latest poll or null. Use the channel
name in chat or its UUID from the paired event grant. Counts are public.
Only the caller's own free vote status is included.

POST to the same route with `question`, `choices`, `seconds` and `cost`
to start a poll. Both entry points check current moderation rights and
record starts in the chat audit log when the broker is available.
POST to its `/votes` route with the poll UUID in `poll`, a fresh UUID in
`request`, a zero-based `choice` and a boolean `extra`. Reuse the same
request UUID when retrying a vote. The database enforces one free vote
and checks the deadline. A paid vote and its ledger entry commit together.

The polls package owns its goose migration. Votes disappear with the
account or channel. Chat and browser sources fetch results on a change
notification, at expiry and every 15 seconds to recover from missed events.

# Plan: bring backline's and clpr's features into Zaal

On 2026-12-17 the owner asked for the useful features of [backline](https://github.com/subculture-collective/backline) and the bot and features of [clpr](https://github.com/subculture-collective/clpr) in Zaal. This plan says what to build, what to leave out, the order, and the decisions already made. It follows the approach of #347, which brought Overlaid's stream desk into Zaal.

Roadmap: #271.

## Approach

- Write the features as Zaal code, with no runtime link to either project. Zaal owns its accounts, chat, follows and clips, so each feature reads them directly.
- Read the sources for design, then write the code fresh, as #347 did. backline is GPL-3.0-or-later and clpr is MIT; both can be combined with Zaal's AGPL-3.0.
- Both projects carry on unchanged. Zaal imports none of their data (owner's decision).
- Each work issue is one reviewable PR, under an epic, under #271.

## What the sources are

**clpr** is a mature Go and React site for finding Twitch clips by creator, topic and tag. Its "bot" is small: a read-only Twitch IRC listener. It picks up clip links that viewers post in chat and puts them in a queue. The streamer approves, rejects and reorders the queue live, for reaction shows. The bot never writes to chat.

**backline** is a Discord bot with a dashboard, in a private pilot. Its 24 modules have real code and about 180 tests. The infrastructure documents (Kubernetes, Terraform, autoscaling) describe things the code does not do.

## Already in Zaal, so not rebuilt

These source features are already in Zaal: custom commands, timers, counters, quotes, chat screening rules, phrase nukes, slow mode, followers-only and emote-only chat, reports, chat rules before a first message, follows and notifications, overlays and alerts, goals, post-broadcast summaries, and clips with titles.

Zaal also keeps a moderator audit log for 365 days (`control/chat/audit.go`). The moderation epic builds on it rather than adding a second log.

## Owner decisions (2026-12-17)

- **Scope:** the clip library, moderation depth, community features, and the clip room.
- **Clip room:** accepts Zaal clips and recordings, plus YouTube and Twitch clip links. External links play as embeds and are never downloaded.
- **Channel points:** add them. Polls, giveaways, levels and predictions build on them.
- **Earning rates:** 10 points every 5 minutes, at most 200 an hour, and 300 for following. Each streamer can change them.
- **Predictions:** include betting-style predictions on points.
- **Giveaway prizes:** the streamer provides every prize. Zaal only runs the entry and the draw.
- **Old projects:** keep them separate. Zaal imports no data from them.
- **Left out for now:** transcript search, the weekly streamer digest, outbound webhooks and Discord posts, and clip embeds on other sites. A later plan can add them.

## Epics

### AN. Clip library (from clpr)

Turn clips from a per-channel list into a library viewers can sort, keep and share.

1. **Tags on clips.** The clip's maker and the channel's streamer and moderators add up to 5 tags. Tags have a slug, a display name and an optional parent from a site taxonomy. Admins can merge, rename and block tags. Tag pages list clips, and search matches tags.
2. **Suggested tags.** When a clip is made, suggest tags from its title, the broadcast's category and the channel's common tags. Nobody has to accept them. Tags from transcripts wait for transcript search.
3. **Favourites and votes.** A signed-in viewer can favourite a clip and vote it up. Each account gets one vote per clip. Moderator-hidden clips take no votes.
4. **Clip feeds.** Hot (votes weighted by age), Top (day, week, month, all time) and New, site-wide and per channel and tag. They replace the clip sort on Browse and fill the channel Home tab.
5. **Playlists.** Public, unlisted or private, up to 500 clips, with a share link. A playlist can hold recordings with a start and end time as well as clips. A clip that is deleted or hidden drops out without breaking the playlist.
6. **Playlist collaborators and likes.** The owner invites up to 10 editors by name. Viewers can like a playlist.
7. **Watch queue.** Play a playlist or a feed in order, with next and previous and autoplay. A queue held in the browser covers signed-out viewers.

Out of scope: scripted playlists that build themselves on a schedule, countdown videos, and weekly clip-pack downloads. Each can come back later as an issue of its own.

### AO. Clip room (clpr's bot)

A viewer sends a clip with a chat command. The streamer reviews it on the producer desk and shows it on stream.

1. **Submissions in chat.** `!submit <link>` is handled by the `zaal` bot. The streamer can rename the command. The bot accepts:
   - Zaal clip and recording links, including a recording time;
   - YouTube videos and Shorts;
   - Twitch clips.

   It rejects any other host, with a reason. Each chatter may submit one link every 30 seconds, and the queue holds at most 200 items. The bot replies once to say whether the link was queued. A submission for a link already in the queue counts as a vote for it.
2. **Submission windows.** The streamer opens and closes the room from the desk or with `!room open|close`, with an optional end time. Approval is manual or automatic. Followers-only and minimum account age apply if the channel has set them.
3. **Queue on the producer desk.** Each item shows its title, length and submitter. The streamer can approve, reject, skip, reorder and play it. External items play in a privacy-enhanced embed (`youtube-nocookie.com`, the Twitch embed with Zaal as `parent`). Zaal stores the URL, title and thumbnail only, never the video.
4. **Now-showing browser source.** A Zaal overlay shows the current item's title and who sent it. In a later issue the mixer can draw it into the program feed (#530).
5. **Moderation.** Rejected and removed submissions go to the audit log. A banned or timed-out chatter's pending items are removed.

### AP. Moderation depth (from backline)

1. **Warn.** `/warn <user> <reason>` posts a notice only that viewer sees. They must acknowledge it before they can chat again. It is recorded in the audit log.
2. **Viewer history.** The user card shows the viewer's warns, time-outs, bans, deleted messages and reports in this channel, read from the audit log. Moderators can also write private notes on a viewer.
3. **Spam limits.** These are per-channel limits on messages per 10 seconds, mentions per message and repeated identical messages. Each limit has an action: hold, delete, time out or log only.
4. **Log-only rules.** Every screening rule (#547) and spam limit can be set to log only. The desk then shows what the rule would have caught, so the streamer can test it before turning it on.
5. **Raid mode.** Raid mode turns on when more new accounts or first-time chatters arrive in a minute than the streamer's threshold allows, or when a moderator runs `/raidmode`. It sets followers-only, slow mode and a minimum account age at once, and turns them off again after a set time. Moderators are told on the desk.
6. **Appeals.** A banned viewer can send one appeal per ban every 30 days from the channel page. The streamer and moderators get an inbox with the ban's audit entry, the viewer's history and the appeal. They can unban, shorten the ban or keep it, with a reply. Appeals and replies are deleted 180 days after they close.

Out of scope: backline's presence analytics and suspicion scores. They track viewers in ways Zaal should not. Discord's role panels, server snapshots and restore are also out.

### AQ. Channel points

A per-channel currency viewers earn by watching and spend on what the streamer offers. Points cannot be bought, sold, traded or cashed out.

1. **Ledger.** An append-only table records every grant and spend with a reason and an idempotency key. Balances are derived from it. A viewer's balance in one channel cannot be spent in another.
2. **Earning.** Points are earned only while all of these hold:
   - the viewer is signed in;
   - the broadcast is live;
   - the player is visible and has played in the last minute.

   The player reports a heartbeat, and controld checks it against the broadcast and the session. The default is 10 points every 5 minutes, capped at 200 an hour. Following earns a one-time 300-point bonus, and a first chat message per stream earns a small one. The streamer can change the amounts.
3. **Balance in chat and on the channel page.** The balance shows next to the chat box, and `!points` answers in chat.
4. **Custom rewards.** The streamer defines rewards with a cost, a cooldown, a stock limit, and an option to ask the viewer for text. Redemptions go to a queue on the desk. The streamer can fulfil one or refund it, and a refund writes a reverse ledger entry. Redemptions can trigger a Zaal alert overlay (#527).
5. **Predictions.** The streamer or a moderator opens a prediction from the desk or with `/predict`. It has 2 to 10 outcomes and a betting window of 30 seconds to 30 minutes. Viewers stake points on one outcome, up to a limit the streamer sets. When the window closes, betting locks. The streamer then resolves the prediction, and the winners split the whole pool in proportion to their stakes, rounded down. If the prediction is cancelled, every stake is refunded. Each stake, payout and refund is a ledger entry with the prediction's id, so a resolution can be run twice without paying twice. The streamer and the channel's moderators cannot bet in their own channel. A prediction source shows the outcomes, the pool and the odds live. Only viewers whose stored birth date makes them 18 or older can bet, and any viewer can hide predictions in chat settings.
6. **Moderation and abuse.** Points cannot be earned while banned or timed out. A moderator can grant or remove points, and each grant or removal is audited. The streamer can reset the channel's points.

Out of scope: trades, inventory and economy games.

### AR. Community (from backline)

1. **Polls.** The streamer or a moderator starts a poll with `/poll` or from the desk. A poll has 2 to 5 choices and a duration. Each account gets one vote. A poll can optionally let viewers spend points for extra votes. Results show in chat and in a poll browser source.
2. **Giveaways.** A giveaway has a prize description, an entry keyword or button, and eligibility rules: follower for N days, a watch time, or a points cost. The draw is server-side with a recorded seed, and the streamer can reroll it. Winners are announced by `zaal` in chat and kept in the giveaway history. Entry never needs money. The streamer provides every prize, and the giveaway form says so.
3. **Levels.** Each viewer has a level in each channel. It comes from the lifetime points they earned there, so there is no second XP counter. Levels show as a chat badge from a set the streamer can rename. A channel leaderboard is opt-in for the streamer, and a viewer can hide themselves from it.
4. **Suggestions.** Viewers post suggestions on the channel page and vote on them. The streamer marks each one planned, done or declined, with a note.
5. **Scheduled announcements.** The streamer schedules one-off or weekly chat messages with a time zone. Daylight saving changes are handled the way backline does. There is also a stream schedule on the channel page. It feeds a "going live soon" message, and followers can opt in to a notification.

Out of scope: birthdays, AFK status, Discord-style tickets and audio or soundboards.

## Order

Issues in a wave do not depend on each other.

1. **Wave 1.**
   - Tags (AN1).
   - Favourites and votes (AN3).
   - The points ledger and earning (AQ1, AQ2).
   - Warn and viewer history (AP1, AP2).
   - Clip room submissions in chat (AO1).
2. **Wave 2.**
   - Clip feeds (AN4).
   - Playlists (AN5).
   - Suggested tags (AN2).
   - The clip room queue on the desk and submission windows (AO2, AO3).
   - Spam limits and log-only rules (AP3, AP4).
   - Points balance and custom rewards (AQ3, AQ4).
   - Polls (AR1).
3. **Wave 3.**
   - Collaborators and the watch queue (AN6, AN7).
   - The now-showing source and clip room moderation (AO4, AO5).
   - Raid mode and appeals (AP5, AP6).
   - Predictions and points moderation (AQ5, AQ6).
   - Giveaways, levels, suggestions and scheduled announcements (AR2 to AR5).
4. **Wave 4.**
   - Deploy.
   - The owner's live check with a test stream: submit, approve and play a clip and a YouTube link; earn and redeem points; run, resolve and cancel a prediction; run a poll and a giveaway; trigger raid mode.

## Rules for every PR

- `make check-web` and the web e2e specs a PR touches stay green. Go changes keep their package tests green.
- New tables come with migrations that only add tables or columns, so the previous controld keeps running on the new schema.
- Chat-facing features go through chatd's existing paths: commands, the held-message path and the audit log. They do not add a second path.
- Web-only changes deploy by replacing `web/dist`. Any other change needs `deploy/tv/install.sh`, which restarts the live services, so check `/api/directory` for a live channel first.

## Verification

Each epic closes when:

- its issues are merged;
- the e2e specs cover the main path: tag and find a clip; build and share a playlist; submit, approve and play a clip room item; warn and appeal; earn and redeem points; resolve a prediction; run a poll and a giveaway;
- the owner has checked it live on a test stream.

## Open questions

None. The owner settled the earning rates, predictions and giveaway prizes on 2026-12-17.

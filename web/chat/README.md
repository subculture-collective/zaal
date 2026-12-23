# Chat panel

The chat panel of the watch page (beside the video) and of the chat page
(`chat.html`, no video). The protocol it speaks is in
[deploy/chat](../../deploy/chat/README.md#client-protocol).

## Names

Each row shows the sender's name in the colour chatd stamped on the message, after
a badge for a streamer, moderator, admin or one of the channel's
[VIPs](../../deploy/chat/README.md#vips) ([identity.ts](identity.ts),
[ChatName.tsx](../src/components/ChatName.tsx)). The fields are described in
[deploy/chat](../../deploy/chat/README.md#client-protocol).

## User cards

A click on a name, or on a `@mention`, opens the user's card
([ChatCard.tsx](../src/components/ChatCard.tsx), [card.ts](card.ts)) beside it, with
their name and badges and their latest messages in this channel, at most 20, newest first.
Guests can open it, on the watch page, in the pop-out and beside a recording.

- **Placement.** The card is in the log's box, above or below the name it was opened from,
  wherever it fits or there is more room, and is never wider than the chat column, so on a phone
  it stays inside it. It is as tall as its content up to 480 px, then scrolls.
- **Not modal.** The log keeps scrolling and taking messages and the send box works while it
  is open. Another name replaces it. Escape or × closes it and gives the focus back to the name,
  unless the focus has moved on, to the send box for one. Escape pressed in the send box does not
  close it. The card takes the focus when it opens, so a keyboard reader starts in it.
- **Loading.** The name is there at once, and the messages show as three grey rows, the shape
  of the list, until the answer comes.
- **Scrolling.** The card closes when its name leaves the log: scrolled out of view, or its row
  unmounted, as the log mounts only the rows in view ([virtual.ts](virtual.ts)). While the name
  is in view the card follows it. It never stays up beside another message. The one exception
  is Hide messages, which takes the user's rows out of the log: the card then stays where it
  was until it is closed.

A name opens its card by account ID; a mention has only the name, which the chat service
matches in any letter case. The messages come from
[`chat:card`](../../deploy/chat/README.md#client-protocol) (not the moderators' `chat:user`),
which reads the channel's replay log, so deleted and held messages are not in it, and does
not look far back on a busy day. The panel holds the card, not the row, which may leave the
DOM as the log scrolls; the log draws the card in its box.

## Hiding a user

The card has Hide messages, which takes the user's messages, and replies that quote them, out
of this viewer's log, live and beside a recording ([hidden.ts](hidden.ts)). Nobody else is
affected, and the user is not told. The list is by account and kept with the
[settings](#settings), so it holds in every channel; the settings panel lists the hidden users,
each with a button that shows them again. A reply names the user it quotes, not their account,
so replies are matched by that name. A hidden user's messages are still in the room's state, so
showing them again brings back what was said meanwhile.

## Reporting a message or a user

A row has a flag button, "Report what X said", and the user's card has Report user and, beside
each listed message, a flag button that reports it. All of them open a modal dialog
([ChatReport.tsx](../src/components/ChatReport.tsx)) with the form and the reasons of every other
report ([ReportForm.tsx](../src/components/watch/ReportForm.tsx)), and the dialog quotes the
message. A guest is asked to sign in instead. Your own rows and card have no report buttons, and
controld refuses a report of yourself.

The report carries what the viewer saw, because chat expires after 24 hours: the message's ID,
text and the time the chat service received it, and the sender's account ([report.ts](report.ts)).
The panel holds the dialog, as it holds the card. The recording's chat replay offers the same
buttons. The API and what moderators see are in
[control/README.md](../../control/README.md#chat-reports).

## Moderating from the chat column

A moderator, admin or the channel's streamer (`room.moderator` in `chat:history`'s reply) gets a
delete button on each row, and in a user's card a Moderation section
([ChatModerate.tsx](../src/components/ChatModerate.tsx)). They call the same
[moderator calls](../../deploy/chat/README.md#moderation) as the
[console](../../deploy/chat/README.md#moderator-console), so every action is in the audit log.
The service checks the role on each call, so a viewer who found the buttons would get a 403.

- **Delete** takes no confirmation. The message stays on every screen that had it as a
  placeholder: moderators keep its text, struck through and marked "(deleted)"; everyone else
  sees "message deleted". It does not come back after a reload, as history leaves deleted
  messages out. A placeholder is a row that changes height, so a paused log does not move. Quotes
  of it empty, as before. A rejected or held message is removed, not marked.
- **Time out** has presets of 1 minute, 10 minutes, 1 hour and 1 day, which act at once, and a
  custom length of whole minutes, hours or days, up to the service's 14 days
  ([moderation.ts](../src/moderation.ts)).
- **Ban** asks "Ban X from this channel?" first. **Unban**, or **Lift time-out** when only a
  time-out is on, lifts both.
- The card reads the user's standing from `chat:user`'s actions for this channel, so it shows
  what the audit log holds. There is nothing to do to yourself, as the service refuses it.

## Warnings

A viewer with a warning sees it above the message box with Acknowledge warning, and cannot send
until they press it. The page does not poll for one: the history reply carries it on joining, and
the service pushes a note to the account's own channel when it is made or acknowledged, on which
`ChatRoom` reads it again, in every tab
([private warnings](../../deploy/chat/README.md#private-warnings)).

## Replies

A signed-in viewer's rows have a reply button; the send box then says who is being
answered, until the message is sent, × or Escape. A refused reply stays in the box.
A reply quotes the other message on one line, and a click on the quote scrolls to it
if the log still has it ([ChatReply.tsx](../src/components/ChatReply.tsx)).

## What a row shows

The page reads each message's `text` itself and renders it as text, never as HTML
([tokens.ts](tokens.ts)): `http` and `https` addresses become links, and `@name` is a
mention when no letter, digit, `_` or `@` comes before it, so an email address is not
one. `:fire:` and other known shortcodes become the emoji, and unknown ones stay as
typed. A message that mentions the signed-in viewer by name, in any letter case, replies to
them, or holds one of their [highlight words](#settings) is highlighted
([attention.ts](attention.ts)), live and beside a recording. A guest has no mentions, only
words, and the viewer's own messages get none.

## Mentions and replies

A message that mentions the signed-in viewer by `@name`, or replies to them, can be missed in a
busy log or another tab ([mentions.ts](mentions.ts), [ChatMentions.tsx](../src/components/ChatMentions.tsx)).
Highlight words are not counted; only a mention or reply is. A guest has no name, so none, and
the viewer's own, deleted and held messages never count.

- **Hidden page.** While `document.visibilityState` is `hidden`, each new mention or reply adds
  to a count at the front of the tab title, as in "(2) Zaal chat". The count clears, and the
  title with it, when the page is visible again. If the viewer turned on the sound, a short
  sound plays as well, at most once every two seconds ([chime.ts](chime.ts)). A shown page gets
  neither, since the highlight is already in front of the viewer.
- **What is new.** Only messages that reach the page after the room has joined count. The
  history shown on opening is not news, so a tab opened in the background starts at zero; after
  a reconnect, the messages history brings back do count.
- **Mentions view.** Above the log, a Mentions button with a count (shown once there is one)
  opens a list of the mentions and replies in the loaded log, newest first. It is folded by
  default and outside the log. Choosing one scrolls the log to the message and flashes it, as a
  click on a reply's quote does, if the log still has it. Messages from hidden users are left
  out of the count, the sound and the list.
- **Replay.** The count, the sound and the list belong to the live panel (`ChatPanel`). A replay,
  beside a recording, shows old messages, so it counts nothing and plays nothing.
- **Sound.** Off by default. The setting is in the [settings menu](#settings), saved with the
  others, so it holds on the watch page and in the pop-out. The sound is two notes made with Web
  Audio, not a file. Turning the setting on plays it once: a browser starts audio only after the
  viewer has acted on the page, and this tells them what to expect. A browser that still refuses
  makes no sound and no error.

## Link previews

Resting the pointer on a link, reaching it with the keyboard, or holding a finger on it,
opens a card with the page's title, description and image
([ChatPreview.tsx](../src/components/ChatPreview.tsx), [preview.ts](preview.ts)). Escape,
moving away or a press elsewhere closes it. Nothing is loaded before that, each link is
asked for once, and [controld fetches it](../../control/README.md#link-previews), so this
browser contacts no site the viewer has not opened. A guest gets no previews, and a viewer can
turn them off in the [settings](#settings).

## Settings

The settings button in the chat's header (on the watch page, beside a recording, and on `chat.html`)
opens a menu ([ChatSettings.tsx](../src/components/ChatSettings.tsx)). It lists groups, and each
row shows the group's current value, such as "Appearance, Medium, 12-hour". A row opens its group
in place of the list, with a back arrow. The focus moves to the arrow, and Back returns it to the
row you came from. Escape closes the whole menu from anywhere in it.

| Group              | Holds                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| Appearance         | A preview line and the display settings below, with compact rows, alternating row backgrounds and name colours |
| Pause chat         | Whether the log holds still on hover or only on scroll                                                         |
| Mentions           | The sound for [mentions](#mentions-and-replies) in a hidden tab, and highlight words                           |
| Hidden users       | Who the viewer hid, each with a way to show them again                                                         |
| Keyboard shortcuts | The [shortcuts](#keyboard-shortcuts)                                                                           |
| Channel modes      | For moderators; see below                                                                                      |

A Chat rules row, when the channel has [rules](#chat-rules), sits above the groups. The menu's
settings are saved in `localStorage` under `zaal-chat-settings`, so they follow the viewer to
every channel and every tab, and the log applies them as classes ([settings.ts](settings.ts),
[log-classes.ts](log-classes.ts)). Every one applies on the watch page, in the pop-out and in the
chat replay beside a recording. Settings saved by an older version still load, and a missing
one takes its default.

The preview line at the top of Appearance is a sample row with a time, a badge, a name, an emote
and some text. It changes as each setting does. Its emote is a small animated image of our own,
so that the emote setting shows whether or not the channel has emotes.

- **Text size.** Small, Medium, Large or Extra large (13, 15, 18 and 22 px). `+` and `-` step
  through all four.
- **Timestamps.** On or off. The time format is the browser's own hour cycle until the viewer
  picks 12-hour or 24-hour ([clock.ts](clock.ts)). Beside a recording the times are
  [times into the video](#beside-a-recording), which the hour cycle does not change.
- **Badges.** Role badges before names, shown by default.
- **Emote animations.** Animated emotes move, or stand on their first frame. Until the viewer
  chooses, they follow the browser: on, unless it asks for reduced motion. The service keeps only
  the image that was uploaded, so the first frame is drawn from it in the browser
  ([ChatEmote.tsx](../src/components/ChatEmote.tsx)). The setting covers the picker as well.
- **Link previews.** On by default. Off, resting on a link opens no card and the page does not
  ask `/api/preview` about it.

The defaults are the log as it was, with name colours on and pausing on hover. A highlight word
is a whole word or phrase, in any letter case, 30 at most. Alternating backgrounds follow the
order lines came in, not their place on screen, so that the stripes do not move as rows leave
the DOM.

Moderators and admins (`room.moderator`) also get a Channel modes group at the top of the list
([modes.ts](modes.ts)), whose row shows the modes that are on: Slow mode (Off, 5 s, 10 s, 30 s, 1 min, 2 min or 5 min, or the length the
[console](../../deploy/chat/README.md#moderator-console) set), Followers-only (Off, Any follower,
10 minutes, 30 minutes, 1 hour, 1 day, 1 week, 1 month or 3 months, or the length a command set),
Chat delay (Off, 2 s, 4 s or 6 s), Hold links for review and Emote-only chat. Each shows the channel's value and changes it for
everyone at once, through the same [`chat:slow`, `chat:followers`, `chat:delay`, `chat:links` and
`chat:emoteonly`](../../deploy/chat/README.md#moderation) calls as the console, so the change is in
the audit log. A refusal shows in the chat's status line. Clear chat, below them, asks first, then
empties every viewer's log and the [overlay](overlay.ts) through
[`chat:clear`](../../deploy/chat/README.md#moderation); in its place moderators see "Chat was
cleared by" the moderator's name, and viewers "Chat was cleared by a moderator". A viewer who was
away when it happened sees the same line when they come back, if they still showed messages from
before it. Show channel modes, below the
groups, takes the group away for a moderator who wants the viewers' menu; it is saved with the
other settings. A streamer sees the group in their own channel, where the chat service treats
them as a moderator, and not in anyone else's unless they hold a grant there
([channel moderators](../../deploy/chat/README.md#channel-moderators)).

With a [chat delay](../../deploy/chat/README.md#chat-delay) on, the chat panel and the
[console](../../deploy/chat/README.md#moderator-console) also read the channel's `mods:`
channel for a moderator, so they show each message as it is sent and can delete it before
viewers get it. The line above the send box names the delay. The [overlay](overlay.ts) reads
as a guest, so it shows messages when viewers do.

## Chat rules

A streamer writes the channel's chat rules, up to 500 characters, in
[Channel info](../../control/README.md#channel-info) in the Channel section of their producer desk. The first time a
viewer focuses the send box in a channel with rules, the panel shows them in a modal card with a
Got it button ([ChatRules.tsx](../src/components/ChatRules.tsx)). Got it keeps the agreement in
`localStorage`, under `zaal-chat-rules:<channel>`, as the version of the rules
([rules.ts](rules.ts)): it holds in every tab of that browser for that channel, and when the
streamer edits the rules the version changes and the viewer is asked again. Escape closes the card
without agreeing; it does not come back until the page is loaded again. Guests have a disabled
box, so they see no card. A browser that refuses storage asks on every page.

The Chat rules row of the [settings menu](#settings) shows the card again; it is there only when
the channel has rules. The page reads the rules once, from `GET /api/channels/{channel}/info`
([chat-rules.ts](../src/chat-rules.ts)), so a viewer who is already in the channel sees an edit
after a reload. The overlay and a recording's chat do not read them. A channel without rules, a
chat that is not a user's channel and a failed read behave as before. The empty box says "Send a
message".

## Keyboard shortcuts

Single keys that work anywhere on the page, so a viewer need not reach for the mouse
([shortcuts.ts](shortcuts.ts), [useChatShortcuts.ts](../src/components/useChatShortcuts.ts)). The
settings menu lists them under Keyboard shortcuts.

| Key        | Does                                                           |
| ---------- | -------------------------------------------------------------- |
| `c`        | Moves the focus to the send box (nothing for a guest or a ban) |
| `n`        | Goes to the newest message, as the "Back to the end" button    |
| `+` or `=` | Larger text, up to Extra large                                 |
| `-` or `_` | Smaller text, down to Small                                    |
| `e`        | Opens or closes the emoji and emotes picker                    |
| `s`        | Opens or closes the settings menu                              |

They are keys the player leaves alone (it takes `k`, space, `m`, `f`, `i`, `t`, `j`, `l`, `?` and
the arrows). A shortcut does nothing while the focus is in a text box, a select, a
contenteditable element or a dialog (the picker, the settings menu and a user's card have their
own keys, so `e` types in the picker's search); with Ctrl, Meta or Alt held, which are the
browser's; or when the key is held down. A letter needs Shift up, so `C` is not `c`. The text
size is the one in the [settings](#settings), so the menu's select follows it. Each component
registers for its own actions, so the settings menu answers `s`, `+` and `-` where there is no
send box, as beside a recording.

## Channel emotes

A whole word that is the code of one of the channel's
[emotes](../../control/README.md#emotes), in the same letter case, shows as its image at
text height, with the code as alternative text and tooltip: `Kappa!` does, `Kappa123`
does not. The page reads the list of the channel it opens ([emotes.ts](emotes.ts)), and
again every minute, so an emote added or removed mid-stream shows within a minute without a
reload; an unchanged list costs a 304. An image that does not load shows as its code,
and a viewer who turned [emote animations](#settings) off, or who asks for reduced motion and
has not chosen, sees the first frame of an animated one
([ChatEmote.tsx](../src/components/ChatEmote.tsx)).

## Emoji

[emoji-data.ts](emoji-data.ts) is the catalogue: every emoji with its Unicode name,
group, shortcodes and CLDR keywords, without skin-tone variants. Unicode defines no
shortcodes, so they are GitHub's ([gemoji](https://github.com/github/gemoji)) and then
each name as `like_this`. Regenerate it, after changing the versions in the script, with:

```sh
node scripts/generate-emoji.mjs
```

It is about 50 KB gzipped, so [emoji.ts](emoji.ts) fetches it only when a message holds
something that looks like a shortcode.

## The picker

The button beside the send box opens a panel over the log: the channel's emotes, the
viewer's recent picks and the emoji groups, with a search ([ChatPicker.tsx](../src/components/ChatPicker.tsx)).
The search ranks a whole code first, then the start of a code, then the start of a word of
an emoji's name or one of its keywords, then the middle of a code, and every word of the query
has to match ([search.ts](search.ts)). A pick goes into the box at the cursor
([insert.ts](insert.ts)); an emote's code is kept a word of its own, with a space either side.
A pick that would take the message past 500 characters is refused and the panel says so.
A click, or Enter, closes the panel and returns the focus to the box; Shift keeps it open for
more. Escape closes it too. The arrow keys move between picks, and Down from the search goes to
the first. The 24 latest picks are kept in `localStorage` (`zaal-chat-recent`,
[recent.ts](recent.ts)), for every channel; a pick whose emote the channel does not have is
not shown. The catalogue is fetched when the panel is first opened.

## Completion

The send box suggests as the viewer types, above the box ([complete.ts](complete.ts),
[ChatSuggest.tsx](../src/components/ChatSuggest.tsx)):

| Typed                                     | Suggests                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| `@` and any letters, none included        | Those who spoke in the log, the latest speaker first, never the viewer                     |
| `:` and 2 or more characters              | Emoji, ranked as in the picker; the emoji replaces the word, the shortcode shows beside it |
| A bare word of 2 to 25 letters or digits  | Channel emotes whose code starts with it, in any letter case                               |
| `/` and letters at the start of the box   | The [slash commands](#slash-commands) the viewer may use, each with what it takes          |
| A name after `/timeout`, `/ban`, `/unban` | Those who spoke in the log, as after `@`, without the `@`                                  |

Only at the end of a word, and a bare word only after a space or at the start, so a link, an
email address or `10:30` suggests nothing. Typing starts it; a recalled or sent message, a
cursor that leaves the word, a lost focus or Escape ends it. Tab puts the chosen suggestion, or
the first, in the box and keeps the list open; each further Tab swaps in the next one and
Shift+Tab the previous, around the list, and so do Down and Up from then on. Enter then sends
what the box holds. With nothing offered, Tab and Shift+Tab move the focus as usual. Before Tab,
Down and Up choose, and Enter accepts the chosen one. A completion never sends. It puts a space after it, unless one follows,
and is not made if the text would pass 500 characters.

After `@` and `:` the first suggestion is chosen at once, since the viewer typed the sign to
ask, and Enter accepts it. **A bare word's suggestions are only offered**: none is chosen until
the viewer presses Down or Tab, so Enter sends an ordinary word such as `hello` or `Pog` as typed
and never swaps it for `PogChamp`. Commands and the names after them are only offered too, so
Enter carries out `/help` or `/ban bob` as typed. The box is an
[ARIA combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/): the focus stays in it, the
list is a `listbox` of `option`s followed by `aria-activedescendant`, and a polite live region
says how many there are. The emoji catalogue is fetched when the first `:` completion asks for it.

## Slash commands

A message that starts with `/` and a word is a command, carried out instead of sent
([commands.ts](commands.ts)). Anything else is a message, so `/r/zaal` and `/ hi` are sent as
typed.

| Command                        | Who        | Does                                                                         |
| ------------------------------ | ---------- | ---------------------------------------------------------------------------- |
| `/help`                        | Everyone   | Lists the commands the viewer may use, under the box                         |
| `/timeout <name> [seconds]`    | Moderators | Times the user out, for 10 minutes without seconds (`chat:timeout`)          |
| `/ban <name>`, `/unban <name>` | Moderators | Bans the user from the channel, or lifts a ban or time-out                   |
| `/slow <seconds>` or `off`     | Moderators | Sets slow mode (`chat:slow`), as the [settings menu](#settings) does         |
| `/links on` or `off`           | Moderators | Holds messages with links for review, or stops (`chat:links`)                |
| `/followers [age]` or `off`    | Moderators | Lets only followers chat, or those who followed `age` ago (`chat:followers`) |
| `/emoteonly`, `/emoteonlyoff`  | Moderators | Lets messages hold only emotes and emoji, or words again (`chat:emoteonly`)  |
| `/clear`                       | Moderators | Clears chat for everyone (`chat:clear`), as the settings menu does           |

An age is `10m`, `1h`, `2d`, `1w`, `3mo` or seconds, up to 3 months. They are the moderator calls
the chat column and the console make, so each is in the audit log.
A name may have an `@`, and is matched in any letter case among those in the log, or else among
the channel's recent messages (`chat:card`); a user not found there cannot be acted on by name.
Under the box a note says what was done, or why not: an unknown command, a moderator's command
from a viewer, a command used wrongly, or the service's refusal. Then the command stays in the
box to correct, and nothing is sent. The note goes with the next send or Escape. Up recalls a
command like a message.

## Followers-only chat

While [followers-only chat](../../deploy/chat/README.md#followers-only-chat) is on, a line above
the box says so. A signed-in viewer who does not follow sees "Followers-only chat: follow this
channel to chat." and a Follow button under it; following there, or with the page's other Follow
button, lets them send, and one who followed too recently sees how long is left, counting down.
The streamer, moderators, admins and VIPs are not stopped. A viewer already in the channel when a
moderator turns it on finds out on their next send, as the service does not tell each viewer
whether they follow.

## Live and replay

A viewer on live sees each message as soon as it reaches the page, with the video playing,
paused or stalled. This includes the sender's own messages. A viewer further behind than the
picture's delay sees a message before the picture shows what it answers. That is the cost of
a live chat: the box stays open, so people can talk to each other, and it does not make
anyone wait for the stream. It is [room.ts](room.ts); nothing there reads the video.

A viewer who is not on live gets a replay instead ([Beside a recording](#beside-a-recording)).
That is a viewer who rewound into the live recording, or who opened a past broadcast. The
replay has no box to send from, so nobody chats into a stream that is far ahead of them. A
line under the log says why: "Chat replay. Go back to live to chat." while the broadcast is
still live, and "Chat replay." on a past one. Return to live, and the box and the live log
come back.

Pausing a live stream does not leave live. The picture stops, the live recording is not
opened, and chat stays live with its box. Only a seek into the recording starts the replay.

A message the chat service holds for a moderator's review is another matter: only its
sender has it, and the panel shows it at once, marked "waiting for review". If a
moderator approves it, it arrives in a batch with its original server time and takes its
place by that time. If a moderator rejects it, the panel removes it
([deploy/chat](../../deploy/chat/README.md#held-for-review)).

| Situation                                                                   | What the panel does                                        |
| --------------------------------------------------------------------------- | ---------------------------------------------------------- |
| On live, video playing                                                      | Shows each message as it arrives                           |
| On live, paused or stalled                                                  | The same                                                   |
| No video: the chat page, no picture yet, or a broadcast that does not exist | The same                                                   |
| Rewound into the live recording                                             | Replays chat against the picture, with no box to send from |
| A past broadcast                                                            | The same                                                   |

[chatsync.spec.ts](../e2e/chatsync.spec.ts) checks each row against the stack, and
[wallclock.spec.ts](../e2e/wallclock.spec.ts) that a message shows within a second of the
server receiving it when the picture is 0.1 s or 3 s behind.

## The log

The panel mounts only the rows in view and 300 px either side of them
([virtual.ts](virtual.ts), [ChatLog.tsx](../src/components/ChatLog.tsx)), so a long
channel stays a few dozen rows of DOM. A row counts as one line high until it has
been mounted and measured, and is measured again when it changes size. The room
keeps the newest 5,000 lines. To show each message once and keep deleted ones away, it also
remembers the ids of the newest 1,000 messages it showed and 2,000 it saw deleted
([ids.ts](ids.ts)), so an overlay left open for days does not grow; history after a reconnect
sends only the latest 50 messages and 500 deletions again.

The log follows the newest message. Scrolling up pauses it: the rows on screen stay
where they are while messages arrive, are deleted or change height around them, and
a button counts the new ones and goes back to the end, as scrolling there does.
With the Pause chat setting On hover, the default, the log also holds still while a mouse
pointer is over it, its button, a link's preview or a user's card, and the button reads "Chat paused" with
the count. Moving the pointer off the log lets it go, and so does the button, until the pointer
leaves and comes back. Scrolling up meanwhile pauses it as scrolling does, so leaving keeps it
paused. A touch never pauses it, and On scroll leaves only scrolling. Messages keep arriving in
batches while it is paused, so it catches up at once.
Screen readers have new messages announced while the log follows, not while it is
paused. A click on a reply's quote pauses the log at the quoted message, if it is out of
view and still loaded.

[chatlog.spec.ts](../e2e/chatlog.spec.ts) feeds a page 5,000 lines of history and
then 50 messages a second for 30 s, from a stand-in for the gateway.

After a reconnect, history gives the channel's latest 50 messages, and those the viewer
already has are not shown again. When history is full and starts after the newest
message the viewer saw, messages were missed, and a line saying "Some messages were
missed" marks the place, before the first message from history ([gaps.ts](gaps.ts)).
Messages deleted or cleared meanwhile count towards full, so a channel where many were
deleted can show the line when nothing was missed. The overlay leaves the line out.

A client that loses its connection waits a random 2 to 4 seconds before it tries again,
because a gateway that stops drops thousands of viewers at once
([deploy/chat](../../deploy/chat/README.md#when-a-gateway-stops)). On a
[gateway on another server](../../deploy/chat/README.md#gateways-on-other-servers) it waits 1.5
to 3 seconds and tries the next one. If history then fails, it
asks again after 2 to 4 seconds, and less often after each failure, up to 20 seconds apart.

## Overlay for OBS

`overlay.html?broadcast=<name>.hang` ([src/overlay.ts](../src/overlay.ts)) shows a stream's
chat for an OBS browser source: a transparent page, no send box or controls, the newest
message at the bottom. It reads as a guest and never asks for a token, so a streamer who is
signed in to the same browser is not signed in to it. Names and badges look as in the panel,
with emoji and the channel's emotes, in the dark theme's colours: the overlay sits on video,
whatever theme the viewer has. Text and badges have a black outline so they read over any
picture; links and mentions are plain text.

| Parameter   | Meaning                                                              | Default | Limits      |
| ----------- | -------------------------------------------------------------------- | ------- | ----------- |
| `broadcast` | The stream, as on the watch page                                     | none    |             |
| `size`      | Text size in pixels                                                  | 24      | 12 to 120   |
| `fade`      | Seconds after a message shows until it fades out; 0 or none is never | none    | 1 to 3600 s |

A value that is not a number is the default, and one out of range is moved to the nearest
limit ([overlay.ts](overlay.ts)). With no `broadcast`, or one that is no stream name, the page
says so, as the streamer sees it only in OBS. The chat service accepts any well-formed name, so
a typo that is still one shows an empty chat.

- Messages show as they arrive, as in the panel.
- A deleted message goes at once. A message held for review is its sender's alone, so the
  overlay never has one. A reply shows as a plain message, without its quote.
- The overlay keeps the messages that fit: when a new one needs room, the oldest leave at the
  top, and do not come back if the source is made taller. With `fade`, a message fades after
  that many seconds from when the overlay first showed it, so the history that shows when the
  page opens fades too.

**Size.** React and react-dom alone are about 67 KB gzipped, over the 60 KB budget before
a line of the overlay, so the overlay is plain DOM on the same modules as the panel
([room.ts](room.ts), [tokens.ts](tokens.ts), [identity.ts](identity.ts)). Text is only ever
set as text, never as HTML. `make check-web` runs [`npm run budget`](../scripts/check-budget.mjs),
which builds the pages and fails if the overlay's JavaScript at start is over 60 KB gzipped: the
scripts the HTML names and what they import, each gzipped on its own (30 KB on 2026-12-11;
the chat page's is 101 KB). The emoji catalogue (about 50 KB) is fetched only when a message
holds a `:shortcode:`, so it is not counted.

[overlay.spec.ts](../e2e/overlay.spec.ts) checks the page against the stack.

## Beside a recording

The VOD page (`vod.html`, [src/vod.ts](../src/vod.ts)) plays a finished broadcast
and replays its chat ([replay.ts](replay.ts)). It connects as a guest, reads every
message the channel received from the recording's first captured frame to its
end through [`chat:replay`](../../deploy/chat/README.md#replay), and shows each
once the frame on screen was captured at or after the message's `received_at_ms`.
The frame's capture time comes from the playlist's `EXT-X-PROGRAM-DATE-TIME`,
which the recorder took from the stream's catalog clock (hls.js `playingDate`;
Safari's own player, `getStartDate()` plus the position). Seeking back removes
the messages after the new frame again. There is no box to send from: a replay is not
live, and a message sent into it would land in the channel long after what it answers
([Live and replay](#live-and-replay)).

The watch page shows the same replay, in the same column, when a viewer rewinds into the
live recording (`ReplayChat` in [Watch.tsx](../src/components/watch/Watch.tsx)).

Each replayed message shows its time into the video in place of the time of day, written as
the seek bar writes it: `0:57`, or `1:02:07` from an hour. It is the position at which the
replay shows the message: `videoTimeMs` in [replay.ts](replay.ts) is the message's
`received_at_ms` minus the recording's start, held between 0 and the recording's length, so a
message from before the first frame reads `0:00`. The time is a button, named "Seek to 0:57",
that moves the video to the message and leaves it playing or paused as it was; the log then
follows the picture as for any seek. The seek goes through one function that `ReplayChat`
gives every row, not a new one per row, so a busy log does not render again. The viewer's
hour cycle does not apply to video time, and "Show timestamps" hides it with the other times.
Live chat keeps the time of day.

The two times come from different hosts: the recorder takes the frame's time from the
stream's clock, and the chat service stamps messages with its own. Keep both on NTP; any
difference between them shows up one to one as a message appearing early or late in the
replay.

A recording with no clock (`started_at` null) gets no chat replay. Messages sent
while no recorder ran are in no recording.

Measured by [vod.spec.ts](../e2e/vod.spec.ts) on the production server, 2026-12-05, in Chromium,
four runs of a 19–21 s recording: after each of three seeks the frame on screen
was 23 to 112 ms earlier than the time the playlist gives for it, and every
message showed beside the right frames, outside a 0.5 s margin.

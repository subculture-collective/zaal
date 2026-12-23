import { type Browser, expect, type Locator, type Page, test } from "@playwright/test";
import { Centrifuge } from "centrifuge";
import { commandsFor } from "../chat/commands.ts";
import { signUp, unique } from "./accounts.ts";
import { addRole } from "./sections.ts";
import { closeGroup, openGroup, openSettings } from "./settings-menu.ts";
import { chat, control } from "./stack.ts";

/** Opens a page signed in to a new account with this role. */
async function account(browser: Browser, name: string, role?: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await signUp(page, name, role);
  return page;
}

/** Joins a stream's chat on the chat page. */
async function join(page: Page, broadcast: string, name: string): Promise<void> {
  await page.goto(`${control.webUrl}/chat.html?broadcast=${broadcast}`);
  await expect(page.getByRole("status")).toHaveText(`joined chat:${broadcast} as ${name}`);
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel("Message", { exact: true }).fill(text);
  await page.getByLabel("Message", { exact: true }).press("Enter");
}

/** Changes a mode on one of the console's settings cards and saves it. */
async function saveMode(page: Page, name: string, change: (card: Locator) => Promise<unknown>) {
  const card = page.getByRole("region", { name, exact: true });
  await change(card);
  await card.getByRole("button", { name: "Save changes" }).click();
  await expect(card.locator(".mod-status")).toHaveText(/^Saved: /);
}

/** Makes a chat call as the account signed in on the page, and returns the error code if refused. */
async function callAs(page: Page, method: string, data: object): Promise<number | undefined> {
  const { token } = await page.evaluate(async () => (await fetch("/api/chat/token")).json());
  const client = new Centrifuge(chat.gatewayUrl, { token });
  client.connect();
  try {
    await client.rpc(method, data);
    return undefined;
  } catch (error) {
    return (error as { code: number }).code;
  } finally {
    client.disconnect();
  }
}

test("moderators act from the console, and admins read the audit log", async ({ browser }) => {
  const run = unique();
  const broadcast = `mod-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [aliceName, bobName, modName, bossName] = ["alice", "bob", "mod", "boss"].map(
    (who) => `${who}_${run}`,
  );
  const alice = await account(browser, aliceName);
  const bob = await account(browser, bobName);
  await join(alice, broadcast, aliceName);
  await join(bob, broadcast, bobName);
  await send(alice, "hello");
  await send(bob, "bob here");
  await send(alice, "buy my stuff");
  await expect(bob.getByRole("listitem")).toHaveCount(3);

  // Viewers cannot open the console or call its methods.
  await alice.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(alice.getByRole("status")).toHaveText("moderators only");
  await expect(alice.getByRole("list", { name: "Messages", exact: true })).toBeHidden();
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`${control.webUrl}/moderate`);
  await expect(guest.getByRole("status")).toHaveText(
    "moderators only: sign in on the account page",
  );
  const userId = await alice.evaluate(async () => (await (await fetch("/api/me")).json()).id);
  expect(await callAs(alice, "chat:user", { channel, user_id: userId })).toBe(403);
  expect(await callAs(alice, "chat:audit", { channel })).toBe(403);
  await join(alice, broadcast, aliceName);

  const mod = await account(browser, modName, "moderator");
  expect(await callAs(mod, "chat:audit", { channel })).toBe(403);
  await mod.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(mod.getByRole("status")).toHaveText(`moderating ${channel} as ${modName}`);
  await expect(mod.locator("#audit")).toBeHidden();
  const messages = mod.getByRole("list", { name: "Messages", exact: true }).getByRole("listitem");
  await expect(messages).toHaveText([
    new RegExp(`${aliceName}: hello`),
    new RegExp(`${bobName}: bob here`),
    new RegExp(`${aliceName}: buy my stuff`),
  ]);

  // Alice's history: her messages, and then each action against her.
  await messages.first().getByRole("button", { name: aliceName }).click();
  await expect(mod.getByRole("heading", { name: aliceName })).toBeVisible();
  const theirs = mod.getByRole("list", { name: "Their messages" }).getByRole("listitem");
  const actions = mod.getByRole("list", { name: "Actions against them" }).getByRole("listitem");
  await expect(theirs).toHaveText([
    new RegExp(`${channel}: buy my stuff`),
    new RegExp(`${channel}: hello`),
  ]);
  await expect(actions).toHaveCount(0);

  await messages
    .filter({ hasText: "buy my stuff" })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(messages).toHaveCount(2);
  // The deleted message stays on their screens as a placeholder.
  for (const page of [alice, bob]) await expect(page.getByRole("listitem")).toHaveCount(3);
  await expect(theirs).toHaveText([new RegExp(`${channel}: hello`)]);
  await expect(actions).toHaveText([
    new RegExp(`${modName} deleted a message from ${aliceName} in ${channel}$`),
  ]);

  await mod.getByLabel("Time-out length").selectOption("1 minute");
  await mod.getByRole("button", { name: "Time out" }).click();
  await expect(actions.first()).toHaveText(new RegExp(`${modName} timed out ${aliceName} until`));
  // Her earlier messages leave every screen: placeholders for viewers, gone from the console. Her
  // own history keeps them.
  await expect(bob.getByRole("listitem")).toHaveText([
    new RegExp(`${aliceName}: message deleted$`),
    new RegExp(`${bobName}: bob here$`),
    new RegExp(`${aliceName}: message deleted$`),
  ]);
  await expect(messages).toHaveText([new RegExp(`${bobName}: bob here`)]);
  await expect(theirs).toHaveText([new RegExp(`${channel}: hello`)]);
  // The send box stops the viewer at once and says why.
  await expect(alice.locator("#blocked")).toHaveText(/^You are timed out for another/);
  await expect(alice.getByRole("button", { name: "Send" })).toBeDisabled();

  await mod.getByRole("button", { name: "Ban", exact: true }).click();
  await expect(actions.first()).toHaveText(new RegExp(`${modName} banned ${aliceName} in`));
  await expect(alice.locator("#blocked")).toHaveText("You are banned from this channel.");
  await expect(alice.getByLabel("Message", { exact: true })).toBeDisabled();

  await mod.getByRole("button", { name: "Unban" }).click();
  await expect(actions.first()).toHaveText(new RegExp(`${modName} unbanned ${aliceName} in`));
  await send(alice, "back");
  await expect(bob.getByRole("listitem").last()).toHaveText(new RegExp(`${aliceName}: back$`));
  await expect(actions).toHaveCount(4);

  await saveMode(mod, "Who can chat", (card) => card.getByLabel(/^Slow mode/).fill("30"));
  await send(bob, "one");
  await expect(alice.getByRole("listitem").last()).toHaveText(new RegExp(`${bobName}: one$`));
  await expect(bob.locator("#blocked")).toHaveText(/^Slow mode: you can send again in \d+s\.$/);
  await expect(bob.getByRole("button", { name: "Send" })).toBeDisabled();
  await saveMode(mod, "Who can chat", (card) => card.getByLabel(/^Slow mode/).fill("0"));

  // The admin's console has the audit log, newest first. Other tests' actions may be in it too.
  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  const ours = log.filter({ hasText: ` in ${channel}` });
  await expect(ours).toHaveText([
    new RegExp(`${modName} turned slow mode off in`),
    new RegExp(`${modName} set slow mode to 30 s in`),
    new RegExp(`${modName} unbanned ${aliceName} in`),
    new RegExp(`${modName} banned ${aliceName} in`),
    new RegExp(`${modName} timed out ${aliceName} until`),
    new RegExp(`${modName} deleted a message from ${aliceName} in`),
  ]);

  for (const page of [alice, bob, guest, mod, boss]) await page.context().close();
});

test("held messages wait for a moderator, and only their sender sees them", async ({ browser }) => {
  const run = unique();
  const broadcast = `held-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [aliceName, bobName, modName] = ["alice", "bob", "mod"].map((who) => `${who}_${run}`);
  const alice = await account(browser, aliceName);
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");

  await mod.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(mod.getByRole("status")).toHaveText(`moderating ${channel} as ${modName}`);
  await saveMode(mod, "Message filtering", (card) =>
    card.getByLabel("Hold links for review").check(),
  );

  await join(alice, broadcast, aliceName);
  await join(bob, broadcast, bobName);
  await send(alice, "first");
  await send(alice, "deal at example.com/x");
  await send(bob, "after");
  const theirs = bob.getByRole("listitem");
  const own = alice.getByRole("listitem");
  await expect(theirs).toHaveText([new RegExp(`${aliceName}: first$`), /: after$/]);
  await expect(own).toHaveText([
    /: first$/,
    /: deal at example.com\/x \(waiting for review\)$/,
    /: after$/,
  ]);
  // It is still pending for its sender after a reload.
  await join(alice, broadcast, aliceName);
  await expect(own).toHaveText([/: first$/, /\(waiting for review\)$/, /: after$/]);

  // Approved, it takes its place by the time it was sent.
  const queue = mod.getByRole("list", { name: "Held for review" }).getByRole("listitem");
  await expect(queue).toHaveText([new RegExp(`${aliceName}: deal at example.com/x \\(link\\)`)]);
  await queue.getByRole("button", { name: "Approve" }).click();
  await expect(queue).toHaveCount(0);
  for (const page of [alice, bob]) {
    await expect(page.getByRole("listitem")).toHaveText([
      /: first$/,
      new RegExp(`${aliceName}: deal at example.com/x$`),
      /: after$/,
    ]);
  }

  // Rejected, it leaves its sender's screen and reaches no one else.
  await send(alice, "and bad.example.net too");
  await expect(own.last()).toHaveText(/: and bad.example.net too \(waiting for review\)$/);
  await expect(queue).toHaveText([/: and bad.example.net too \(link\)/]);
  await queue.getByRole("button", { name: "Reject" }).click();
  await expect(queue).toHaveCount(0);
  await expect(own).toHaveCount(3);
  await send(bob, "still here");
  for (const page of [alice, bob]) {
    await expect(page.getByRole("listitem")).toHaveText([
      /: first$/,
      /: deal at example.com\/x$/,
      /: after$/,
      /: still here$/,
    ]);
  }

  // Both decisions are among the actions against alice.
  const messages = mod.getByRole("list", { name: "Messages", exact: true }).getByRole("listitem");
  await messages.first().getByRole("button", { name: aliceName }).click();
  await expect(
    mod.getByRole("list", { name: "Actions against them" }).getByRole("listitem"),
  ).toHaveText([
    new RegExp(`${modName} rejected a message from ${aliceName} in ${channel}$`),
    new RegExp(`${modName} approved a message from ${aliceName} in ${channel}$`),
  ]);

  for (const page of [alice, bob, mod]) await page.context().close();
});

test("moderators approve and reject held messages from the chat column", async ({ browser }) => {
  const run = unique();
  const broadcast = `held-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [aliceName, modName, otherName] = ["alice", "mod", "other"].map((who) => `${who}_${run}`);
  const alice = await account(browser, aliceName);
  const mod = await account(browser, modName, "moderator");
  const other = await account(browser, otherName, "moderator");
  for (const [page, name] of [
    [alice, aliceName],
    [mod, modName],
    [other, otherName],
  ] as const) {
    await join(page, broadcast, name);
  }
  // Viewers have no queue.
  await expect(alice.locator(".chat-held")).toHaveCount(0);
  const count = (page: Page) => page.locator(".chat-held-count");
  await expect(count(mod)).toHaveText("0");

  expect(await callAs(mod, "chat:links", { channel, hold: true })).toBeUndefined();
  await send(alice, "see https://a.example/one");
  await send(alice, "see https://a.example/two");
  await expect(count(mod)).toHaveText("2");
  await expect(count(other)).toHaveText("2");

  await mod.locator(".chat-held summary").click();
  const queue = mod.getByRole("list", { name: "Held for review" });
  await queue
    .getByRole("listitem")
    .filter({ hasText: "/one" })
    .getByRole("button", { name: "Approve" })
    .click();
  // The other moderator hears of it from the channel.
  await expect(count(other)).toHaveText("1");
  await queue
    .getByRole("listitem")
    .filter({ hasText: "/two" })
    .getByRole("button", { name: "Reject" })
    .click();
  await expect(count(mod)).toHaveText("0");
  await expect(count(other)).toHaveText("0");

  // The approved message is in everyone's chat; the rejected one left the sender's.
  for (const page of [alice, mod, other]) {
    await expect(page.locator("#log li")).toHaveText([/: see https:\/\/a\.example\/one$/]);
  }
  for (const page of [alice, mod, other]) await page.context().close();
});

test("moderators set slow mode and link holding from the chat settings menu", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `modes-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [bobName, modName, bossName] = ["bob", "mod", "boss"].map((who) => `${who}_${run}`);
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");
  await join(bob, broadcast, bobName);
  await join(mod, broadcast, modName);

  // Viewers never see the section.
  const theirs = await openSettings(bob);
  await expect(theirs.getByRole("button", { name: /^Appearance/ })).toBeVisible();
  await expect(theirs.getByRole("button", { name: /^Channel modes/ })).toHaveCount(0);
  await expect(theirs.getByLabel("Show channel modes")).toHaveCount(0);

  // Each change reaches everyone at once; the boxes show the channel's value.
  const menu = await openSettings(mod);
  await expect(menu.getByRole("button", { name: "Channel modes All off" })).toBeVisible();
  await openGroup(menu, "Channel modes");
  const slow = menu.getByLabel("Slow mode");
  const links = menu.getByLabel("Hold links for review");
  await expect(slow).toHaveValue("0");
  await expect(links).not.toBeChecked();
  const rules = bob.locator(".chat-rule");
  await slow.selectOption({ label: "10 s" });
  await expect(slow).toHaveValue("10");
  await expect(rules).toHaveText(["Slow mode: one message every 10s."]);
  await links.click();
  await expect(links).toBeChecked();
  await expect(rules).toHaveText([
    "Slow mode: one message every 10s.",
    "Messages with links wait for a moderator.",
  ]);
  await slow.selectOption({ label: "Off" });
  await expect(slow).toHaveValue("0");
  await links.click();
  await expect(links).not.toBeChecked();
  await expect(rules).toHaveCount(0);

  // The toggle at the bottom takes the section away for this moderator, and brings it back.
  await closeGroup(menu, "Channel modes");
  const show = menu.getByLabel("Show channel modes");
  await show.uncheck();
  await expect(menu.getByRole("button", { name: /^Channel modes/ })).toHaveCount(0);
  await show.check();
  await openGroup(menu, "Channel modes");
  await expect(slow).toHaveValue("0");

  // The changes are in the audit log, newest first.
  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${modName} stopped holding messages with links in`),
    new RegExp(`${modName} turned slow mode off in`),
    new RegExp(`${modName} held messages with links in`),
    new RegExp(`${modName} set slow mode to 10 s in`),
  ]);

  for (const page of [bob, mod, boss]) await page.context().close();
});

test("with a chat delay moderators see messages at once, and a deleted one never reaches viewers", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `delay-${run}.hang`;
  const [bobName, carolName, modName] = ["bob", "carol", "mod"].map((who) => `${who}_${run}`);
  const bob = await account(browser, bobName);
  const carol = await account(browser, carolName);
  const mod = await account(browser, modName, "moderator");
  await join(bob, broadcast, bobName);
  await join(carol, broadcast, carolName);
  await join(mod, broadcast, modName);
  // The moderation page reads ahead of the delay too.
  const console_ = await mod.context().newPage();
  await console_.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(console_.getByRole("status")).toHaveText(
    `moderating chat:${broadcast} as ${modName}`,
  );
  const listed = console_
    .getByRole("list", { name: "Messages", exact: true })
    .getByRole("listitem");

  const menu = await openSettings(mod);
  await openGroup(menu, "Channel modes");
  await menu.getByLabel("Chat delay").selectOption({ label: "6 s" });
  await expect(bob.locator(".chat-rule")).toHaveText(["Chat delay: others see messages after 6s."]);
  await closeGroup(menu, "Channel modes");
  await expect(menu.getByRole("button", { name: "Channel modes delay 6 s" })).toBeVisible();
  await mod.keyboard.press("Escape");

  const ours = mod.locator(".chat-log").getByRole("listitem");
  const theirs = carol.locator(".chat-log").getByRole("listitem");
  const sent = Date.now();
  await send(bob, "keep");
  await send(bob, "remove");
  await expect(ours).toHaveText([/: keep$/, /: remove$/], { timeout: 3000 });
  await expect(listed).toHaveText([/: keep/, /: remove/], { timeout: 3000 });
  await expect(theirs).toHaveCount(0);
  await ours
    .last()
    .getByRole("button", { name: `Delete message from ${bobName}` })
    .click();
  await expect(ours.last()).toHaveClass(/deleted/);

  await expect(theirs).toHaveText([/: keep$/], { timeout: 10_000 });
  // The browser and this test read one clock.
  expect(Date.now() - sent).toBeGreaterThanOrEqual(5900);
  // The deleted message was due just after the kept one.
  await carol.waitForTimeout(1000);
  await expect(theirs).toHaveText([/: keep$/]);

  for (const page of [bob, carol, mod]) await page.context().close();
});

test("a moderator clears chat for everyone from the chat settings menu, the overlay too", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `clear-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [bobName, modName, bossName] = ["bob", "mod", "boss"].map((who) => `${who}_${run}`);
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");
  await join(bob, broadcast, bobName);
  await join(mod, broadcast, modName);
  const overlay = await bob.context().newPage();
  await overlay.goto(`${control.webUrl}/overlay.html?broadcast=${broadcast}`);
  const shown = overlay.locator(".overlay-row");
  const theirs = bob.locator(".chat-log").getByRole("listitem");
  const ours = mod.locator(".chat-log").getByRole("listitem");

  await send(bob, "before one");
  await send(mod, "before two");
  await expect(theirs).toHaveText([/: before one$/, /: before two$/]);
  await expect(shown).toHaveText([/: before one$/, /: before two$/]);

  // It asks first; Cancel leaves chat as it is and gives the focus back.
  const menu = await openSettings(mod);
  await openGroup(menu, "Channel modes");
  await menu.getByRole("button", { name: "Clear chat" }).click();
  const confirm = menu.getByRole("group", { name: "Clear chat for everyone?" });
  await expect(confirm.getByRole("button", { name: "Clear" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(menu.getByRole("button", { name: "Clear chat" })).toBeFocused();
  await expect(theirs).toHaveCount(2);

  // Every log and the overlay empty; moderators are told who did it, viewers only that it was done.
  await menu.getByRole("button", { name: "Clear chat" }).click();
  await confirm.getByRole("button", { name: "Clear" }).click();
  await expect(theirs).toHaveText(["Chat was cleared by a moderator"]);
  await expect(ours).toHaveText([`Chat was cleared by ${modName}`]);
  await expect(shown).toHaveCount(0);

  // Chat goes on; anyone who joins or reloads gets nothing from before the clear.
  await send(bob, "after");
  await expect(theirs).toHaveText(["Chat was cleared by a moderator", /: after$/]);
  await expect(shown).toHaveText([/: after$/]);
  await join(bob, broadcast, bobName);
  await expect(theirs).toHaveText([/: after$/]);
  await overlay.reload();
  await expect(shown).toHaveText([/: after$/]);

  // /clear does the same.
  await send(mod, "/clear");
  await expect(mod.locator(".chat-command-note")).toHaveText("Chat is cleared for everyone.");
  await expect(theirs).toHaveText(["Chat was cleared by a moderator"]);
  await expect(shown).toHaveCount(0);

  // Each clear is in the audit log.
  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${modName} cleared chat in`),
    new RegExp(`${modName} cleared chat in`),
  ]);

  for (const page of [bob, mod, boss]) await page.context().close();
});

test("moderators act with slash commands, and viewers get /help", async ({ browser }) => {
  const run = unique();
  const broadcast = `slash-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [bobName, modName, bossName] = ["bob", "mod", "boss"].map((who) => `${who}_${run}`);
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");
  await join(bob, broadcast, bobName);
  await join(mod, broadcast, modName);
  await send(bob, "hello");
  await expect(mod.locator("#log li")).toHaveText([/: hello$/]);
  const note = (page: Page) => page.locator(".chat-command-note");
  const box = (page: Page) => page.getByLabel("Message", { exact: true });

  // A viewer's moderator command, or an unknown one, sends nothing and stays in the box.
  await send(bob, "/slow 30");
  await expect(note(bob)).toHaveText("Only moderators can use /slow.");
  await expect(box(bob)).toHaveValue("/slow 30");
  await send(bob, "/shrug");
  await expect(note(bob)).toHaveText("/shrug is not a command. Type /help for the list.");
  await send(bob, "/help");
  await expect(note(bob).getByRole("listitem")).toHaveText([/^\/help List the commands/]);
  await expect(bob.locator("#log li")).toHaveText([/: hello$/]);
  await send(mod, "/help");
  await expect(note(mod).getByRole("listitem")).toHaveCount(commandsFor(true).length);
  await expect(note(mod).getByRole("link", { name: "Open poll desk" })).toBeVisible();

  // Tab completes the command and then the name.
  await box(mod).pressSequentially("/ti");
  await box(mod).press("Tab");
  await expect(box(mod)).toHaveValue("/timeout ");
  await box(mod).pressSequentially("bo");
  await box(mod).press("Tab");
  await expect(box(mod)).toHaveValue(`/timeout ${bobName} `);
  await box(mod).press("Enter");
  await expect(note(mod)).toHaveText(`Timed out ${bobName} for 10m.`);
  await expect(bob.locator("#blocked")).toHaveText(/^You are timed out for another/);
  await send(mod, `/unban ${bobName}`);
  await expect(note(mod)).toHaveText(`Unbanned ${bobName}.`);
  await expect(bob.locator("#blocked")).toHaveCount(0);

  const rules = bob.locator(".chat-rule");
  await send(mod, "/slow 30");
  await expect(rules).toHaveText(["Slow mode: one message every 30s."]);
  await send(mod, "/slow off");
  await send(mod, "/links on");
  await expect(rules).toHaveText(["Messages with links wait for a moderator."]);
  await send(mod, "/links off");
  await expect(rules).toHaveCount(0);

  // A name nobody here has used is not acted on.
  await send(mod, `/ban nobody_${run}`);
  await expect(note(mod)).toHaveText(
    `Not done: no one called nobody_${run} has chatted here lately`,
  );
  await expect(box(mod)).toHaveValue(`/ban nobody_${run}`);

  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${modName} stopped holding messages with links in`),
    new RegExp(`${modName} held messages with links in`),
    new RegExp(`${modName} turned slow mode off in`),
    new RegExp(`${modName} set slow mode to 30 s in`),
    new RegExp(`${modName} unbanned ${bobName} in`),
    new RegExp(`${modName} timed out ${bobName} until`),
  ]);

  for (const page of [bob, mod, boss]) await page.context().close();
});

test("followers-only chat lets followers in, and Follow in the chat lets a viewer chat", async ({
  browser,
}) => {
  const run = unique();
  const [aliceName, bobName, modName, bossName] = ["alice", "bob", "mod", "boss"].map(
    (who) => `${who}_${run}`,
  );
  // The channel is the streamer's: followers follow alice, and she is never stopped.
  const alice = await account(browser, aliceName, "streamer");
  const broadcast = `${aliceName}.hang`;
  const channel = `chat:${broadcast}`;
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");
  for (const [page, name] of [
    [alice, aliceName],
    [bob, bobName],
    [mod, modName],
  ] as const) {
    await join(page, broadcast, name);
  }
  const rules = bob.locator(".chat-rule");
  const blocked = bob.locator("#blocked");

  const modes = await openSettings(mod);
  await openGroup(modes, "Channel modes");
  const followers = modes.getByLabel("Followers-only");
  await expect(followers).toHaveValue("-1");
  await followers.selectOption({ label: "Any follower" });
  await expect(followers).toHaveValue("0");
  await expect(rules).toHaveText(["Only followers can chat."]);

  // Bob was here before it came on, so his next send tells him; following in the chat lets him in.
  await send(bob, "let me in");
  await expect(blocked).toHaveText("Followers-only chat: follow this channel to chat.");
  await expect(bob.locator("#error")).toHaveCount(0);
  const follow = bob.locator(".chat-follow").getByRole("button", { name: /^Follow / });
  const followed = bob.waitForResponse(
    (response) => response.url().endsWith("/follow") && response.request().method() === "PUT",
  );
  await follow.click();
  expect((await followed).ok()).toBe(true);
  await expect(blocked).toHaveCount(0);
  await send(bob, "let me in");
  await expect(mod.locator("#log li")).toHaveText([/: let me in$/]);

  // Asking for 10 minutes stops him again, counting down, and still after a reload.
  await send(mod, "/followers 10m");
  await expect(mod.locator(".chat-command-note")).toHaveText(
    "Followers-only chat is on: only those who have followed for 10 minutes can chat.",
  );
  await expect(followers).toHaveValue("600");
  await expect(rules).toHaveText(["Only those who have followed for 10 minutes can chat."]);
  const wait = /^Followers-only chat: you can chat in (10m|9m \d+s)\.$/;
  await expect(blocked).toHaveText(wait);
  await join(bob, broadcast, bobName);
  await expect(blocked).toHaveText(wait);
  await expect(mod.locator(".chat-rule")).toHaveText([
    "Followers-only chat is on (10 minutes); moderators skip it.",
  ]);

  // The streamer and moderators chat anyway.
  await send(alice, "my channel");
  await send(mod, "moderating");
  await expect(bob.locator("#log li")).toHaveText([
    /: let me in$/,
    /: my channel$/,
    /: moderating$/,
  ]);

  await send(mod, "/followers off");
  await expect(rules).toHaveCount(0);
  await expect(blocked).toHaveCount(0);

  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${modName} turned followers-only chat off in`),
    new RegExp(`${modName} set followers-only chat to 10 minutes in`),
    new RegExp(`${modName} set followers-only chat to any follower in`),
  ]);

  for (const page of [alice, bob, mod, boss]) await page.context().close();
});

test("emote-only chat lets only emotes and emoji through, set from the menu or a command", async ({
  browser,
}) => {
  const run = unique();
  const broadcast = `emotes-${run}.hang`;
  const channel = `chat:${broadcast}`;
  const [bobName, modName, bossName] = ["bob", "mod", "boss"].map((who) => `${who}_${run}`);
  const bob = await account(browser, bobName);
  const mod = await account(browser, modName, "moderator");
  await join(bob, broadcast, bobName);
  await join(mod, broadcast, modName);
  const rules = bob.locator(".chat-rule");

  const menu = await openSettings(mod);
  await openGroup(menu, "Channel modes");
  // The box shows the channel's value, so it turns on when the change comes back.
  const emoteOnly = menu.getByLabel("Emote-only chat");
  await emoteOnly.click();
  await expect(emoteOnly).toBeChecked();
  await expect(rules).toHaveText(["Emote-only chat: send only emotes and emoji."]);
  await expect(mod.locator(".chat-rule")).toHaveText([
    "Emote-only chat is on; moderators skip it.",
  ]);
  await mod.keyboard.press("Escape");

  // Words are refused and stay in the box; emoji and shortcodes go through.
  await send(bob, "hello");
  await expect(bob.locator("#error")).toHaveText("Emote-only chat: send only emotes and emoji.");
  await expect(bob.getByLabel("Message", { exact: true })).toHaveValue("hello");
  await send(bob, "🔥 :fire:");
  await send(mod, "moderators type words");
  await expect(mod.locator("#log li")).toHaveText([/: 🔥/, /: moderators type words$/]);

  await send(mod, "/emoteonlyoff");
  await expect(mod.locator(".chat-command-note")).toHaveText("Emote-only chat is off.");
  await expect(rules).toHaveCount(0);
  await send(bob, "words again");
  await expect(mod.locator("#log li").last()).toHaveText(/: words again$/);

  const boss = await account(browser, bossName, "admin");
  await boss.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  const log = boss.getByRole("list", { name: "Audit log" }).getByRole("listitem");
  await expect(log.filter({ hasText: ` in ${channel}` })).toHaveText([
    new RegExp(`${modName} turned emote-only chat off in`),
    new RegExp(`${modName} turned emote-only chat on in`),
  ]);

  for (const page of [bob, mod, boss]) await page.context().close();
});

test("channel owners screen messages before viewers see them", async ({ browser }) => {
  const run = unique();
  const name = `owner_${run}`;
  const broadcast = `${name.toLowerCase()}.hang`;
  const channel = `chat:${broadcast}`;
  const owner = await account(browser, name, "streamer");
  const viewer = await account(browser, `reader_${run}`);
  const mod = await account(browser, `mod_${run}`, "moderator");
  await owner.goto(`${control.webUrl}/desk#mod-settings`);
  const filtering = owner.getByRole("region", { name: "Message filtering" });
  await filtering.getByText("Advanced settings").click();
  await saveMode(owner, "Message filtering", async (card) => {
    await card.getByLabel(/Words or phrases/).fill("spam here");
    await card.getByLabel(/Permitted terms/).fill("no spam here");
    await card.getByLabel("Blocked terms").selectOption("hold");
    await card.getByRole("combobox", { name: "Links" }).selectOption("delete");
    await card.getByLabel("Capitals").selectOption("timeout");
  });
  await owner.reload();
  await filtering.getByText("Advanced settings").click();
  await expect(filtering.getByLabel(/Words or phrases/)).toHaveValue("spam here");
  await owner.getByRole("textbox", { name: "Test" }).fill("Spam here!");
  await owner.getByRole("button", { name: "Test message" }).click();
  await expect(owner.getByText("Would be held for review: blocked term.")).toBeVisible();
  await mod.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await join(owner, broadcast, name);
  await join(viewer, broadcast, `reader_${run}`);
  await send(viewer, "No spam here.");
  await expect(owner.getByRole("listitem")).toHaveText([/: No spam here\.$/]);
  await send(viewer, "Spam here!");
  await expect(mod.getByText(/Spam here!.*blocked term/)).toBeVisible();
  await send(viewer, "example.com");
  await expect(viewer.getByText(/message blocked by channel rules/)).toBeVisible();
  await send(viewer, "LOUD MESSAGE");
  await expect(viewer.locator("#blocked")).toHaveText(/^You are timed out for another/);
  await expect.poll(() => callAs(viewer, "chat:send", { channel, text: "still here" })).toBe(426);
  await send(owner, "after");
  // The time-out took the earlier message with it.
  await expect(owner.getByRole("listitem")).toHaveText([
    /: No spam here\. \(deleted\)$/,
    /: after$/,
  ]);
  await Promise.all([owner.close(), viewer.close(), mod.close()]);
});

test("moderator confirms only previewed deletions", async ({ browser }) => {
  const run = unique(),
    broadcast = `preview-${run}.hang`,
    name = `alice_${run}`;
  const viewer = await account(browser, name);
  const mod = await account(browser, `mod_${run}`, "moderator");
  await join(viewer, broadcast, name);
  await send(viewer, "BUY here");
  await mod.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(mod.getByRole("status")).toContainText("moderating");
  await mod.getByText("Delete messages by phrase").click();
  await mod.getByLabel("Phrase", { exact: true }).fill("buy");
  await mod.getByText("Preview deletions").click();
  await expect(mod.getByRole("list", { name: "Planned deletions" })).toContainText(
    `${name}: BUY here`,
  );
  await send(viewer, "buy later");
  const rows = viewer.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("BUY here");
  await mod.getByText("Confirm deletion (1)").click();
  await expect(rows.first()).toContainText("message deleted");
  await expect(rows.last()).toContainText("buy later");
  await viewer.context().close();
  await mod.context().close();
});

test("a streamer can grant and revoke moderation in just their room", async ({ browser }) => {
  const run = unique();
  const ownerName = `owner_${run}`,
    name = `helper_${run}`;
  const broadcast = `${ownerName.toLowerCase()}.hang`;
  const channel = `chat:${broadcast}`;
  const owner = await account(browser, ownerName, "streamer");
  const viewer = await account(browser, name);
  await owner.goto(`${control.webUrl}/account`);
  const remove = await addRole(owner, name, "Moderator");
  await viewer.goto(`${control.webUrl}/moderate?broadcast=${broadcast}`);
  await expect(viewer.getByRole("status")).toHaveText(`moderating ${channel} as ${name}`);
  expect(await callAs(viewer, "chat:slow", { channel, seconds: 2 })).toBeUndefined();
  expect(await callAs(viewer, "chat:clear", { channel: "chat:other.hang" })).toBe(403);
  expect(await callAs(viewer, "chat:moderators", { channel, action: "list" })).toBe(403);
  owner.once("dialog", (dialog) => void dialog.accept());
  await remove.click();
  await expect(remove).toBeHidden();
  expect(await callAs(viewer, "chat:clear", { channel })).toBe(403);
  await owner.context().close();
  await viewer.context().close();
});

test("a streamer's VIP is badged and skips slow mode, without moderating", async ({ browser }) => {
  const run = unique();
  const ownerName = `owner_${run}`,
    name = `vip_${run}`;
  const broadcast = `${ownerName.toLowerCase()}.hang`;
  const channel = `chat:${broadcast}`;
  const owner = await account(browser, ownerName, "streamer");
  const viewer = await account(browser, name);
  await owner.goto(`${control.webUrl}/account`);
  const remove = await addRole(owner, name, "VIP");
  expect(await callAs(owner, "chat:slow", { channel, seconds: 30 })).toBeUndefined();
  await join(viewer, broadcast, name);
  await expect(viewer.locator(".chat-rule")).toHaveText(["Slow mode is on (30s); VIPs skip it."]);
  await send(viewer, "one");
  await send(viewer, "two");
  const lines = viewer.locator(".chat-log").getByRole("listitem");
  await expect(lines).toHaveText([/: one$/, /: two$/]);
  await expect(viewer.locator(".chat-log .chat-badge.vip")).toHaveCount(2);
  expect(await callAs(viewer, "chat:slow", { channel, seconds: 0 })).toBe(403);
  owner.once("dialog", (dialog) => void dialog.accept());
  await remove.click();
  await expect(remove).toBeHidden();
  await owner.context().close();
  await viewer.context().close();
});

/** The chat calls a page makes, by method. Call it before the page opens its socket. */
function chatCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on("websocket", (socket) =>
    socket.on("framesent", ({ payload }) => {
      for (const [, method] of String(payload).matchAll(/"method":"(chat:\w+)"/g))
        calls.push(method ?? "");
    }),
  );
  return calls;
}

test("a private warning blocks chat until acknowledged", async ({ browser }) => {
  test.slow();
  const run = unique(),
    broadcast = `warn-${run}.hang`,
    channel = `chat:${broadcast}`;
  const modName = `mod_${run}`,
    viewerName = `viewer_${run}`;
  const mod = await account(browser, modName, "moderator");
  const viewer = await account(browser, viewerName);
  const otherTab = await viewer.context().newPage();
  const calls = chatCalls(viewer);
  await join(mod, broadcast, modName);
  await join(viewer, broadcast, viewerName);
  await join(otherTab, broadcast, viewerName);

  // Nobody has warned them, so their page asks the chat service nothing while they only watch.
  const joining = calls.length;
  await viewer.waitForTimeout(11_000);
  expect(calls.slice(joining)).toEqual([]);
  expect(calls).not.toContain("chat:warning");

  await send(viewer, "hello");
  await expect(mod.locator("#log li")).toHaveCount(1);
  await send(mod, `/warn ${viewerName} no spoilers`);
  const ack = viewer.getByRole("button", { name: "Acknowledge warning" });
  const otherAck = otherTab.getByRole("button", { name: "Acknowledge warning" });
  await expect(ack).toBeVisible({ timeout: 5000 });
  await expect(otherAck).toBeVisible({ timeout: 5000 });
  await expect(viewer.getByText(/Private warning: no spoilers/)).toBeVisible();
  await expect(mod.getByText(/Private warning/)).toHaveCount(0);
  expect(await callAs(viewer, "chat:send", { channel, text: "blocked" })).toBe(431);
  await ack.click();
  await expect(ack).toBeHidden();
  await expect(otherAck).toBeHidden({ timeout: 5000 });
  await send(viewer, "thanks");
  await expect(mod.locator("#log li")).toHaveCount(2);

  // Warned while away, they find it on coming back.
  await otherTab.close();
  await viewer.goto(control.accountUrl);
  await send(mod, `/warn ${viewerName} read the rules`);
  await expect.poll(() => callAs(viewer, "chat:send", { channel, text: "blocked" })).toBe(431);
  const away = calls.length;
  await join(viewer, broadcast, viewerName);
  await expect(viewer.getByText(/Private warning: read the rules/)).toBeVisible({ timeout: 5000 });
  // The history reply carried it, so the page did not have to ask.
  expect(calls.slice(away)).not.toContain("chat:warning");
  await ack.click();
  await expect(ack).toBeHidden();
  await mod.context().close();
  await viewer.context().close();
});

test("a moderator starts and stops raid mode from chat", async ({ browser }) => {
  const run = unique(),
    name = `owner_${run}`,
    broadcast = `${name}.hang`;
  const owner = await account(browser, name, "streamer");
  const helper = await account(browser, `mod_${run}`, "moderator");
  await owner.goto(`${control.webUrl}/desk`);
  await expect(owner.getByText("Raid mode off.")).toBeVisible();
  await join(helper, broadcast, `mod_${run}`);
  await send(helper, "/raidmode");
  await expect(owner.getByText(/Raid mode on until/)).toBeVisible();
  await send(helper, "/raidmode off");
  await expect(owner.getByText("Raid mode off.")).toBeVisible();
  await helper.context().close();
  await owner.context().close();
});

test("streamers choose what the watch log keeps and see moderation follow-up", async ({
  browser,
}) => {
  const run = unique(),
    name = `host_${run}`,
    viewer = `fan_${run}`,
    broadcast = `${name}.hang`;
  const owner = await account(browser, name, "streamer");
  const fan = await account(browser, viewer);
  await owner.goto(`${control.webUrl}/moderate`);
  await owner.getByRole("link", { name: "Watch log" }).click();
  await owner.getByLabel("Account name", { exact: true }).fill(viewer);
  await owner.getByRole("button", { name: "Watch account" }).click();
  await expect(owner.getByRole("button", { name: `Stop watching ${viewer}` })).toBeVisible();
  await owner.getByLabel("First message in this channel").uncheck();
  await owner.getByRole("button", { name: "Save conditions" }).click();
  await expect
    .poll(
      async () =>
        (await (await owner.request.get(`${control.webUrl}/api/channels/${name}/watch`)).json())
          .conditions,
    )
    .not.toContain("first");
  await join(fan, broadcast, viewer);
  await send(fan, "watch me");
  await expect(fan.getByText("watch me", { exact: false }).first()).toBeVisible();
  const id = await fan.evaluate(async () => (await (await fetch("/api/me")).json()).id);
  expect(
    await callAs(owner, "chat:ban", { channel: `chat:${broadcast}`, user_id: id }),
  ).toBeUndefined();
  await owner.getByRole("button", { name: "Refresh watch log" }).click();
  const log = owner.getByRole("list", { name: "Watched messages" });
  await expect(log).toContainText("watch me");
  await expect(log).toContainText("Marked as watching");
  await expect(log).not.toContainText("First message");
  await expect(log).toContainText("ban");
  expect((await fan.request.get(`${control.webUrl}/api/channels/${name}/watch`)).status()).toBe(
    403,
  );
  await owner.close();
  await fan.close();
});

test("watch log flags and private links use only the chosen evidence", async ({ browser }) => {
  const run = unique(),
    host = `host_${run}`,
    viewer = `fan_${run}`;
  const owner = await account(browser, host, "streamer");
  const fan = await account(browser, viewer);
  await join(fan, `${host}.hang`, viewer);
  await send(fan, "sample one");
  await send(fan, "sample two");
  await expect(fan.getByRole("listitem")).toHaveCount(2);
  await send(fan, "https://example.com/evidence.html#zaal_watch_example");
  await expect(fan.getByText("Keep private watch links out of chat.")).toBeVisible();
  await owner.goto(`${control.webUrl}/moderate?tab=watch`);
  const log = owner.getByRole("list", { name: "Watched messages" });
  const first = log.getByRole("listitem").filter({ hasText: "sample one" }).getByRole("checkbox");
  await first.check();
  await owner.getByRole("combobox", { name: "Category" }).selectOption("spam");
  await owner.getByLabel(/Private context/).fill("moderators only");
  await owner.getByRole("button", { name: "Flag with evidence" }).click();
  await owner.getByText("Context and evidence (1)").click();
  await expect(owner.getByText("moderators only", { exact: true })).toBeVisible();
  await owner.getByRole("button", { name: "Renew for 90 days" }).click();
  await expect(owner.getByText("Flag renewed for 90 days.")).toBeVisible();

  const guest = await browser.newPage();
  let reads = 0,
    leaked = false;
  guest.on("request", (req) => {
    const read = req.url().endsWith("/api/safety/read") && req.method() === "POST";
    if (read) reads++;
    if (
      req.url().includes("zaal_watch_") ||
      JSON.stringify(req.headers()).includes("zaal_watch_") ||
      (!read && req.postData()?.includes("zaal_watch_"))
    )
      leaked = true;
  });
  for (const scope of ["messages", "record"]) {
    await first.check();
    await owner.getByRole("combobox", { name: "Share" }).selectOption(scope);
    await owner.getByLabel("Private label").fill("internal reference");
    await owner.getByRole("button", { name: "Create link" }).click();
    const link = await owner.getByLabel("Private link", { exact: true }).inputValue();
    await owner.getByRole("button", { name: "Hide link" }).click();
    const before = reads;
    await guest.goto(link);
    const view = guest.getByRole("button", { name: "View evidence" });
    await expect(view).toBeVisible();
    expect(new URL(guest.url()).hash.length).toBe(0);
    expect(reads).toBe(before);
    await view.click();
    await expect(guest.getByText("sample one")).toBeVisible();
    expect(reads).toBe(before + 1);
    await expect(guest.getByText("sample two")).toHaveCount(scope === "messages" ? 0 : 1);
    await expect(guest.getByText(/spam/)).toHaveCount(scope === "messages" ? 0 : 1);
    await expect(guest.locator("body")).not.toContainText(/moderators only|internal reference/);
    await owner.getByRole("button", { name: "Revoke link" }).click();
    await expect(owner.getByRole("button", { name: "Revoke link" })).toHaveCount(0);
    await guest.goto("about:blank");
    await guest.goto(link);
    await view.click();
    await expect(guest.getByRole("status")).toContainText("unavailable");
    expect(leaked).toBe(false);
  }
  await owner.getByRole("button", { name: "Withdraw flag" }).click();
  await expect(owner.getByRole("list", { name: "Active flags" }).getByRole("listitem")).toHaveCount(
    0,
  );
  await guest.close();
  await owner.context().close();
  await fan.context().close();
});

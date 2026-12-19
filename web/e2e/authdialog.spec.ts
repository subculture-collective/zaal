// The sign-in dialog (#390): Log in, Sign up and a signed-out Follow open it over the current page.
// Most tests answer the control plane themselves, so no account is made (sign-ups are rate
// limited); the last one signs up for real. /account.html keeps working: account.spec.ts and
// twofactor.spec.ts sign in on it.
import { expect, type Page, test } from "@playwright/test";
import { lastMailTo, type Mail, signUp, unique } from "./accounts.ts";
import { followed } from "./follows.ts";
import { control } from "./stack.ts";

const user = { email: "alice@example.com", name: "Alice_1", role: "viewer" };
const dialogName = "Log in or sign up";

interface Stub {
  /** Whether /api/me and /api/follows answer as a signed-in viewer. */
  signedIn: boolean;
  /** Each follow change received, such as "PUT alice". */
  calls: string[];
  /** The password sign-ins received, without their passwords. */
  signIns: string[];
  /** The channels followed, as /api/follows lists them. */
  followed: string[];
}

/** Answers the session and follow endpoints: signed out until the sign-in answers. */
async function stubControl(page: Page): Promise<Stub> {
  const stub: Stub = { signedIn: false, calls: [], signIns: [], followed: [] };
  const signedOut = { status: 401, json: { error: "sign in first" } };
  await page.route("**/api/me", (route) =>
    route.fulfill(stub.signedIn ? { json: user } : signedOut),
  );
  await page.route("**/api/follows", (route) =>
    route.fulfill(
      stub.signedIn
        ? { json: { channels: stub.followed.map((name) => followed(name)) } }
        : signedOut,
    ),
  );
  await page.route("**/api/channels/*/follow", (route) => {
    const request = route.request();
    const channel = new URL(request.url()).pathname.split("/")[3] ?? "";
    stub.calls.push(`${request.method()} ${channel}`);
    stub.followed = stub.followed.filter((name) => name !== channel);
    if (request.method() === "PUT") stub.followed.push(channel);
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/auth/sign-in", (route) => {
    stub.signIns.push(route.request().postDataJSON().email);
    if (route.request().postDataJSON().password !== "correct horse battery") {
      return route.fulfill({ status: 401, json: { error: "wrong email or password" } });
    }
    stub.signedIn = true;
    return route.fulfill({ json: user });
  });
  return stub;
}

/** Fills the dialog's sign-in form and submits it. */
async function signIn(page: Page, password = "correct horse battery"): Promise<void> {
  const form = page.getByRole("dialog", { name: dialogName }).getByRole("form", {
    name: "Sign in",
  });
  await form.getByLabel("Email or username").fill("alice");
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** A channel page with nothing live, whose header has a Follow button. */
async function channelPage(page: Page): Promise<void> {
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  await page.route("**/api/vods?*", (route) => route.fulfill({ json: { recordings: [] } }));
  await page.goto("/channel.html?name=alice");
}

test("Log in opens a dialog over the page, and signing in updates it without a reload", async ({
  page,
}) => {
  const stub = await stubControl(page);
  await page.goto("/directory.html");
  // Set before the click: a reload or a new page would lose it.
  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });
  const bar = page.locator(".shell-bar");
  await bar.getByRole("link", { name: "Log in" }).click();

  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/directory\.html$/);
  await expect(dialog.getByRole("button", { name: "Log in" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The first field has the focus.
  await expect(dialog.getByLabel("Email or username")).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();

  // A wrong password says so and keeps the dialog.
  await signIn(page, "not the password");
  await expect(dialog.getByRole("alert")).toHaveText("wrong email or password");

  await signIn(page);
  await expect(dialog).toBeHidden();
  await expect(bar.getByRole("button", { name: "Account menu" })).toBeVisible();
  await expect(bar.getByRole("link", { name: "Log in" })).toHaveCount(0);
  await expect(page).toHaveURL(/\/directory\.html$/);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  expect(stub.signIns).toEqual(["alice", "alice"]);
});

test("Sign up opens on the sign-up form, and the tabs switch between the forms", async ({
  page,
}) => {
  await stubControl(page);
  await page.route("**/api/auth/sign-up/status", (route) =>
    route.fulfill({ json: { open: true } }),
  );
  let sent: Record<string, string> = {};
  await page.route("**/api/auth/sign-up", (route) => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: {} });
  });
  await page.route("**/api/auth/name-available**", (route) =>
    route.fulfill({ json: { available: true } }),
  );
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Sign up" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog.getByRole("button", { name: "Sign up" }).first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  const signUp = dialog.getByRole("form", { name: "Sign up" });
  await expect(signUp).toBeVisible();
  // Nothing says why: the viewer asked for it.
  await expect(dialog.locator(".auth-reason")).toHaveCount(0);

  // Switching shows the other form in the same dialog and the same page.
  await dialog.getByRole("button", { name: "Log in" }).click();
  await expect(dialog.getByRole("form", { name: "Sign in" })).toBeVisible();
  await expect(signUp).toHaveCount(0);
  await expect(dialog).toHaveCount(1);
  await dialog.getByRole("button", { name: "Sign up" }).first().click();
  await expect(signUp).toBeVisible();
  await expect(page).toHaveURL(/\/directory\.html$/);

  await signUp.getByLabel("Email").fill("new@example.com");
  await signUp.getByLabel("Name").fill("new_1");
  await signUp.getByLabel("Date of birth").fill("1990-05-05");
  await signUp.getByLabel("Password").fill("correct horse battery");
  await signUp.getByRole("button", { name: "Sign up" }).click();
  await expect(dialog.getByRole("status")).toHaveText(
    "Check your email for a link to confirm your address.",
  );
  await expect(signUp).toHaveCount(0);
  expect(sent).toMatchObject({ email: "new@example.com", name: "new_1" });

  // Forgot your password is a view of the Log in tab.
  await dialog.getByRole("button", { name: "Log in" }).click();
  await dialog.getByRole("button", { name: "Forgot your password?" }).click();
  await expect(dialog.getByRole("form", { name: "Forgot your password?" })).toBeVisible();
  await expect(dialog.getByLabel("Email")).toBeFocused();
});

test("paused viewer signups keep sign-in and recovery available in the dialog", async ({
  page,
}) => {
  await stubControl(page);
  await page.route("**/api/auth/sign-up/status", (route) =>
    route.fulfill({ json: { open: false } }),
  );
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Sign up" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(
    dialog.getByText("Viewer signups are paused. You can still log in or recover your account."),
  ).toBeVisible();
  await expect(dialog.getByRole("form", { name: "Sign up" })).toHaveCount(0);
  await expect(dialog.getByRole("link", { name: "Privacy" })).toHaveAttribute(
    "href",
    "/viewer-guide/#privacy",
  );
  await expect(dialog.getByRole("link", { name: "Privacy" })).toHaveAttribute("target", "_blank");
  await expect(dialog.getByRole("link", { name: "Privacy" })).toHaveAttribute("rel", "noopener");
  await expect(dialog.getByRole("link", { name: "email us" })).toHaveAttribute(
    "href",
    "mailto:info@subcult.tv",
  );
  await dialog.getByRole("button", { name: "Log in" }).click();
  await expect(dialog.getByRole("form", { name: "Sign in" })).toBeVisible();
  await dialog.getByRole("button", { name: "Forgot your password?" }).click();
  await expect(dialog.getByRole("form", { name: "Forgot your password?" })).toBeVisible();
});

test("a signup pause that starts during submission replaces the sign-up form", async ({ page }) => {
  await stubControl(page);
  await page.route("**/api/auth/sign-up/status", (route) =>
    route.fulfill({ json: { open: true } }),
  );
  await page.route("**/api/auth/sign-up", (route) =>
    route.fulfill({ status: 503, json: { error: "Viewer signups are paused." } }),
  );
  await page.route("**/api/auth/name-available**", (route) =>
    route.fulfill({ json: { available: true } }),
  );
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Sign up" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  const signUp = dialog.getByRole("form", { name: "Sign up" });
  await signUp.getByLabel("Email").fill("new@example.com");
  await signUp.getByLabel("Name").fill("new_1");
  await signUp.getByLabel("Date of birth").fill("1990-05-05");
  await signUp.getByLabel("Password").fill("correct horse battery");
  await signUp.getByRole("button", { name: "Sign up" }).click();
  await expect(
    dialog.getByText("Viewer signups are paused. You can still log in or recover your account."),
  ).toBeVisible();
  await expect(dialog.getByRole("form", { name: "Sign up" })).toHaveCount(0);
});

test("two-factor sign-in completes inside the dialog", async ({ page }) => {
  const stub = await stubControl(page);
  const sent: unknown[] = [];
  await page.route("**/api/auth/sign-in", (route) =>
    route.fulfill({ status: 202, json: { two_factor_required: true, challenge: "chal-1" } }),
  );
  await page.route("**/api/auth/sign-in/two-factor", (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    if (body.code !== "123456") {
      return route.fulfill({ status: 401, json: { error: "wrong code" } });
    }
    stub.signedIn = true;
    return route.fulfill({ json: user });
  });
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await signIn(page);

  const second = dialog.getByRole("form", { name: "Two-factor code" });
  await expect(second).toBeVisible();
  await expect(second.getByLabel("Code")).toBeFocused();
  // The tabs go while a code is asked for; Back returns to the password.
  await expect(dialog.getByRole("button", { name: "Sign up" })).toHaveCount(0);
  await second.getByLabel("Code").fill("000000");
  await second.getByRole("button", { name: "Sign in" }).click();
  await expect(second.getByRole("alert")).toHaveText("wrong code");
  await second.getByLabel("Code").fill("123456");
  await second.getByRole("button", { name: "Sign in" }).click();

  await expect(dialog).toBeHidden();
  await expect(
    page.locator(".shell-bar").getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  expect(sent).toEqual([
    { challenge: "chal-1", code: "000000" },
    { challenge: "chal-1", code: "123456" },
  ]);
  await expect(page).toHaveURL(/\/directory\.html$/);
});

test("Back from the code returns to the password form", async ({ page }) => {
  await stubControl(page);
  await page.route("**/api/auth/sign-in", (route) =>
    route.fulfill({ status: 202, json: { two_factor_required: true, challenge: "chal-1" } }),
  );
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await signIn(page);
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog.getByRole("form", { name: "Sign in" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Sign up" })).toBeVisible();
});

test("a signed-out Follow opens Sign up with the reason, and follows after signing in", async ({
  page,
}) => {
  const stub = await stubControl(page);
  await channelPage(page);
  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });
  const url = page.url();
  await page.getByRole("button", { name: "Follow", exact: false }).first().click();

  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog.getByRole("form", { name: "Sign up" })).toBeVisible();
  const reason = dialog.locator(".auth-reason");
  await expect(reason).toContainText("Sign up to follow alice");
  await expect(reason).toContainText("sidebar");
  await expect(reason).toContainText("bell");
  expect(page.url()).toBe(url);

  // Someone with an account switches to Log in, and the reason follows.
  await dialog.getByRole("button", { name: "Log in" }).click();
  await expect(reason).toHaveText("Log in to follow alice.");
  await signIn(page);

  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Following alice" })).toBeVisible();
  await expect.poll(() => stub.calls).toEqual(["PUT alice"]);
  expect(page.url()).toBe(url);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test("closing the dialog on a Follow drops the follow", async ({ page }) => {
  const stub = await stubControl(page);
  await channelPage(page);
  await page.getByRole("button", { name: "Follow", exact: false }).first().click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  // Signing in later, on the same page, does not follow a channel the viewer gave up on.
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  await signIn(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".shell-bar").getByRole("button", { name: "Account menu" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Follow alice" })).toBeVisible();
  expect(stub.calls).toEqual([]);
});

test("the sidebar shows the new account without a reload", async ({ page }) => {
  const stub = await stubControl(page);
  await page.route("**/api/follows", (route) =>
    route.fulfill(
      stub.signedIn
        ? { json: { channels: [followed("Carol", { live: true, viewers: 2 })] } }
        : { status: 401, json: { error: "sign in first" } },
    ),
  );
  await page.route("**/api/directory", (route) => route.fulfill({ json: { channels: [] } }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/directory.html");
  const side = page.getByRole("navigation", { name: "Sidebar" });
  await expect(side.getByRole("link", { name: /Carol/ })).toHaveCount(0);
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  await signIn(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(side.getByRole("link", { name: /Carol/ })).toBeVisible();
});

test("Escape closes the dialog and gives the focus back", async ({ page }) => {
  await stubControl(page);
  await page.goto("/directory.html");
  const log = page.locator(".shell-bar").getByRole("link", { name: "Log in" });
  await log.click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  // The page behind is inert: the dialog holds the focus.
  expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(log).toBeFocused();

  // The same from Sign up.
  const signUp = page.locator(".shell-bar").getByRole("link", { name: "Sign up" });
  await signUp.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(signUp).toBeFocused();
});

test("Tab and Shift+Tab stay inside the dialog", async ({ page }) => {
  await stubControl(page);
  await page.goto("/directory.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  const inside = () =>
    page.evaluate(() => document.activeElement?.closest("dialog.auth-dialog") !== null);
  // More presses than the dialog has controls, both ways.
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press("Tab");
    expect(await inside(), `Tab ${i}`).toBe(true);
  }
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await inside(), `Shift+Tab ${i}`).toBe(true);
  }
});

test("a Ctrl-click or a middle click on Log in opens the account page, not the dialog", async ({
  page,
  context,
}) => {
  await stubControl(page);
  await page.goto("/directory.html");
  const log = page.locator(".shell-bar").getByRole("link", { name: "Log in" });
  await expect(log).toHaveAttribute("href", "/account.html");

  for (const click of [{ modifiers: ["Control" as const] }, { button: "middle" as const }]) {
    const opened = context.waitForEvent("page");
    await log.click(click);
    const tab = await opened;
    await expect(tab).toHaveURL(/\/account\.html$/);
    await tab.close();
  }
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/directory\.html$/);
});

test("on the account page, Log in is the page's own form", async ({ page }) => {
  await stubControl(page);
  await page.goto("/account.html");
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("form", { name: "Sign in" })).toBeVisible();
  await expect(page).toHaveURL(/\/account\.html$/);
});

test("a Follow before signing up follows once the emailed link is opened", async ({ page }) => {
  const channel = `fch_${unique()}`;
  const viewer = `fdl_${unique()}`;
  const email = `${viewer}@example.com`;
  // An address of its own (TRUST_PROXY in playwright.config.ts), so that a whole run's accounts
  // do not share one client's sign-up limit.
  const byte = () => Math.floor(Math.random() * 256);
  const from = { "x-forwarded-for": `10.${byte()}.${byte()}.${byte()}` };
  for (const path of ["sign-up", "verify-email"]) {
    await page.route(`**/api/auth/${path}`, (route) =>
      route.continue({ headers: { ...route.request().headers(), ...from } }),
    );
  }
  // A follow needs a channel that exists. Each link signs the browser in, so it starts again
  // from nothing before the dialog.
  await signUp(page, channel, "streamer");
  await page.context().clearCookies();
  await page.goto("about:blank");
  const here = `${control.webUrl}/channel.html?name=${channel}`;
  await page.goto(here);
  await page.getByRole("button", { name: `Follow ${channel}` }).click();

  const dialog = page.getByRole("dialog", { name: dialogName });
  const form = dialog.getByRole("form", { name: "Sign up" });
  await form.getByLabel("Email").fill(email);
  await form.getByLabel("Name").fill(viewer);
  await form.getByLabel("Date of birth").fill("1990-05-05");
  await form.getByLabel("Password").fill("correct horse battery");
  await form.getByRole("button", { name: "Sign up" }).click();
  // The account is not signed in until the link is opened, so the dialog says so.
  await expect(dialog.getByRole("status")).toContainText(`we will follow ${channel} for you`);
  await dialog.getByRole("button", { name: "Close" }).click();

  let mail: Mail | undefined;
  await expect.poll(async () => (mail = await lastMailTo(email))).toBeTruthy();
  const link = mail?.text.match(/http:\/\/localhost:\d+\/account\.html#verify=[\w-]+/)?.[0];
  expect(link, mail?.text).toBeTruthy();
  await page.goto(link as string);
  // The link signs in and leads back to the channel, which is followed.
  await expect(page).toHaveURL(here);
  await expect(page.getByRole("button", { name: `Following ${channel}` })).toBeVisible();
});

test("chat on the watch page joins with the new session, without a reload", async ({ page }) => {
  const viewer = `cdl_${unique()}`;
  await signUp(page, viewer);
  await page.context().clearCookies();
  await page.goto("about:blank");
  await page.goto(`${control.webUrl}/?broadcast=${viewer}.hang`);
  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });
  const box = page.getByLabel("Message", { exact: true });
  await expect(page.getByText("to chat", { exact: false })).toBeVisible();
  await expect(box).toBeDisabled();

  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  const dialog = page.getByRole("dialog", { name: dialogName });
  const form = dialog.getByRole("form", { name: "Sign in" });
  await form.getByLabel("Email or username").fill(`${viewer}@example.com`);
  await form.getByLabel("Password").fill("correct horse battery");
  await form.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect(box).toBeEnabled();
  await box.fill("hello from the dialog");
  await box.press("Enter");
  await expect(page.locator(".chat-log")).toContainText("hello from the dialog");
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test("Clip follows dialog sign-in without a reload and returns to sign-in on logout", async ({
  page,
}) => {
  const stub = await stubControl(page);
  await page.route("**/api/auth/sign-out", (route) => {
    stub.signedIn = false;
    return route.fulfill({ status: 204 });
  });
  await page.route("**/api/vods?*", (route) =>
    route.fulfill({
      json: {
        recordings: [{ id: "live", live: true, duration_ms: 30000, playlist: "/preview.m3u8" }],
      },
    }),
  );
  await page.route("**/api/clips", (route) => route.fulfill({ status: 503 }));
  await page.goto("/?broadcast=test.hang");
  const prompt = page.getByRole("link", { name: "Sign in to clip" });
  await expect(prompt).toBeVisible();
  const opened = await page.evaluate(() => performance.timeOrigin);
  await page.locator(".shell-bar").getByRole("link", { name: "Log in" }).click();
  await signIn(page);
  const clip = page.getByRole("button", { name: "Clip the last 30 s" });
  await expect(clip).toBeEnabled();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(opened);
  const request = page.waitForRequest("**/api/clips");
  await clip.click();
  const title = page.getByLabel("Clip title");
  await title.fill("   ");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await title.fill("First clip");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.keyboard.press("Escape");
  await expect(title).toHaveValue("First clip");
  await page.getByRole("slider", { name: "Start" }).press("ArrowRight");
  await page.getByRole("slider", { name: "End" }).press("ArrowLeft");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const submitted = await request;
  expect(submitted.method()).toBe("POST");
  expect(submitted.postDataJSON()).toMatchObject({ title: "First clip", duration_ms: 28000 });
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(prompt).toBeVisible();
});

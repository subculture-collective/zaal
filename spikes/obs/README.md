# Pair one desk tab with OBS

For #525 we tested a local Playwright launcher. The owner opens a dedicated
browser window from the launcher, signs in and confirms their channel locally.
The launcher checks the exact desk origin and path and reads /api/me using
the browser context's cookies. The owner name comes from local confirmation.
The loopback exception is for the test fixture only. Remove it for production.

The launcher exposes one function to that tab. Only the main frame can use it.
A call consumes the grant before any asynchronous work. The launcher rechecks
the account and streamer or admin role, then answers the OBS v5 challenge
locally and requests GetVersion with no event subscriptions. Only the numeric
version or null reaches the page. The page cannot choose the endpoint, RPC or
password. A compromised script in that tab could consume the grant.

The grant expires after 60 seconds or on navigation. Logout, account changes,
wrong credentials and unavailable OBS fail closed. Close the window and
repeat local confirmation to recover. For #526 keep the allowlist and local
confirmation, bind grants to the signed-in session, and revoke on disconnect.
Do not ship a general WebSocket proxy. Keep OBS behind a host firewall.
The OBS instance tested listened on all interfaces, so we isolated it in a
network namespace with only loopback available.

## Reproduce

Install web dependencies and Playwright Chromium, then run from the repo root.

```sh
node --test spikes/obs/pair.test.mjs
```

For the integration run, enable authenticated OBS WebSocket on port 34455
in an isolated test profile. Supply its password via a private file.
Run the file directly so Node passes stdin to the test.

```sh
OBS_PROOF=1 node spikes/obs/pair.test.mjs < "$password_file"
```

Chromium uses a local desk and cookie-backed session fixture. The test checks
frame isolation, navigation, replay, expiry, logout and account changes.
The integration run also rejects a wrong password and reads the installed
OBS version. No production account, scene or live output is involved.

# Control local OBS from the producer desk

Use Node 24 or newer on the OBS workstation. Enable authenticated OBS WebSocket
v5 on port 4455 with scene and source UUID support. Block inbound access from
other hosts. Save the password alone in a file readable only by your account
at ~/.config/zaal/obs-password. From web/ run

```sh
npm ci
npx playwright install chromium
node obs/launch.mjs 3< ~/.config/zaal/obs-password
```

Sign in in the new window and return to https://zaal.subcult.tv/desk.html.
Enter your exact account name in the terminal to grant access to all saved
scenes. Type y for each scene item the desk may show or hide. Any script in
that desk tab can use the approved controls. The password stays in the launcher.
Scene names and approved item labels appear in the desk.

Close the tab to revoke access. After 15 minutes, a reload, account change,
or disconnect, close the window and restart the launcher. Restart it after
editing the scene collection to refresh the list.

Run `node --test obs/bridge.test.mjs` from web/ with OpenSSL and Chromium
installed. The test uses fake OBS and HTTPS desk services on loopback ports
35126 and 35127.

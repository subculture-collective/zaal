# Light browser tests

The core viewer flows in Chromium, Firefox and WebKit: the home page, Browse and its filters,
a channel page, Back and Forward, the search box, and a past broadcast on the watch page. It
also checks the producer desk's sidebar for a streamer: its groups, the channel settings that
moved there from the account page, and every section by keyboard at desktop and phone widths.
They need no media stack. `vite build` and `vite preview` serve the app, and each test answers
the API from made-up data, so a run gives the same result every time.

`make e2e` ([../e2e](../e2e)) still covers live playback, ingest, chat and accounts against the
real services, in Chromium only, and `make e2e-visual` ([../e2e-visual](../e2e-visual))
compares screenshots of the main pages.

## Run

```sh
make e2e-light                             # from the repository root; downloads the browsers
cd web && npm run e2e:light                # once the browsers are installed
cd web && npm run e2e:light -- --project=firefox
```

The server takes port 5290; set `E2E_LIGHT_PORT` if another run holds it. A failed test leaves
its trace, screenshot and console log in `web/test-results-light/`.

On a fresh machine the browsers may need system libraries, which
`cd web && npx playwright install-deps` installs with root. Debian 13 has no H.264 or AAC
decoder for Playwright's WebKit, so there the playback test checks the "This recording cannot
play." message in its place. CI installs the decoders and fails if any engine cannot play. To run
all three as CI does, without installing anything, use Playwright's image of the same version
as `@playwright/test`:

```sh
docker run --rm --ipc=host -e CI=1 -v "$PWD":/src:ro mcr.microsoft.com/playwright:v1.64.1-noble \
  bash -c 'mkdir /work && cd /src && tar -c --exclude=node_modules --exclude="test-results*" web site |
    tar -x -C /work && cd /work/web && npm ci && npm run e2e:light'
```

CI runs one job for each engine and uploads that engine's results when it fails.

## Accessibility

[a11y.spec.ts](a11y.spec.ts) runs [axe](https://github.com/dequelabs/axe-core) for the WCAG 2.2
A and AA rules at 1280×720 and 390×844, in Chromium only, so CI runs it in the `chromium` job of
this suite. The light theme gets every rule; dark and violet get the colour rules. It covers
Home, both Browse tabs, a channel page and its tabs, a recording on the watch page (also in
theater mode, with the player settings and the shortcuts dialog open), the mature warning,
search results and suggestions, the More menu, the sign-in dialog and the signed-out account
page. A violation fails the test with the rule and the element.

```sh
cd web && npm run e2e:light -- --project=chromium a11y    # the axe checks
cd web && npm run e2e:light -- keyboard                   # the keyboard checks, three engines
```

[keyboard.spec.ts](keyboard.spec.ts) does what axe cannot: the skip link, a focus ring of at
least 3:1 that is not wholly hidden behind the fixed bars, and menus, dialogs, the search box
and the player's popovers opening, holding or returning the focus and closing with Escape.

To set a finding aside, add it to `exceptions` in `a11y.spec.ts` with one rule, one element and
the reason. Do not turn a rule off.

### What a person still has to check

Passing these tests does not show that the app is accessible. Before claiming that, someone has
to try it with:

- a screen reader (NVDA or JAWS on Windows, VoiceOver on macOS and iOS, TalkBack on Android):
  reading order, whether names and states make sense aloud, and what is announced when chat,
  search suggestions, the player or a form changes;
- a real phone: touch targets, rotation, the player's gestures and the screen reader's swipes;
- 200% and 400% zoom, larger text settings, Windows high contrast and reduced motion;
- text over pictures and video, which axe cannot measure, and whether alternative text,
  captions and error messages say the right thing.

Live playback, chat input, anything signed in and the OBS sources are not covered here.

## Adding a test

Import `test` and `expect` from [api.ts](api.ts). Every page then gets the API as a signed-out
viewer sees it, with the channels, recording and clip in [data.ts](data.ts). A test fails on an
error the page does not catch, on a request that leaves the app, and on an `/api/` request with
no answer: add the answer to `answer()` in `api.ts`. To answer one request differently in one
test, add a `page.route` for it; page routes win over these.

The preview server may log `http proxy error` for a request WebKit sent from a page it was
leaving. Nothing listens where the proxy points, and the test is not affected.

[media/make.sh](media/make.sh) rebuilds the 12-second recording with ffmpeg. The files are
checked in, so tests do not need ffmpeg.

## Not covered

- Live playback over MoQ or LL-HLS, and anything signed in.
- The browser's own HLS player. The app uses hls.js wherever Media Source exists, which includes
  Playwright's WebKit, so these tests do not exercise the Safari path in
  [issue #561](https://github.com/subculture-collective/zaal/issues/561).
- Real Safari. Playwright's WebKit is the same engine with a different build and codecs.

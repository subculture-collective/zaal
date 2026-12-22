# Screenshot tests

Each main page is photographed and compared with the reviewed image in [baselines/](baselines),
so a change of layout or colour shows up before viewers see it. CI runs this as the `visual` job.

| Page                                   | Light, desktop and phone | Dark and violet, desktop |
| -------------------------------------- | ------------------------ | ------------------------ |
| Home                                   | yes                      | yes                      |
| Browse, live channels                  | yes                      |                          |
| Channel page                           | yes                      |                          |
| Watch page, a recording paused at 0:04 | yes                      | yes                      |
| Search results                         | yes                      |                          |
| Account, signed out                    | yes                      |                          |
| Producer desk, channel settings        | yes                      | yes                      |
| Producer desk, live controls           | yes                      | yes                      |

Desktop is 1280 by 800 and phone 390 by 844, one image pixel per point. The themes swap colour
tokens, so dark and violet are taken only where a page has surfaces of its own.

## Run

```sh
make e2e-visual          # compare, from the repository root; needs Docker
make e2e-visual-update   # write new images for what changed
```

Both run [scripts/visual.sh](../../scripts/visual.sh) in Playwright's container, pinned by
digest, as CI does. Fonts and antialiasing differ from one machine to the next, so images made
anywhere else would not match, and the Playwright config refuses to run outside the container.
The script copies the source into the container and runs `npm ci` there, so it neither needs nor
touches your `node_modules`. The container has a network of its own, so no port can clash.
Arguments go to Playwright: `scripts/visual.sh --project=phone -g desk`.

## When it fails

`web/test-results-visual/run/` holds a folder for each failure with `…-expected.png`,
`…-actual.png` and `…-diff.png`. In CI, download the `visual-results` artifact of the run.

- A change you did not mean: fix it.
- A change you meant: run `make e2e-visual-update`, look at each changed image, and commit them
  in the same pull request.

A reviewer opens the changed images in the pull request's **Files changed** tab, where GitHub
shows old and new side by side or with a swipe, and checks that every difference is one the pull
request set out to make.

Two branches that both change the look will conflict on the images. Take either side, merge, and
run `make e2e-visual-update` again.

## What holds them still

- The data is synthetic: [../e2e-light/data.ts](../e2e-light/data.ts), with a signed-in streamer
  in [streamer.ts](streamer.ts). Nothing leaves the container.
- The clock is fixed, motion is reduced, and the app's own fonts have loaded before a shot.
- The video picture is left blank ([screenshot.css](screenshot.css)), and the recording is
  paused at one time once all of it is buffered.
- On a phone the fixed tab bar is put at the end of the page, so it does not cover the middle of
  a long image.

A pixel counts as different when its colour moves by more than 0.1 (Playwright's default, 0.2,
passed over faint changes), and 40 such pixels fail. Repeated runs in one container differ by
none; the allowance is for another CPU drawing an edge a shade off. A layout shift moves
thousands: 4 pixels more between the channel cards changed over 16,000.

## Add a page

Add it to `surfaces` in [pages.spec.ts](pages.spec.ts) with a `ready` that waits for the last
thing the page loads, then run `make e2e-visual-update`. A request with no fixture fails the test
and names itself: answer it in `streamer.ts`, or in [../e2e-light/api.ts](../e2e-light/api.ts)
when a signed-out viewer makes it too.

## Upgrading Playwright

The container's version must match `@playwright/test` in `web/package-lock.json`, and the script
stops when it does not. After an upgrade, set `version` and `digest` in `scripts/visual.sh`
(`docker buildx imagetools inspect mcr.microsoft.com/playwright:v<version>-noble` prints the
digest), then run `make e2e-visual-update` and review the images.

## Not covered

Live playback, the moderation page, clips, playlists, OBS sources and dialogs; Firefox and
WebKit; and the decoded video picture itself.

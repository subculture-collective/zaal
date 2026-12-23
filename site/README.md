# Zaal website

The [web front](../deploy/tv/README.md) serves the marketing page at <https://zaal.subcult.tv/about> and the guides at `/docs/` and `/viewer-guide/`. Share `/about` for marketing and `/about#run` for installation instructions. The app serves Home at `/` and the player at `/watch/…` (and `/?broadcast=…` for broadcasts that are not a channel's). Old `/home.html` links redirect to `/`.

The site is static HTML. `install.sh` copies this folder without this README to `/usr/local/lib/switch-tv/web/site`.

## Preview

```sh
python3 -m http.server 18790 --bind 127.0.0.1 --directory site
```

Open `http://127.0.0.1:18790/`, `/docs/` and `/nope` (the 404 page only shows through the web front; locally the server's own 404 appears). Links to app pages such as `browse` work only on the deployed site.

## Keeping it accurate

Every fact on the pages comes from this repository at `03ff4e3` and from claims C-SWITCHTV-01 to 07 in the SUBCULT Studio claims register. The latency figures and the chat wording were updated on 2026-12-13, from C-ZAAL-10 to 12 in the same register:

| Fact | Source |
| --- | --- |
| MoQ first, LL-HLS fallback | `README.md`, `docs/architecture-plan.md`, `web/player/README.md` |
| Capture to screen on MoQ: median 0.31 s, slowest 0.42 s, one machine | `docs/phase-1-exit/report.md` (MoQ browser row, 2026-12-05) |
| Real viewers, 2026-11-29 to 2026-12-13: MoQ player delay median 0.15 s, p99 0.44 s (41 viewers); 1 in 4 ended on LL-HLS, median 2.6 s | `controld qoe-report` on the production server for `patrick__eff.hang` ([QoE report](../control/README.md#qoe-report)); what the reading leaves out is in `web/player/README.md` (What the reading measures) |
| Chat shows at once on live; behind live it replays with no message box | `web/chat/README.md`, `web/src/components/watch/Watch.tsx` |
| Moderation (delete, time-out, ban, slow mode) | `deploy/chat/README.md` |
| Sign-up fields, passkeys | `control/README.md` |
| Stream keys, WHIP/SRT/RTMP, OBS settings, refusal codes | `services/ingest/README.md` |
| Five front-row seats, 30 s lease, two per address | `control/README.md`, `control/auth/frontrow.go` |
| Stage room limit of 10 | `deploy/stage/README.md` |
| Past broadcasts with chat | `services/recorder/README.md`, `web/vod.html` |
| `make dev` and its requirements | `README.md` |
| Channels set up per streamer on SUBCULT's instance | `deploy/tv/` (per-stream ports) |

The real-viewer figures cover the dates on the page. Before changing them, run the QoE report again for a stated window and update the dates with the numbers.

## Brand

The marks, favicon, icons, `assets/og.png` and the fonts come from `studio/brands/zaal` in `subcult-tv` (pack pending owner review). Two icons for installing the app (`manifest.webmanifest`) were rendered here from `mark-primary.svg`, with the tile filling the canvas so a phone can cut its own shape: `assets/apple-touch-icon.png`, and `assets/icon-maskable-512.png`, with the letter and square at 70% to stay inside the maskable safe zone. Fonts are Gabarito and Sometype Mono, subset to Latin WOFF2, with their OFL texts in `fonts/`. Colours are the pack's tokens, mapped in `style.css`: light by default, dark from the system setting, and Violet when the viewer picks it in the theme switch (kept in `localStorage` as `zaal-theme`).

Support links go to `https://subcult.tv/support`, per `studio/content/patreon/support-redesign-2026-10/site-guidelines.md`: one support block on the front page and a quiet footer link, no prices or tiers, and no ask on the error page.

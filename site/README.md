# Zaal website

The product site and user docs for Zaal (switch-tv), as static HTML with no build step and no backend. It is served at <https://zaal.subcult.tv> by the web front in [deploy/tv](../deploy/tv/README.md), beside the app: the site answers `/`, `/docs/` and its own files, and the app keeps its pages (`directory.html`, `account.html` and the rest), `/?broadcast=` for the watch page, `/api`, chat and `/hls`. `install.sh` copies this folder, without this README, to `/usr/local/lib/switch-tv/web/site`.

## Preview

```sh
python3 -m http.server 18790 --bind 127.0.0.1 --directory site
```

Open `http://127.0.0.1:18790/`, `/docs/` and `/nope` (the 404 page only shows through the web front; locally the server's own 404 appears). Links to app pages such as `directory.html` work only on the deployed site.

## Keeping it accurate

Every fact on the pages comes from this repository at `03ff4e3` and from claims C-SWITCHTV-01 to 07 in the SUBCULT Studio claims register. The latency figures and the chat wording were updated on 2026-12-13, from C-ZAAL-10 to 12 in the same register:

| Fact | Source |
| --- | --- |
| MoQ first, LL-HLS fallback | `README.md`, `docs/architecture-plan.md`, `web/player/README.md` |
| Capture to screen on MoQ: median 0.31 s, slowest 0.42 s, one machine | `docs/phase-1-exit/report.md` (MoQ browser row, 2026-12-05) |
| Real viewers, 2026-11-29 to 2026-12-13: MoQ player delay median 0.15 s, p99 0.44 s (41 viewers); 1 in 4 ended on LL-HLS, median 2.6 s | `controld qoe-report` on Kvant for `patrick__eff.hang` ([QoE report](../control/README.md#qoe-report)); what the reading leaves out is in `web/player/README.md` (What the reading measures) |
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

The marks, favicon, icons, `assets/og.png` and the fonts come from `studio/brands/zaal` in `subcult-tv` (pack pending owner review). Fonts are Gabarito and Sometype Mono, subset to Latin WOFF2, with their OFL texts in `fonts/`. Colours are the pack's tokens, mapped in `style.css`: light by default, dark from the system setting, and Violet when the viewer picks it in the theme switch (kept in `localStorage` as `zaal-theme`).

Support links go to `https://subcult.tv/support`, per `studio/content/patreon/support-redesign-2026-10/site-guidelines.md`: one support block on the front page and a quiet footer link, no prices or tiers, and no ask on the error page.

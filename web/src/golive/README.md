# Going live from the browser

The producer desk has a button, "Go live from this browser" (issue #759). It opens a dialog with
the camera's picture, the choice of camera and microphone, the title and category, the scene, the
quality and the sound settings. Go live then publishes the stream straight to the relay. The ingest
gateway takes no part in it.

While live, the streamer can share a screen, switch scenes, and lay the chat and alerts over the
picture (issue #791).

| File                             | What it does                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `../components/GoLive.tsx`       | The strip above the desk's sections: the button, and while live the picture viewers get and every control             |
| `../components/SceneButtons.tsx` | The scene buttons, in the strip and in the dialog                                                                     |
| `../components/GoLiveDialog.tsx` | The dialog. It loads when the button is pressed, and the encoders and the relay client come with it                   |
| `support.ts`                     | Whether this browser can make a stream every viewer can watch                                                         |
| `quality.ts`                     | The qualities to pick from, their hints, and the lower steps                                                          |
| `publisher.ts`                   | The stream: encoders, catalog, connecting again, and why it ends                                                      |
| `pictures.ts`                    | The pictures for the encoder: the camera, the shared screen, the scene, and what lies over them                       |
| `../scene-picture.ts`            | Draws scenes and alerts, here and in the [Stage mix](../mix-overlays.ts)                                              |
| `scene.ts`                       | The channel's scene, and switching it                                                                                 |
| `overlays.ts`, `wrap.ts`         | The chat and the alerts for the picture                                                                               |
| `sound.ts`                       | Mixes the microphone and the shared screen's sound into one track                                                     |
| `relay.ts`, `arrivals.ts`        | The connection to the relay, which counts what has arrived and whose token can be renewed                             |
| `gate.ts`                        | Holds the picture back on a slow connection, and never the sound                                                      |
| `permit.ts`                      | The token from [controld](../../../control/README.md#going-live-from-the-browser), and when a refusal ends the stream |
| `uplink.ts`                      | Which quality the connection and the computer can carry                                                               |
| `state.ts`                       | What the strip and the bitrate tile show                                                                              |

## What it publishes

- H.264 video with a keyframe every second, because the packager, the transcoder and the recorder
  need both. A browser that cannot encode H.264 gets a message that points to streaming software.
- AAC sound where the browser can encode it, and Opus otherwise. Chromium on Linux has no AAC
  encoder.
- One video and one audio track. Without a microphone the audio track is silent, because the
  packager and the recorder wait for one.
- A `tv.subcult.zaal` section in the catalog with `started`, the time the stream began. The
  recorder names the recording by it. The catalog's clock is the page's, so two streams from one
  page would otherwise be one recording.

If the computer's clock is more than a second off, the catalog's clock is corrected with the
server's time.

## Screen, scenes and overlays

**One size and one source.** The picture keeps the size it began with, and the encoder keeps its two
sources. A bigger picture can be a new track, and a new source leaves the catalog for a moment. The
packager and the recorder take either for the end of the stream. So a screen or a camera of another
shape gets black bars, and a camera that turns does not turn the stream.

**What is in the picture.** The camera's own frame goes to the encoder when it fits and nothing lies
over it. Otherwise the page draws the picture on a canvas: the shared screen with the camera in its
bottom right corner, then the scene, then the chat and alerts. A new frame from the camera or the
screen starts the next picture, so this goes on in a hidden tab, where timers and animation frames
hardly run. The desk is hidden whenever the streamer looks at what they share. Firefox gives a page no
camera pictures while it is hidden, so there the dialog says to keep the page in view, and the strip
has no button to share a screen.

**Sharing** uses the browser's own choice of a screen, a window or a tab. Its sound goes through a
volume slider and joins the microphone's. Only some browsers offer that sound, and mostly for tabs;
the strip says when there is none. Phones share no screen, so the button is not there. Mixing makes
the sound about 40 ms later than the microphone alone.

**Scenes** are the channel's own: Starting Soon, Live video, Be Right Back and Ending, with the title
and countdown set elsewhere on the desk. The buttons send the same command as the desk's other
controls, so OBS sources and the Stage mix switch too. The page reads the scene before it goes live
and every 3 seconds after. A scene picked here shows at once, even when the server refuses it,
because it may be there to hide the camera. For the same reason a late answer does not undo a pick,
and nothing goes live before the page has read the scene once. The microphone stays on behind a scene,
and the strip says so.

**The chat and alerts** are off until the streamer turns them on, because they become part of the
picture: every viewer and every recording has them. The chat shows what the
[OBS chat source](../overlay.ts) would. The alerts have the channel's words, colours and times, and no
image, animation or sound.

## Quality on a slow connection

`@moq/publish` sends over WebSocket at the rate the encoder makes, and does not lower it when the
connection is slower. The encoder's bitrate limit does not hold for a busy picture either. The
browser's count of unsent bytes (`bufferedAmount`) says too little, because the system below it
takes megabytes before it is full. So `relay.ts` puts a QMux ping behind every 32 KiB, and the
relay's answers say what has arrived.

At most 2 s of the stream is on its way before the picture waits in the page (`gate.ts`). What still
waits when the next second of pictures begins is dropped. So on a slow connection viewers miss
pictures and do not fall further behind. The sound is not held back, but it is late when the
connection slows, and LL-HLS viewers miss moments of it then. The library has a limit of its own,
which let no sound through, and it sends every picture it still has, however late. The relay asks
again for a picture it did not get, so the page tells it that a dropped one never comes.

Data is late when it has been on its way for more than a second. Once a second the page looks:

| What it sees                                                           | What it does                                                                               |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Late data for 4 s, and at least as much coming as arriving             | Goes to the first lower step that fits 80% of the measured rate                            |
| More than a quarter of the frames skipped for 4 s, or an encoder error | One step down: the computer is too slow                                                    |
| More than 1.5 times the picked bitrate for 4 s                         | Goes to the first lower step that stays under it                                           |
| Late data for 8 s, and nothing arrives                                 | Connects again                                                                             |
| No late data for 60 s after a step down                                | One step up. If that fails within 30 s, the next try waits twice as long, up to 10 minutes |

The steps are the picked bitrate, 70% of it, then 720p, 480p twice and 360p, as far as they are
below the pick. The frame rate stays, because the browser may write it into the codec string. A new
codec string is a new track, which the packager and the recorder would start over.

The strip says why viewers get less than the picked quality, or that the connection is too slow for
the lowest step.

## When it ends or stops for a moment

- **A new token** goes over the open connection, and viewers see nothing of it. A relay without
  moq-lite 07 closes the connection when the old token expires. The page then connects again with
  the new one, and viewers miss up to half a second.
- **A lost connection** is tried again for a minute. Then the stream ends, and the strip says so.
  Once it is back, the relay first asks for the last 10 seconds again.
- **A computer that slept** for more than 90 seconds ends the stream.
- **A camera that is off** sends black pictures. The page makes them itself (`pictures.ts`), because
  turning the track off does not do it in Safari: the library reads a copy of the track there, and
  a copy stays on.
- **A shared screen that ends,** with the browser's own button or because the window closed, leaves
  the camera in its place.
- **A camera or microphone that goes** leaves the stream live, without its picture or sound. The
  strip says which one went and has a button to open it again. The encoder keeps its source, so the
  recording and LL-HLS go on in one piece.
- **Another stream on the channel** takes the viewers, because the relay serves the newest. The
  strip says so after 10 seconds, and the page does not take the channel back by itself.
- **Signing out, or losing the role or the slot,** ends the stream at the next renewal.
- **Leaving the desk** asks first. Moving between its sections does not.

## Tests

`node --test "src/golive/*.test.ts"` covers the quality steps, the renewals and the connection's
limits, scenes that are picked and refused, and where the chat's lines break.
`e2e-light/golive.spec.ts` covers the dialog and its refusals. `e2e/golive.spec.ts` streams
Chromium's fake camera to the relay, and watches it over MoQ and LL-HLS and as a recording. It does so
on a good, a slow and a dropped connection, with the camera off, gone and opened again, and with a
shared screen and its sound, a scene, the chat and an alert. The shared screen is a stand-in, because
a test cannot answer the browser's own choice.

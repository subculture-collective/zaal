# Going live from the browser

The producer desk has a button, "Go live from this browser" (issue #759). It opens a dialog with
the camera's picture, the choice of camera and microphone, the title and category, the quality and
the sound settings. Go live then publishes the stream straight to the relay. The ingest gateway
takes no part in it.

| File                             | What it does                                                                                                                           |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `../components/GoLive.tsx`       | The strip above the desk's sections: the button, and while live the picture, what is sent, the microphone and camera buttons, and Stop |
| `../components/GoLiveDialog.tsx` | The dialog. It loads when the button is pressed, and the encoders and the relay client come with it                                    |
| `support.ts`                     | Whether this browser can make a stream every viewer can watch                                                                          |
| `quality.ts`                     | The qualities to pick from, their hints, and the lower steps                                                                           |
| `publisher.ts`                   | The stream: encoders, catalog, connecting again, and why it ends                                                                       |
| `pictures.ts`                    | The camera's pictures for the encoder, black while the camera is off or gone                                                           |
| `relay.ts`, `arrivals.ts`        | The connection to the relay, which counts what has arrived and whose token can be renewed                                              |
| `gate.ts`                        | Holds the picture back on a slow connection, and never the sound                                                                       |
| `permit.ts`                      | The token from [controld](../../../control/README.md#going-live-from-the-browser), and when a refusal ends the stream                  |
| `uplink.ts`                      | Which quality the connection and the computer can carry                                                                                |
| `state.ts`                       | What the strip and the bitrate tile show                                                                                               |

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
- **A camera or microphone that goes** leaves the stream live, with a black picture or silence. The
  strip says which one went and has a button to open it again. The encoder keeps its source, so the
  recording and LL-HLS go on in one piece.
- **Another stream on the channel** takes the viewers, because the relay serves the newest. The
  strip says so after 10 seconds, and the page does not take the channel back by itself.
- **Signing out, or losing the role or the slot,** ends the stream at the next renewal.
- **Leaving the desk** asks first. Moving between its sections does not.

## Tests

`node --test "src/golive/*.test.ts"` covers the quality steps, the renewals and the connection's
limits. `e2e-light/golive.spec.ts` covers the dialog and its refusals. `e2e/golive.spec.ts` streams
Chromium's fake camera to the relay, and watches it over MoQ and LL-HLS and as a recording, on a
good, a slow and a dropped connection, and with the camera off, gone and opened again.

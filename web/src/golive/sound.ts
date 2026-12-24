// The stream's sound: the microphone's and a shared screen's, as one track that stays the same for
// the whole stream. The encoder starts over with another track, and then the sound leaves the
// catalog for a moment, which the packager and the recorder take for its end. Without a microphone
// the track is silent, because both wait for one.

import type { Audio } from "@moq/publish";

export class Sound {
  readonly #context = new AudioContext();
  readonly #volume = this.#context.createGain();
  #out = this.#context.createMediaStreamDestination();
  #microphone: MediaStreamAudioSourceNode | undefined;
  #screen: MediaStreamAudioSourceNode | undefined;

  constructor(microphone?: MediaStreamTrack) {
    this.#volume.connect(this.#out);
    this.microphone(microphone);
    this.resume();
  }

  get track(): Audio.StreamTrack {
    return this.#out.stream.getAudioTracks()[0] as Audio.StreamTrack;
  }

  microphone(track?: MediaStreamTrack): void {
    this.#microphone?.disconnect();
    this.#microphone = this.#listen(track, this.#out);
  }

  screen(track?: MediaStreamTrack): void {
    this.#screen?.disconnect();
    this.#screen = this.#listen(track, this.#volume);
  }

  /** How loud the screen is, from 0 to 100. */
  volume(percent: number): void {
    this.#volume.gain.value = percent / 100;
  }

  /** A browser stops the sound for a phone call, for one, and does not always start it again. */
  resume(): void {
    if (this.#context.state !== "running") void this.#context.resume().catch(() => {});
  }

  /** A new track, for an encoder that has to start over. */
  renew(): Audio.StreamTrack {
    const old = this.#out;
    this.#out = this.#context.createMediaStreamDestination();
    for (const node of [this.#volume, this.#microphone]) {
      node?.disconnect(old);
      node?.connect(this.#out);
    }
    return this.track;
  }

  close(): void {
    void this.#context.close();
  }

  #listen(track: MediaStreamTrack | undefined, to: AudioNode) {
    if (!track) return;
    const node = this.#context.createMediaStreamSource(new MediaStream([track]));
    node.connect(to);
    return node;
  }
}

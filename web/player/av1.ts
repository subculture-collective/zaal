// Which of a ladder's codecs this browser is given. See README.md#av1.

const AV1 = "av01";
/** The top AV1 rung, 720p60: main profile, level 4.0, 8 bits. */
const CODEC = "av01.0.08M.08";
const SIZE = { width: 1280, height: 720 };
/** How long the browser has to answer. The picture may be waiting for it. */
const ANSWER_MS = 300;

/**
 * Whether the browser decodes AV1 in hardware, by its own account. Every current browser but
 * Safari also decodes it in software, which costs a phone or an old laptop more in battery
 * and dropped frames than the smaller stream saves, so that counts as no. Firefox answers
 * WebCodecs' "prefer-hardware" with yes even where it has only software, so `powerEfficient`
 * is asked as well. No answer in time is a no.
 */
export function decodesAv1InHardware(engine: "webcodecs" | "mse"): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ANSWER_MS);
  });
  return Promise.race([ask(engine), late]).finally(() => clearTimeout(timer));
}

async function ask(engine: "webcodecs" | "mse"): Promise<boolean> {
  try {
    const { supported, smooth, powerEfficient } = await navigator.mediaCapabilities.decodingInfo({
      type: "media-source",
      video: {
        contentType: `video/mp4; codecs="${CODEC}"`,
        ...SIZE,
        bitrate: 2_200_000,
        framerate: 60,
      },
    });
    if (!supported || !smooth || !powerEfficient) return false;
    if (engine === "mse") return true;
    const answer = await VideoDecoder.isConfigSupported({
      codec: CODEC,
      codedWidth: SIZE.width,
      codedHeight: SIZE.height,
      hardwareAcceleration: "prefer-hardware",
    });
    return answer.supported === true;
  } catch {
    return false;
  }
}

/** A rendition, as either engine lists it. */
export interface Encoded {
  codec: string;
  height?: number;
  /** The streamer's own video, which no rung replaces. */
  source: boolean;
}

/**
 * The renditions to choose from: without AV1 in hardware, all but the AV1 ones; with it, the
 * AV1 rungs in place of the others of their size, which spend more bits on the same picture.
 * A stream that has nothing but AV1 keeps it, since the alternative is no picture.
 */
export function playable<T>(
  renditions: T[],
  describe: (rendition: T) => Encoded,
  av1: boolean,
): T[] {
  const isAv1 = (rendition: T) => describe(rendition).codec.startsWith(AV1);
  if (!av1) {
    const others = renditions.filter((rendition) => !isAv1(rendition));
    return others.length > 0 ? others : renditions;
  }
  const heights = new Set(renditions.filter(isAv1).map((rendition) => describe(rendition).height));
  return renditions.filter((rendition) => {
    const { height, source } = describe(rendition);
    return isAv1(rendition) || source || !heights.has(height);
  });
}

/**
 * The same while the browser may not have answered yet: undefined until it has. A stream
 * without AV1 does not depend on the answer, so it never waits for one.
 */
export function playableSoFar<T>(
  renditions: T[],
  describe: (rendition: T) => Encoded,
  answer: () => boolean | undefined,
): T[] | undefined {
  if (!renditions.some((rendition) => describe(rendition).codec.startsWith(AV1))) return renditions;
  const av1 = answer();
  return av1 === undefined ? undefined : playable(renditions, describe, av1);
}

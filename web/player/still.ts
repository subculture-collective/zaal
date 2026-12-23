/** Covers a picture with a copy of what it shows now. The caller removes the copy. */
export function freeze(picture: HTMLCanvasElement | HTMLVideoElement): HTMLCanvasElement {
  const still = document.createElement("canvas");
  const video = picture instanceof HTMLVideoElement;
  still.width = video ? picture.videoWidth : picture.width;
  still.height = video ? picture.videoHeight : picture.height;
  still.style.cssText = "position: absolute; inset: 0; width: 100%; height: 100%";
  still.getContext("2d")?.drawImage(picture, 0, 0);
  picture.after(still);
  return still;
}

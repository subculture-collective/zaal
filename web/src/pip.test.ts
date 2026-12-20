import assert from "node:assert/strict";
import { test } from "node:test";
import { type Picture, pipWay } from "./pip.ts";

const standard = { pictureInPictureEnabled: true };
const none = {};

const video: Picture = {
  tagName: "VIDEO",
  readyState: 4,
  videoWidth: 1280,
  requestPictureInPicture: () => {},
};
const canvas: Picture = { tagName: "CANVAS", width: 1280, captureStream: () => {} };
// An older iPhone's Safari: no standard API, only the presentation mode.
const webkit: Picture = {
  tagName: "VIDEO",
  readyState: 4,
  videoWidth: 1280,
  webkitSupportsPresentationMode: (mode) => mode === "picture-in-picture",
  webkitSetPresentationMode: () => {},
};

test("a loaded video and a drawn canvas float with the standard API", () => {
  assert.equal(pipWay(standard, video), "standard");
  assert.equal(pipWay(standard, canvas), "standard");
});

test("nothing on screen, or a browser without the API, floats nothing", () => {
  assert.equal(pipWay(standard, undefined), undefined);
  assert.equal(pipWay(none, video), undefined);
  assert.equal(pipWay({ pictureInPictureEnabled: false }, video), undefined);
  assert.equal(pipWay(none, canvas), undefined);
});

test("a video without a picture, or one that refuses to float, is not offered", () => {
  assert.equal(pipWay(standard, { ...video, readyState: 0 }), undefined);
  // Sound alone.
  assert.equal(pipWay(standard, { ...video, videoWidth: 0 }), undefined);
  assert.equal(pipWay(standard, { ...video, disablePictureInPicture: true }), undefined);
  assert.equal(pipWay(standard, { ...video, requestPictureInPicture: undefined }), undefined);
});

test("a canvas needs a first picture and capture", () => {
  assert.equal(pipWay(standard, { ...canvas, width: 16 }), undefined);
  assert.equal(pipWay(standard, { ...canvas, captureStream: undefined }), undefined);
});

test("WebKit's presentation mode serves a video where the standard API is missing", () => {
  assert.equal(pipWay(none, webkit), "webkit");
  assert.equal(pipWay(none, { ...webkit, webkitSupportsPresentationMode: () => false }), undefined);
  // It has no way to float a canvas.
  assert.equal(pipWay(none, { ...webkit, tagName: "CANVAS" }), undefined);
});

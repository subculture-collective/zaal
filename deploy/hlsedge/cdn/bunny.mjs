// A middleware script for a Bunny pull zone that serves Zaal's LL-HLS. README.md in the folder
// above has the zone's settings and the checks to make before viewers are sent there.
//
// Set HLS_EDGE_KEYS in the script's environment to what deploy/hlsedge/install.sh prints, and
// bundle the two files into the one Bunny takes:
//   npx esbuild deploy/hlsedge/cdn/bunny.mjs --bundle --format=esm \
//     --external:@bunny.net/edgescript-sdk* --external:node:* --outfile=bunny.bundle.mjs
import process from "node:process";
import * as BunnySDK from "@bunny.net/edgescript-sdk@0.13.0";
import { admit, forOrigin, importKeys } from "./token.mjs";

const keys = await importKeys(process.env.HLS_EDGE_KEYS ?? "");

BunnySDK.net.http
  // The URL is for local runs; a deployed script gets the pull zone's origin.
  .servePullZone({ url: process.env.HLS_EDGE_ORIGIN ?? "http://127.0.0.1:4474" })
  .onClientRequest(({ request }) => admit(request, keys))
  .onOriginRequest(({ request }) => forOrigin(request, process.env.HLS_ORIGIN_FOLDER ?? ""));

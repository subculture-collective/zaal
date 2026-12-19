// Legacy VOD links stay valid, but finished broadcasts now play on the watch page.
import { canonicalPath } from "./routes.ts";

location.replace(canonicalPath(new URL(`/${location.search}${location.hash}`, location.origin)));

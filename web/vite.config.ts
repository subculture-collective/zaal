import { fileURLToPath } from "node:url";
import { type Connect, defineConfig } from "vite";

// Cross-origin isolation gives the player SharedArrayBuffer, and with it a smaller
// audio buffer (spike S3). Whatever serves a page that embeds the player should
// send both headers.
const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// The account page calls the control plane on the same origin, as CrossOriginProtection in
// control/auth requires. CONTROL_URL is controld, `make control` by default.
const proxy = { "/api": process.env.CONTROL_URL || "http://127.0.0.1:4484" };

// `vite build` builds every page, not only index.html (deploy/web).
const pages = [
  "index",
  "account",
  "alerts",
  "category",
  "channel",
  "chat",
  "clip",
  "cliproom",
  "deck-overlay",
  "playlist",
  "compositor",
  "directory",
  "desk",
  "home",
  "following",
  "moderate",
  "evidence",
  "overlay",
  "goals",
  "prediction",
  "poll",
  "presentation",
  "search",
  "stage",
  "tag",
  "vod",
];
const input = Object.fromEntries(
  pages.map((page) => [page, fileURLToPath(new URL(`${page}.html`, import.meta.url))]),
);

// Mirror the public Home and player routes without changing the browser URL.
function appRoutes({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use((req, res, next) => {
    const { pathname, search, searchParams } = new URL(req.url ?? "/", "http://localhost");
    if (["/home.html", "/home", "/home/", "/about/"].includes(pathname)) {
      res.writeHead(308, { Location: (pathname === "/about/" ? "/about" : "/") + search });
      res.end();
      return;
    }
    if (pathname === "/" && !searchParams.has("broadcast")) req.url = `/home.html${search}`;
    next();
  });
}

// scripts/dev.sh passes the host and port on the command line.
export default defineConfig({
  // Caddy serves the product site separately in production.
  publicDir: "../site",
  plugins: [
    {
      name: "zaal-pages",
      configureServer(server) {
        appRoutes(server);
        server.middlewares.use((req, _res, next) => {
          const { pathname, search } = new URL(req.url ?? "/", "http://localhost");
          if (pathname === "/about") req.url = `/index.html${search}`;
          if (pathname === "/docs/" || pathname === "/viewer-guide/") {
            req.url = `${pathname}index.html${search}`;
          }
          next();
        });
      },
      configurePreviewServer: appRoutes,
    },
  ],
  // React pages use the automatic JSX runtime (React 19).
  oxc: { jsx: { runtime: "automatic" } },
  server: { host: "127.0.0.1", headers, proxy },
  preview: { host: "127.0.0.1", headers },
  build: { copyPublicDir: false, rollupOptions: { input } },
});

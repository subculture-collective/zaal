import { fileURLToPath } from "node:url";
import { type Connect, defineConfig } from "vite";
import { appPath, legacyPages } from "./src/routes.ts";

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

// Link previews need a full image address, which a page cannot work out for itself.
process.env.VITE_ORIGIN ||= "https://zaal.subcult.tv";

// `vite build` builds every page, not only index.html (deploy/web).
const pages = [
  "index",
  "alerts",
  "chat",
  "cliproom",
  "deck-overlay",
  "compositor",
  "evidence",
  "overlay",
  "goals",
  "prediction",
  "poll",
  "presentation",
  "stage",
  "vod",
];
const input = Object.fromEntries(
  pages.map((page) => [page, fileURLToPath(new URL(`${page}.html`, import.meta.url))]),
);

// Mirror the public Home and player routes without changing the browser URL.
function appRoutes({ middlewares }: { middlewares: Connect.Server }) {
  middlewares.use((req, res, next) => {
    const { pathname, search } = new URL(req.url ?? "/", "http://localhost");
    if (["/home.html", "/home", "/home/", "/about/"].includes(pathname)) {
      res.writeHead(308, { Location: (pathname === "/about/" ? "/about" : "/") + search });
      res.end();
      return;
    }
    const path = pathname.replace(/\/$/, "") || "/";
    if (appPath(path) || legacyPages.has(path)) req.url = `/${search}`;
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

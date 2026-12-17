import { readFileSync, unlinkSync } from "node:fs";

export default {
  plugins: [
    {
      name: "s7-egress",
      configurePreviewServer(server) {
        const origin = "http://127.0.0.1:" + server.config.preview.port;
        const file = process.env.S7_EGRESS_FILE;
        server.middlewares.use((req, res, next) => {
          if (req.url !== "/egress-token") return next();
          if (req.method !== "POST" || req.headers.origin !== origin || "http://" + req.headers.host !== origin) {
            return res.writeHead(403).end();
          }
          try {
            const token = readFileSync(file, "utf8");
            if (!token) return res.writeHead(404).end();
            unlinkSync(file);
            res.writeHead(200, { "Cache-Control": "no-store", "Content-Type": "text/plain" }).end(token);
          } catch {
            res.writeHead(404).end();
          }
        });
      },
    },
  ],
};

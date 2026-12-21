import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import handler from "./handler.ts";

const assets = new Map([["/", "index.html"], ["/app.js", "app.js"], ["/styles.css", "styles.css"]]);
const port = 4810;
createServer(async (req, res) => {
  if (!["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host ?? "")) return res.writeHead(403).end();
  const path = (req.url ?? "").split("?")[0]!;
  if (path === "/api/run") return handler(req, res);
  const file = assets.get(path);
  if (!file || req.method !== "GET") return res.writeHead(404).end();
  try {
    const data = await readFile(new URL("../../public/" + file, import.meta.url));
    res.writeHead(200, { "Content-Type": (file.endsWith("css") ? "text/css" : file.endsWith("js") ? "text/javascript" : "text/html") + "; charset=utf-8",
      "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'", "Cache-Control": "no-store" });
    res.end(data);
  } catch { res.writeHead(500).end(); }
}).listen(port, "127.0.0.1", () => console.log("Workforce dashboard http://127.0.0.1:4810"));

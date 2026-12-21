import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SourceRegistry } from "./sources.mjs";
import { PluginRegistry } from "./plugins.mjs";
import { createApi } from "./api.mjs";
import { initSettings, getSettings } from "./kernel/settings.mjs";
import { configureCaches } from "./kernel/mediacache.mjs";
import { setConcurrency } from "./kernel/segqueue.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PUBLIC_DIR = path.join(ROOT, "web");
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const registry = new SourceRegistry({
  builtinDir: path.join(HERE, "builtin"),
  userDir: path.join(ROOT, "data", "sources"),
  dataDir: path.join(ROOT, "data"),
});

const plugins = new PluginRegistry({
  dir: path.join(ROOT, "plugins"),
  dataDir: path.join(ROOT, "data"),
});

const api = createApi({ registry, plugins });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://" + (req.headers.host || "localhost"));
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return api(req, res, url);
  }
  // /plugin/<id>/* 必须在静态目录之前拦下来，否则会被当成文件 404。
  if (await plugins.handle(req, res, url)) return;
  return serveStatic(req, res, url);
});

async function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    return res.end();
  }
  const rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const target = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  let body, stat;
  try {
    stat = await fs.stat(target);
    body = await fs.readFile(target);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    return res.end("not found");
  }
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    "content-type": MIME[path.extname(target).toLowerCase()] || "application/octet-stream",
    "cache-control": "no-cache",
    etag,
    "last-modified": stat.mtime.toUTCString(),
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, headers);
  if (req.method === "HEAD") return res.end();
  res.end(body);
}

await initSettings(path.join(ROOT, "data"));
const bootSettings = getSettings();
configureCaches(bootSettings.network);
setConcurrency(bootSettings.network.segConcurrency);

await registry.scan();
const sources = registry.list();
console.log(`[drama-hub] 已加载 ${sources.length} 个源：` + sources.map((s) => `${s.name}(${s.tier})`).join(" · "));

await plugins.scan();
const pluginRows = plugins.list();
const pluginOk = pluginRows.filter((row) => row.loaded).length;
console.log(`[drama-hub] 已加载 ${pluginOk}/${pluginRows.length} 个插件：` + (pluginRows.map((row) => `${row.id}${row.loaded ? "" : "(失败)"}`).join(" · ") || "无"));

server.listen(PORT, HOST, () => {
  console.log(`[drama-hub] 聚合短剧已启动 http://${HOST}:${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close();
    for (const item of sources) registry.get(item.id)?.runtime?.dispose();
    process.exit(0);
  });
}

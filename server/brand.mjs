import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { request } from "./kernel/http.mjs";
import { imageCache } from "./kernel/mediacache.mjs";
import { detectImageType } from "./cover.mjs";
import { globalProxy } from "./sources.mjs";

/**
 * 片源图标（品牌 logo）代理。
 *
 * 图标地址写在源脚本的 meta.icon 里（GitHub 仓库 raw 地址），前端只请求本地
 * /api/brand?id=<sourceId>：后端首次从远端拉取后写入 data/brand-cache/ 持久缓存，
 * 之后内存 LRU → 磁盘缓存 → 远端依次命中，远端不可达时仍可用本地缓存。
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(HERE, "..", "data", "brand-cache");
const MAX_BYTES = 2 << 20;
const ALLOWED_HOSTS = new Set([
  "raw.githubusercontent.com",
  "github.com",
  "objects.githubusercontent.com",
]);
const inflight = new Map();

function isAllowed(url) {
  try {
    const parsed = new URL(String(url));
    return parsed.protocol === "https:" && ALLOWED_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

function cacheFile(id, iconUrl) {
  const hash = crypto.createHash("sha1").update(iconUrl).digest("hex").slice(0, 12);
  return path.join(CACHE_DIR, `${id}-${hash}.img`);
}

async function fetchRemote(iconUrl) {
  const proxy = globalProxy();
  let lastError = null;
  // 图标地址均为 GitHub：配了代理就统一只走代理，避免直连被黑洞卡满超时。
  for (const viaProxy of proxy ? [proxy] : [""]) {
    try {
      const res = await request(iconUrl, {
        headers: { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" },
        timeout: 15000,
        maxBytes: MAX_BYTES,
        proxy: viaProxy,
      });
      if (res.status >= 200 && res.status < 300) return res.body;
      lastError = new Error("HTTP " + res.status);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("图标下载失败");
}

async function loadRemote(iconUrl, file) {
  const buf = await fetchRemote(iconUrl);
  const contentType = detectImageType(buf);
  if (!contentType.startsWith("image/")) throw new Error("远程图标不是图片");
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    const tmp = file + ".tmp-" + process.pid;
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, file);
  } catch {
    // 落盘失败不影响本次返回，下次再尝试写缓存。
  }
  return { buf, contentType };
}

export async function handleBrand(req, res, url, registry) {
  const id = String(url.searchParams.get("id") || "").trim();
  const item = id ? registry.get(id) : null;
  const iconUrl = item && item.meta ? String(item.meta.icon || "") : "";
  if (!iconUrl) return send(res, 404, "该源没有图标");
  if (!isAllowed(iconUrl)) return send(res, 400, "图标地址不在允许范围内");

  const key = "brand:" + id + ":" + iconUrl;
  const cached = imageCache.get(key);
  if (cached) return sendImage(req, res, cached.buf, cached.contentType, "HIT");

  const file = cacheFile(id, iconUrl);
  try {
    const buf = await fs.readFile(file);
    const contentType = detectImageType(buf);
    if (contentType.startsWith("image/")) {
      imageCache.set(key, contentType, buf);
      return sendImage(req, res, buf, contentType, "DISK");
    }
  } catch {
    // 无磁盘缓存，继续走远端拉取。
  }

  let task = inflight.get(key);
  if (!task) {
    task = loadRemote(iconUrl, file)
      .then((result) => {
        imageCache.set(key, result.contentType, result.buf);
        return result;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, task);
  }
  try {
    const { buf, contentType } = await task;
    return sendImage(req, res, buf, contentType, "MISS");
  } catch (error) {
    return send(res, 502, "图标获取失败: " + String((error && error.message) || error));
  }
}

function sendImage(req, res, buf, contentType, cacheState) {
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": buf.length,
    "cache-control": "public, max-age=86400",
    "access-control-allow-origin": "*",
    "x-cache": cacheState,
  });
  if (req.method === "HEAD") return res.end();
  res.end(buf);
}

function send(res, status, message) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

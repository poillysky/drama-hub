/**
 * 黄果 AI 封面解密中转（插件形态，随 plugins/ 目录挂载即可生效，无需重建镜像）。
 *
 * 挂载：/plugin/cover-hgai/cover?u=<https://pic.bnghgs.cn/...>
 * 黄果 AI 现行封面 CDN 为 pic.bnghgs.cn，图片为 AES-128-CBC 全量加密，
 * key/iv 与宿主 server/cover.mjs 保持一致。
 *
 * 封面 URL 自带短时 auth_key（每次列表请求都会换），缓存键按「主机 + 路径」归一，
 * 避免同一张图因为签名不同重复下载解密。
 */

const AES_KEY = "f5d965df75336270";
const AES_IV = "97b60394abc2fbe1";
const ALLOWED_SUFFIX = ".bnghgs.cn";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const MAX_BYTES = 8 * 1024 * 1024;
const CACHE_MAX_BYTES = 32 * 1024 * 1024;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

const cache = new Map();
let cacheBytes = 0;

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    cacheBytes -= hit.bytes;
    return null;
  }
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key, buf, type) {
  if (!buf.length || buf.length > CACHE_MAX_BYTES) return;
  const old = cache.get(key);
  if (old) {
    cache.delete(key);
    cacheBytes -= old.bytes;
  }
  while (cache.size > 0 && cacheBytes + buf.length > CACHE_MAX_BYTES) {
    const oldest = cache.keys().next().value;
    const evicted = cache.get(oldest);
    cache.delete(oldest);
    cacheBytes -= evicted.bytes;
  }
  cache.set(key, { buf, type, bytes: buf.length, at: Date.now() });
  cacheBytes += buf.length;
}

let keyPromise = null;
function decryptKey() {
  if (!keyPromise) {
    keyPromise = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(AES_KEY),
      { name: "AES-CBC" },
      false,
      ["decrypt"]
    );
  }
  return keyPromise;
}

async function decryptAes(buffer) {
  const key = await decryptKey();
  const out = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: new TextEncoder().encode(AES_IV) },
    key,
    buffer
  );
  return new Uint8Array(out);
}

function detectImageType(buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (
    buffer.length > 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) return "image/png";
  if (buffer.length > 6 && String.fromCharCode(buffer[0], buffer[1], buffer[2]) === "GIF") return "image/gif";
  if (buffer.length > 12 && String.fromCharCode(buffer[8], buffer[9], buffer[10], buffer[11]) === "WEBP") return "image/webp";
  return "application/octet-stream";
}

function imageResponse(buf, type, cacheState, method) {
  const headers = {
    "content-type": type,
    "content-length": String(buf.length),
    "cache-control": "public, max-age=86400",
    "access-control-allow-origin": "*",
    "x-cache": cacheState,
  };
  return new Response(method === "HEAD" ? null : buf, { status: 200, headers });
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/cover") return json(404, { error: "not found" });

    const target = url.searchParams.get("u") || "";
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return json(400, { error: "invalid url" });
    }
    if (parsed.protocol !== "https:" || !parsed.hostname.endsWith(ALLOWED_SUFFIX)) {
      return json(403, { error: "host not allowed" });
    }

    const cacheKey = parsed.hostname + parsed.pathname;
    const hit = cacheGet(cacheKey);
    if (hit) return imageResponse(hit.buf, hit.type, "HIT", request.method);

    let upstream;
    try {
      upstream = await fetch(target, {
        headers: {
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          "User-Agent": UA,
          Referer: "https://huangguoai.io/",
        },
      });
    } catch (error) {
      return json(502, { error: "fetch failed: " + String(error.message || error) });
    }
    if (!upstream.ok) return json(502, { error: "upstream HTTP " + upstream.status });

    const raw = new Uint8Array(await upstream.arrayBuffer());
    if (!raw.length || raw.length > MAX_BYTES) return json(502, { error: "invalid cover size" });

    let image;
    try {
      image = await decryptAes(raw);
    } catch (error) {
      return json(502, { error: "decrypt failed: " + String(error.message || error) });
    }

    const type = detectImageType(image);
    cacheSet(cacheKey, image, type);
    return imageResponse(image, type, "MISS", request.method);
  },
};

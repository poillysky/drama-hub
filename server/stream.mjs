import http from "node:http";
import https from "node:https";
import { readToken } from "./kernel/token.mjs";
import { rewritePlaylist, baseUrlOf } from "./kernel/playlist.mjs";
import { proxyAgentFor } from "./kernel/proxy.mjs";
import { fail } from "./kernel/errors.mjs";
import { stripAdGroups, collectSegmentTargets, isVodPlaylist } from "./kernel/m3u8ad.mjs";
import { segmentCache, isCacheableSegment } from "./kernel/mediacache.mjs";
import { prefetchSegments, fetchThroughCache } from "./kernel/segqueue.mjs";
import { getSettings } from "./kernel/settings.mjs";

/**
 * 播放代理：令牌鉴权 + 主机白名单 + Range 透传 + m3u8 重写。
 *
 * 主机白名单的意义：令牌只对签发时那一个（或清单里新出现的那几个）主机有效，
 * 客户端不能拿令牌把后端当成任意 URL 的代理。
 *
 * 另外三件事都在这里：
 * - 清单：三层广告过滤 + 分片预热；
 * - 分片：LRU 缓存 + 信号量调度（见 kernel/segqueue.mjs）；
 * - 其余媒体：直接 pipe 透传，不做缓冲。
 */

const PASS_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "last-modified",
  "etag",
  "cache-control",
];
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;
const MAX_SEGMENT_BYTES = 8 * 1024 * 1024;

function open(target, { method, headers, timeoutMs, proxy }) {
  const parsed = new URL(target);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw fail("BAD_URL", "仅支持 http/https");
  }
  const lib = parsed.protocol === "https:" ? https : http;
  const options = { method, headers, timeout: timeoutMs };
  // http / https 目标都经隧道出站（SOCKS5 与 HTTP 代理共用一套 Agent）。
  if (proxy) options.agent = proxyAgentFor(proxy, parsed.protocol);
  return new Promise((resolve, reject) => {
    const req = lib.request(parsed, options, resolve);
    req.on("timeout", () => req.destroy(fail("TIMEOUT", "上游超时")));
    req.on("error", reject);
    req.end();
  });
}

async function openFollow(target, { method, headers, timeoutMs, proxy, allowRedirectHost, redirects = 3 }) {
  let current = target;
  for (let index = 0; index <= redirects; index += 1) {
    const res = await open(current, { method, headers, timeoutMs, proxy });
    const location = res.headers.location;
    const isRedirect = REDIRECT_STATUS.has(res.statusCode) && location;
    if (!isRedirect) return { res, finalUrl: current };
    res.resume();
    if (index === redirects) throw fail("UPSTREAM", "上游重定向次数过多");
    current = new URL(location, current).toString();
    // 302 是上游自己给出的跳转，来源可信；把新主机并入令牌，避免播放器再取分片时被拒。
    allowRedirectHost(new URL(current).hostname);
  }
  throw fail("UPSTREAM", "上游重定向次数过多");
}

/** 整段读入内存（分片缓存与预热用）。 */
async function readAll(stream, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error("超过单片体积上限");
      error.tooBig = true;
      throw error;
    }
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function handleStream(req, res, url) {
  const tokenKey = url.searchParams.get("t") || "";
  const target = url.searchParams.get("u") || "";
  const token = readToken(tokenKey);
  if (!token) return send(res, 403, "播放令牌无效或已过期");
  if (!/^https?:\/\//i.test(target)) return send(res, 400, "缺少播放地址");

  const allowHost = (host) => {
    if (!Array.isArray(token.hosts)) token.hosts = [];
    if (token.url) {
      try {
        const rootHost = new URL(token.url).hostname;
        if (!token.hosts.includes(rootHost)) token.hosts.push(rootHost);
      } catch {}
    }
    return token.hosts.includes(host);
  };

  let host;
  try {
    host = new URL(target).hostname;
  } catch {
    return send(res, 400, "播放地址无效");
  }
  if (!allowHost(host)) return send(res, 403, "该播放地址不在令牌授权范围内");

  const settings = getSettings();
  const upstreamHeaders = {
    "User-Agent": token.userAgent || "Mozilla/5.0",
    Accept: "*/*",
    "Accept-Encoding": "identity",
  };
  if (token.referer) upstreamHeaders.Referer = token.referer;
  if (token.cookie) upstreamHeaders.Cookie = token.cookie;
  if (token.cdnHeaders) Object.assign(upstreamHeaders, token.cdnHeaders);
  // 清单必须整份拿到才能重写，不能带 Range；媒体文件才透传。
  const wantsRange = Boolean(req.headers.range) && !/\.m3u8(\?|$)/i.test(target);
  if (wantsRange) upstreamHeaders.Range = String(req.headers.range);

  const proxy = token.proxy || "";
  const openOptions = {
    method: req.method === "HEAD" ? "HEAD" : "GET",
    headers: upstreamHeaders,
    timeoutMs: 30000,
    proxy,
    allowRedirectHost: (redirectHost) => {
      if (!token.hosts.includes(redirectHost)) token.hosts.push(redirectHost);
    },
  };

  // 分片命中缓存：不走上游，直接吐（Range 请求不碰缓存，避免与上游语义冲突）
  const cacheable = req.method === "GET" && !wantsRange;
  if (cacheable && isCacheableSegment(target, "")) {
    const hit = segmentCache.get(target);
    if (hit) return serveCached(res, hit, target);
    // 播放 miss 与预热共用信号量与同 URL 合并，避免绕过 segConcurrency 并发打上游。
    await fetchThroughCache(target, () => loadSegmentBuffer(target, openOptions));
    const loaded = segmentCache.get(target);
    if (loaded) return serveCached(res, loaded, target);
  }

  let result;
  try {
    result = await openFollow(target, openOptions);
  } catch (error) {
    return send(res, 502, "上游播放地址不可用: " + String(error.message || error));
  }

  const { res: upstream, finalUrl } = result;
  const contentType = String(upstream.headers["content-type"] || "");
  const looksPlaylist =
    contentType.includes("mpegurl") ||
    contentType.includes("mpegURL") ||
    /\.m3u8(\?|$)/i.test(finalUrl);

  if (looksPlaylist) {
    return servePlaylist(req, res, { upstream, finalUrl, token, tokenKey, settings });
  }

  if (cacheable && isCacheableSegment(target, contentType)) {
    return serveSegmentWithCache(req, res, { upstream, target, contentType });
  }

  return pipeMedia(req, res, upstream, target);
}

/* ---------------- 清单 ---------------- */

async function servePlaylist(req, res, { upstream, finalUrl, token, tokenKey, settings }) {
  let raw;
  try {
    raw = (await readAll(upstream, MAX_PLAYLIST_BYTES)).toString("utf8");
  } catch (error) {
    if (error && error.tooBig) return send(res, 502, "播放清单超过 4MB");
    return send(res, 502, "读取上游清单失败: " + String(error.message || error));
  }

  const filtered = settings.playback.adFilter ? stripAdGroups(raw) : raw;
  const base = baseUrlOf(req);
  const rewritten = rewritePlaylist(filtered, finalUrl, (absolute) => {
    let childHost;
    try {
      childHost = new URL(absolute).hostname;
    } catch {
      return absolute;
    }
    if (!token.hosts.includes(childHost)) token.hosts.push(childHost);
    return `${base}/api/stream?t=${tokenKey}&u=${encodeURIComponent(absolute)}`;
  });

  res.writeHead(200, {
    "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
  });
  res.end(rewritten);

  // 响应先回，再后台蓄水：预热失败不影响播放
  if (settings.playback.prefetch && isVodPlaylist(filtered)) {
    const count = Math.max(0, Number(settings.playback.prefetchCount) || 0);
    if (count > 0) {
      const targets = collectSegmentTargets(filtered, finalUrl, count);
      const loader = async (segment) => {
        const opened = await openFollow(segment, {
          method: "GET",
          headers: upstreamHeadersOf(token),
          timeoutMs: 20000,
          proxy: token.proxy || "",
          allowRedirectHost: () => {},
        });
        if (opened.res.statusCode !== 200) {
          opened.res.resume();
          return null;
        }
        const rawType = String(opened.res.headers["content-type"] || "video/mp2t");
        if (/mpegurl/i.test(rawType)) {
          opened.res.resume();
          return null;
        }
        const buf = await readAll(opened.res, MAX_SEGMENT_BYTES);
        return { contentType: normalizeMediaType(segment, rawType), buf };
      };
      prefetchSegments(targets, loader).catch(() => {});
    }
  }
}

function upstreamHeadersOf(token) {
  const headers = {
    "User-Agent": token.userAgent || "Mozilla/5.0",
    Accept: "*/*",
    "Accept-Encoding": "identity",
  };
  if (token.referer) headers.Referer = token.referer;
  if (token.cookie) headers.Cookie = token.cookie;
  if (token.cdnHeaders) Object.assign(headers, token.cdnHeaders);
  return headers;
}

/* ---------------- 媒体 ---------------- */

/** 供队列/缓存统一入口：整片读入内存（<=8MB），失败返回 null 交给普通流式路径兜底。 */
async function loadSegmentBuffer(target, openOptions) {
  const opened = await openFollow(target, openOptions);
  const status = opened.res.statusCode || 502;
  if (status !== 200) {
    opened.res.resume();
    return null;
  }
  const rawType = String(opened.res.headers["content-type"] || "");
  if (/mpegurl/i.test(rawType)) {
    opened.res.resume();
    return null;
  }
  const declared = Number(opened.res.headers["content-length"] || 0);
  if (declared > MAX_SEGMENT_BYTES) {
    opened.res.resume();
    return null;
  }
  let buf;
  try {
    buf = await readAll(opened.res, MAX_SEGMENT_BYTES);
  } catch {
    try { opened.res.destroy(); } catch {}
    return null;
  }
  if (!buf.length) return null;
  return { contentType: normalizeMediaType(target, rawType || "video/mp2t"), buf };
}

function serveCached(res, hit, target) {
  res.writeHead(200, {
    "content-type": normalizeMediaType(target, hit.contentType || "video/mp2t"),
    "content-length": hit.bytes,
    "accept-ranges": "bytes",
    "access-control-allow-origin": "*",
    "cache-control": "private, max-age=300",
  });
  res.end(hit.buf);
}

/**
 * 分片：边收边缓存。
 *
 * 已知 content-length 超过单片上限时直接透传，不进内存；
 * 未知长度时最多缓冲到上限，超了就把已缓冲部分冲出去再 pipe 剩余。
 */
async function serveSegmentWithCache(req, res, { upstream, target, contentType }) {
  const status = upstream.statusCode || 502;
  if (status !== 200) return pipeMedia(req, res, upstream, target);

  const declared = Number(upstream.headers["content-length"] || 0);
  if (declared > MAX_SEGMENT_BYTES) return pipeMedia(req, res, upstream, target);

  const chunks = [];
  let size = 0;
  let overflow = false;
  try {
    for await (const chunk of upstream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (!overflow) {
        size += buf.length;
        if (size > MAX_SEGMENT_BYTES) {
          overflow = true;
          res.writeHead(status, mediaHeaders(upstream, target));
          for (const kept of chunks) res.write(kept);
          chunks.length = 0;
        } else {
          chunks.push(buf);
          continue;
        }
      }
      res.write(buf);
    }
  } catch {
    res.destroy();
    return;
  }

  if (!overflow) {
    const body = Buffer.concat(chunks);
    const type = normalizeMediaType(target, contentType || "video/mp2t");
    segmentCache.set(target, type, body);
    res.writeHead(status, {
      ...mediaHeaders(upstream, target),
      "content-length": body.length,
    });
    return res.end(body);
  }
  res.end();
}

function mediaHeaders(upstream, target) {
  const headers = { "access-control-allow-origin": "*" };
  for (const key of PASS_HEADERS) {
    if (upstream.headers[key] != null) headers[key] = upstream.headers[key];
  }
  if (target) headers["content-type"] = normalizeMediaType(target, headers["content-type"]);
  return headers;
}

/**
 * 上游 CDN 常把 .ts 标成 text/vnd.trolltech.linguist（系统 MIME 误判）或 text/plain。
 * 播放器虽按字节解析，但 Safari 会因此拒绝 MSE，统一按后缀纠正。
 */
function normalizeMediaType(target, contentType) {
  let pathname = "";
  try {
    pathname = new URL(target).pathname;
  } catch {
    pathname = String(target).split("?")[0];
  }
  if (/\.ts$/i.test(pathname)) return "video/mp2t";
  if (/\.(m4s|mp4)$/i.test(pathname)) return "video/mp4";
  if (/\.aac$/i.test(pathname)) return "audio/aac";
  if (/\.key$/i.test(pathname)) return "application/octet-stream";
  return contentType || "application/octet-stream";
}

function pipeMedia(req, res, upstream, target) {
  res.writeHead(upstream.statusCode || 502, mediaHeaders(upstream, target));
  if (req.method === "HEAD") {
    upstream.resume();
    return res.end();
  }
  upstream.pipe(res);
  upstream.on("error", () => res.destroy());
  res.on("close", () => upstream.destroy());
}

function send(res, status, message) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

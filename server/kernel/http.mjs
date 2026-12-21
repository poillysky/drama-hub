import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";
import { fail } from "./errors.mjs";
import { proxyAgentFor } from "./proxy.mjs";

/**
 * 源站抓取层。
 *
 * 为什么不用 Node 原生 fetch：源站基本都是普通 JSON / HTML 接口，keep-alive 连接池
 * 又快又省；而原生 fetch（undici）在长连接复用和高并发下更容易被上游限速。
 * 需要走代理时用 proxy.mjs 的隧道 Agent（http / https / socks5 都支持）。
 */

const agents = {
  "http:": new http.Agent({ keepAlive: true, maxSockets: 24 }),
  "https:": new https.Agent({ keepAlive: true, maxSockets: 24 }),
};

// 少数源站证书过期（黄豆备用线 xqjurgek.top），只用来取剧集数据、不接受登录凭证，
// 调用方必须显式传 insecure: true 才放行。
const looseAgents = {
  "http:": agents["http:"],
  "https:": new https.Agent({ keepAlive: true, maxSockets: 24, rejectUnauthorized: false }),
};

export const UA =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";

/**
 * GET/POST 一个地址：自动跟随 3 次重定向、解 gzip/deflate/br、限制体积。
 * 返回 { status, headers, body: Buffer, text(), json() }。
 * 传 proxy（http / https / socks5）则经隧道 Agent 出站，否则用本地 keep-alive 连接池直连。
 */
export function request(url, options = {}) {
  const {
    method = "GET",
    headers = {},
    timeout = 15000,
    maxBytes = 8 << 20,
    redirects = 3,
    body,
    insecure = false,
    proxy = "",
  } = options;

  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return reject(fail("BAD_URL", "无效地址"));
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return reject(fail("BAD_URL", "仅支持 http/https"));
    }

    const lib = target.protocol === "http:" ? http : https;
    const req = lib.request(
      target,
      {
        method,
        headers: { "User-Agent": UA, "Accept-Encoding": "gzip, deflate, br", ...headers },
        agent: proxy
          ? proxyAgentFor(proxy, target.protocol, insecure)
          : (insecure ? looseAgents : agents)[target.protocol],
        timeout,
      },
      (res) => {
        const location = res.headers.location;
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && location && redirects > 0) {
          res.resume();
          let next;
          try {
            next = new URL(location, target).toString();
          } catch {
            return reject(fail("UPSTREAM", "重定向地址无效"));
          }
          return resolve(request(next, { ...options, redirects: redirects - 1 }));
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            req.destroy(fail("TOO_BIG", "响应超过大小限制"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          let buffer = Buffer.concat(chunks);
          const encoding = String(res.headers["content-encoding"] || "").toLowerCase();
          try {
            if (encoding.includes("gzip")) buffer = zlib.gunzipSync(buffer);
            else if (encoding.includes("deflate")) buffer = zlib.inflateSync(buffer);
            else if (encoding.includes("br")) buffer = zlib.brotliDecompressSync(buffer);
          } catch {
            /* 解压失败就用原始字节 */
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            url: target.toString(),
            body: buffer,
            text: () => buffer.toString("utf8"),
            json: () => JSON.parse(buffer.toString("utf8")),
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(fail("TIMEOUT", "请求超时")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/** 有代理走代理，没代理走直连。两者共用同一套重定向 / 解压 / 限流逻辑。 */
export function requestVia(url, options = {}, proxyUrl = "") {
  return request(url, proxyUrl ? { ...options, proxy: proxyUrl } : options);
}

/** GET JSON：非 2xx 或不是 JSON 都抛错，调用方决定怎么兜底。 */
export async function getJSON(url, options = {}) {
  const res = await request(url, {
    ...options,
    headers: { Accept: "application/json, text/plain, */*", ...(options.headers || {}) },
  });
  if (res.status < 200 || res.status >= 300) throw fail("UPSTREAM", `源站返回 ${res.status}`);
  try {
    return JSON.parse(res.text());
  } catch {
    throw fail("UPSTREAM", "源站返回的不是 JSON");
  }
}

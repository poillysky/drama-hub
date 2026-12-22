import crypto from "node:crypto";
import { request } from "./kernel/http.mjs";
import { fail } from "./kernel/errors.mjs";
import { imageCache } from "./kernel/mediacache.mjs";
import { globalProxy } from "./sources.mjs";

/**
 * 封面解密代理。
 *
 * 两个黄果站点的封面都不是能直接给 <img> 的裸图：
 * - huangguoai.com：AES-128-CBC 全量加密（key/iv 固定）；
 * - huangguo.com：只把前 100 字节与固定串做 XOR，后面的字节原样。
 * 这里按主机选择对应解谜方式，解完原样输出图片。
 * 只对白名单主机生效，避免被当成任意 URL 代理。
 */

const AES_HOSTS = new Set([
  "pic.fisawck.cn",
  "pic.tuafjz.cn",
  "expose.eisees.com",
  "pic.tkzdds.cn",
  "pic.wirqed.cn",
  "pic.drleao.cn",
  "pic.hfdqcn.cn",
  "pic.biacea.cn",
]);
// 黄果 / 野果的封面 CDN 会换子域名，按后缀放行，避免域名轮换后封面全部变成密文。
const AES_HOST_SUFFIXES = [".hfdqcn.cn", ".biacea.cn"];
const XOR_HOSTS = new Set(["zzzznnn.lkkwip.cn"]);

const MEDIA_KEY = Buffer.from("f5d965df75336270", "utf8");
const MEDIA_IV = Buffer.from("97b60394abc2fbe1", "utf8");
const XOR_KEY = Buffer.from("2019ysapp7527", "utf8");
const XOR_PREFIX = 100;
const MAX_BYTES = 8 << 20;
const PRIVATE_CODE = String(process.env.PRIVATE_ACCESS_CODE || "");

/**
 * 封面访问签名：配置了私密区访问码时，后端在改写封面地址时附带 k 参数，
 * 避免 /api/cover 被没有访问码的客户端直接当作解密封面代理使用。
 * 签名只依赖 URL 与访问码，无状态、不占内存。
 */
export function signCover(url) {
  if (!PRIVATE_CODE) return "";
  return crypto.createHmac("sha256", PRIVATE_CODE).update(String(url)).digest("hex").slice(0, 32);
}

function verifyCover(url, given) {
  if (!PRIVATE_CODE) return true;
  const expected = Buffer.from(signCover(url));
  const actual = Buffer.from(String(given || ""));
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function isEncryptedCover(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname;
    if (AES_HOSTS.has(host) || XOR_HOSTS.has(host)) return true;
    return AES_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

export function detectImageType(buffer) {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length > 6 && buffer.subarray(0, 3).toString("ascii") === "GIF") return "image/gif";
  if (buffer.length > 12 && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "application/octet-stream";
}

function decryptAes(buffer) {
  if (!buffer.length || buffer.length % 16 !== 0) throw fail("UPSTREAM", "封面数据长度异常");
  const decipher = crypto.createDecipheriv("aes-128-cbc", MEDIA_KEY, MEDIA_IV);
  return Buffer.concat([decipher.update(buffer), decipher.final()]);
}

function decryptXor(buffer) {
  if (!buffer.length) throw fail("UPSTREAM", "封面数据为空");
  const out = Buffer.from(buffer);
  const size = Math.min(XOR_PREFIX, out.length);
  for (let i = 0; i < size; i++) out[i] ^= XOR_KEY[i % XOR_KEY.length];
  return out;
}

function hostOf(url) {
  return new URL(String(url)).hostname;
}

export async function handleCover(req, res, url) {
  const source = url.searchParams.get("u") || "";
  if (!verifyCover(source, url.searchParams.get("k"))) return send(res, 401, "封面访问未授权");
  if (!isEncryptedCover(source)) return send(res, 403, "封面地址不在允许范围内");

  const cached = imageCache.get(source);
  if (cached) {
    res.writeHead(200, {
      "content-type": cached.contentType,
      "content-length": cached.bytes,
      "cache-control": "public, max-age=86400",
      "access-control-allow-origin": "*",
      "x-cache": "HIT",
    });
    return req.method === "HEAD" ? res.end() : res.end(cached.buf);
  }

  const host = hostOf(source);
  const isXor = XOR_HOSTS.has(host);

  let upstream;
  try {
    upstream = await request(source, {
      headers: {
        Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        Referer: isXor ? "https://huangguo.com/" : "https://huangguoai.com/",
      },
      timeout: 15000,
      maxBytes: MAX_BYTES,
      // 封面也跟随全局代理设置（总开关关闭时 globalProxy() 返回空串即直连）。
      proxy: globalProxy(),
    });
  } catch (error) {
    return send(res, 502, "封面获取失败: " + String(error.message || error));
  }
  if (upstream.status < 200 || upstream.status >= 300) {
    return send(res, 502, "封面获取失败: HTTP " + upstream.status);
  }

  let image;
  try {
    image = isXor ? decryptXor(upstream.body) : decryptAes(upstream.body);
  } catch (error) {
    return send(res, 502, "封面解密失败: " + String(error.message || error));
  }

  const contentType = detectImageType(image);
  imageCache.set(source, contentType, image);

  res.writeHead(200, {
    "content-type": contentType,
    "content-length": image.length,
    "cache-control": "public, max-age=86400",
    "access-control-allow-origin": "*",
    "x-cache": "MISS",
  });
  if (req.method === "HEAD") return res.end();
  res.end(image);
}

function send(res, status, message) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(message);
}

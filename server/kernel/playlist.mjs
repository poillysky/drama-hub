/**
 * 重写 m3u8：普通 URI 行和 #EXT-X-KEY / #EXT-X-MAP 的 URI="..." 全部换成后端代理地址。
 * wrap(absoluteUrl) 由调用方决定（要带上自己的令牌）。
 */
export function rewritePlaylist(text, baseUrl, wrap) {
  const resolve = (raw) => {
    try {
      return new URL(raw, baseUrl).toString();
    } catch {
      return "";
    }
  };
  return text
    .replace(/(URI=")([^"]+)(")/g, (match, head, uri, tail) => {
      const target = resolve(uri);
      return target ? head + wrap(target) + tail : match;
    })
    .replace(/^(?!#)(.+)$/gm, (line) => {
      const uri = line.trim();
      if (!uri) return line;
      const target = resolve(uri);
      return target ? wrap(target) : line;
    });
}

/**
 * 回给播放器的绝对地址前缀。
 * 不能按 host 猜协议：很多人用 http://公网IP:8080 直连，猜成 https 后播放器会去敲
 * 一个根本没开 TLS 的端口，表现就是清单加载不出来、黑屏。
 * 优先取反代透传的 x-forwarded-proto。
 */
export function baseUrlOf(req) {
  const host = String(req.headers.host || "");
  const only = host.split(":")[0].toLowerCase();
  const isPrivate = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(only);
  const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const protocol = forwarded === "https" || forwarded === "http"
    ? forwarded
    : (req.socket && req.socket.encrypted ? "https" : (isPrivate ? "http" : "http"));
  return `${protocol}://${host}`;
}

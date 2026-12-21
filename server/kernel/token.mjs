import crypto from "node:crypto";

/**
 * 播放令牌。
 *
 * 播放地址不能直接给客户端：剧果这类源的分片要靠 Set-Cookie 的 CloudFront 签名，
 * 播放器带不上，只能由后端持有并代为请求。
 * 令牌绑会话、10 分钟过期，避免把后端变成开放代理。
 */
const tokens = new Map();
const TOKEN_TTL = 10 * 60 * 1000;

export function issueToken(payload, ttl = TOKEN_TTL) {
  const token = crypto.randomBytes(16).toString("hex");
  tokens.set(token, { ...payload, expires: Date.now() + ttl });
  return token;
}

/** 返回的是活对象：改写 m3u8 时把新出现的主机追加进 hosts，同令牌逐层继承。 */
export function readToken(token) {
  const hit = tokens.get(token);
  if (!hit) return null;
  if (hit.expires < Date.now()) {
    tokens.delete(token);
    return null;
  }
  return hit;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, value] of tokens) if (value.expires < now) tokens.delete(key);
}, 60 * 1000).unref();

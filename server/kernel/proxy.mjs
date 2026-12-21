import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

/**
 * 出站代理 Agent。
 *
 * 支持 http / https 代理（CONNECT 隧道 + Basic 认证）与 socks5 / socks5h（自实现握手），
 * 对 http 与 https 目标都能用：https 目标在隧道上再做 TLS，http 目标直接用隧道裸连接。
 * 场景：源站 CDN / API 在部分网络下被重置，需经代理回源。
 */

const AGENT_CACHE_LIMIT = 32;
const agents = new Map();

function parseProxy(proxyUrl) {
  const proxy = new URL(String(proxyUrl));
  const protocol = proxy.protocol.replace(":", "").toLowerCase();
  const kind = protocol.startsWith("socks") ? "socks" : "http";
  const defaultPort = kind === "socks" ? 1080 : protocol === "https" ? 443 : 80;
  return {
    kind,
    protocol,
    host: proxy.hostname,
    port: Number(proxy.port) || defaultPort,
    username: proxy.username ? decodeURIComponent(proxy.username) : "",
    password: proxy.password ? decodeURIComponent(proxy.password) : "",
  };
}

/* ---------------- HTTP 代理（CONNECT） ---------------- */

function connectHttpTunnel(proxyUrl, target, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proxy = parseProxy(proxyUrl);
    const authority = target.hostname + ":" + target.port;
    const headers = { Host: authority };
    if (proxy.username) {
      const auth = proxy.username + ":" + proxy.password;
      headers["Proxy-Authorization"] = "Basic " + Buffer.from(auth).toString("base64");
    }
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: "CONNECT",
      path: authority,
      headers: headers,
      timeout: timeoutMs,
    });
    req.on("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error("代理拒绝连接: HTTP " + res.statusCode));
        return;
      }
      resolve(socket);
    });
    req.on("timeout", () => req.destroy(new Error("代理连接超时")));
    req.on("error", reject);
    req.end();
  });
}

/* ---------------- SOCKS5 代理 ---------------- */

// 最小 SOCKS5 实现：只做 CONNECT，域名交给代理解析（等价 socks5h），
// 这样被污染的 DNS 也能正常出站。
function connectSocks5(proxyUrl, target, timeoutMs) {
  return new Promise((resolve, reject) => {
    const proxy = parseProxy(proxyUrl);
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let stage = "greeting";
    let buffered = Buffer.alloc(0);
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener("data", onData);
      if (error) {
        socket.destroy();
        reject(error);
      } else {
        socket.removeListener("error", finish);
        resolve(socket);
      }
    };
    const timer = setTimeout(() => finish(new Error("代理连接超时")), timeoutMs);
    timer.unref?.();
    socket.on("error", finish);

    socket.once("connect", () => {
      const methods = proxy.username ? [0x00, 0x02] : [0x00];
      socket.write(Buffer.from([0x05, methods.length, ...methods]));
    });

    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (stage === "greeting") {
        if (buffered.length < 2) return;
        const [version, method] = buffered;
        buffered = buffered.subarray(2);
        if (version !== 0x05) return finish(new Error("SOCKS5 版本不匹配"));
        if (method === 0x02) {
          if (!proxy.username) return finish(new Error("SOCKS5 代理要求认证"));
          const user = Buffer.from(proxy.username);
          const pass = Buffer.from(proxy.password);
          socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
          stage = "auth";
          return;
        }
        if (method !== 0x00) return finish(new Error("SOCKS5 代理不接受当前认证方式"));
        sendConnect();
        return;
      }
      if (stage === "auth") {
        if (buffered.length < 2) return;
        const status = buffered[1];
        buffered = buffered.subarray(2);
        if (status !== 0x00) return finish(new Error("SOCKS5 认证失败"));
        sendConnect();
        return;
      }
      // stage === "connect"
      if (buffered.length < 5) return;
      const reply = buffered[1];
      if (reply !== 0x00) return finish(new Error("SOCKS5 连接失败: code " + reply));
      const atyp = buffered[3];
      let need = 0;
      if (atyp === 0x01) need = 4 + 2;
      else if (atyp === 0x04) need = 16 + 2;
      else if (atyp === 0x03) need = buffered[4] + 1 + 2;
      else return finish(new Error("SOCKS5 返回未知地址类型"));
      if (buffered.length < 4 + need) return;
      finish();
    };
    socket.on("data", onData);

    function sendConnect() {
      const host = String(target.hostname);
      const port = Number(target.port) || 443;
      const head = [0x05, 0x01, 0x00];
      let addr;
      if (net.isIP(host) === 4) {
        addr = Buffer.from([0x01, ...host.split(".").map(Number)]);
      } else if (net.isIP(host) === 6) {
        const expanded = expandIpv6(host);
        addr = Buffer.concat([Buffer.from([0x04]), expanded]);
      } else {
        const name = Buffer.from(host);
        addr = Buffer.concat([Buffer.from([0x03, name.length]), name]);
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port);
      socket.write(Buffer.concat([Buffer.from(head), addr, portBuf]));
      stage = "connect";
    }
  });
}

function expandIpv6(host) {
  const [left, right] = host.split("::");
  const leftParts = left ? left.split(":") : [];
  const rightParts = right ? right.split(":") : [];
  const fill = new Array(8 - leftParts.length - rightParts.length).fill("0");
  const parts = [...leftParts, ...fill, ...rightParts];
  const buffer = Buffer.alloc(16);
  parts.forEach((part, index) => buffer.writeUInt16BE(parseInt(part || "0", 16), index * 2));
  return buffer;
}

function tunnelSocket(proxyUrl, target, timeoutMs) {
  const proxy = parseProxy(proxyUrl);
  return proxy.kind === "socks"
    ? connectSocks5(proxyUrl, target, timeoutMs)
    : connectHttpTunnel(proxyUrl, target, timeoutMs);
}

/* ---------------- Agent ---------------- */

class TunnelHttpsAgent extends https.Agent {
  constructor(proxyUrl, insecure = false) {
    super({ keepAlive: true, maxSockets: 16, rejectUnauthorized: !insecure });
    this.proxyUrl = proxyUrl;
    this.insecure = insecure;
  }

  createConnection(options, callback) {
    const target = { hostname: options.host, port: options.port || 443 };
    tunnelSocket(this.proxyUrl, target, options.timeout || 15000).then(
      (socket) => {
        const secured = tls.connect({
          socket: socket,
          servername: options.servername || options.host,
          ALPNProtocols: ["http/1.1"],
          // 少数源站证书过期，只有调用方显式 insecure 时才放行。
          rejectUnauthorized: !this.insecure,
        });
        secured.once("secureConnect", () => callback(null, secured));
        secured.once("error", (error) => {
          secured.destroy();
          callback(error);
        });
      },
      (error) => callback(error),
    );
  }
}

class TunnelHttpAgent extends http.Agent {
  constructor(proxyUrl) {
    super({ keepAlive: true, maxSockets: 16 });
    this.proxyUrl = proxyUrl;
  }

  createConnection(options, callback) {
    const target = { hostname: options.host, port: options.port || 80 };
    tunnelSocket(this.proxyUrl, target, options.timeout || 15000).then(
      (socket) => callback(null, socket),
      (error) => callback(error),
    );
  }
}

function cachedAgent(key, factory) {
  if (agents.has(key)) return agents.get(key);
  // 简单容量控制：超限时清掉最早的一批，避免代理地址频繁变更时无限增长。
  if (agents.size >= AGENT_CACHE_LIMIT) {
    const drop = Math.ceil(AGENT_CACHE_LIMIT / 4);
    let count = 0;
    for (const oldKey of agents.keys()) {
      agents.delete(oldKey);
      if (++count >= drop) break;
    }
  }
  const agent = factory();
  agents.set(key, agent);
  return agent;
}

/** 取（并缓存）一个适用于 https 目标的代理 Agent。 */
export function createProxyAgent(proxyUrl, insecure = false) {
  return cachedAgent("https|" + (insecure ? "loose|" : "") + proxyUrl, () => new TunnelHttpsAgent(proxyUrl, insecure));
}

/** 取（并缓存）一个适用于 http 目标的代理 Agent。 */
export function createHttpProxyAgent(proxyUrl) {
  return cachedAgent("http|" + proxyUrl, () => new TunnelHttpAgent(proxyUrl));
}

/** 按目标协议取对应的代理 Agent。 */
export function proxyAgentFor(proxyUrl, protocol, insecure = false) {
  return protocol === "http:" ? createHttpProxyAgent(proxyUrl) : createProxyAgent(proxyUrl, insecure);
}

export function pickProxy(...candidates) {
  for (const value of candidates) {
    if (typeof value === "string" && /^(https?|socks5h?|socks4a?):\/\/[^/]+/i.test(value.trim())) {
      return value.trim();
    }
  }
  return "";
}

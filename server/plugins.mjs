import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { readJson, writeJson } from "./kernel/store.mjs";
import { fail } from "./kernel/errors.mjs";
import { fetchRemote, fetchRepoVerified, listRepoFiles, mapPool, readIfHashMatches } from "./kernel/repolist.mjs";
import { getSettings } from "./kernel/settings.mjs";
import { globalProxy } from "./sources.mjs";

/**
 * 插件运行时：直接加载 Cloudflare Worker 形态的单文件脚本
 * （export default { fetch(request, env, ctx) }）。
 *
 * 挂载约定：/plugin/<id>/<插件自己的路径>
 *   /plugin/worker-a/health              → 插件内 url.pathname === "/health"
 *   /plugin/worker-a/<KEY>/v1/rankings   → 插件内 "/<KEY>/v1/rankings"
 *
 * Node 20+ 已内置 Request / Response / fetch / crypto，所以脚本本身不用改；
 * 这里只补 CF 专有的三件套：
 *   caches.default  —— Cache API 兼容层（内存 LRU + max-age TTL）
 *   env.HG_KV       —— KV 兼容层（落盘 data/plugins/<id>.kv.json，支持 expirationTtl）
 *   ctx.waitUntil   —— 收集后台 Promise，响应发出后继续跑，不阻塞响应
 */

const PREFIX = "/plugin/";
const MAX_BODY = 8 * 1024 * 1024;

/** CF KV 兼容层：get / put / delete / list，键值落盘，重启后仍在。 */
class KvStore {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.timer = null;
  }

  async load() {
    const raw = await readJson(this.file, {});
    this.data = raw && typeof raw === "object" ? raw : {};
  }

  /** 过期键按秒级时间戳判断，读时顺手清掉。 */
  alive(key) {
    const row = this.data[key];
    if (!row) return null;
    if (row.exp && row.exp <= Math.floor(Date.now() / 1000)) {
      delete this.data[key];
      this.flush();
      return null;
    }
    return row;
  }

  async get(key, type) {
    const row = this.alive(String(key));
    if (!row) return null;
    if (type === "json") {
      try {
        return JSON.parse(row.v);
      } catch {
        return null;
      }
    }
    return row.v;
  }

  async put(key, value, options) {
    const ttl = Number(options && options.expirationTtl) || 0;
    this.data[String(key)] = {
      v: typeof value === "string" ? value : JSON.stringify(value),
      exp: ttl > 0 ? Math.floor(Date.now() / 1000) + ttl : 0,
    };
    this.flush();
  }

  async delete(key) {
    delete this.data[String(key)];
    this.flush();
  }

  /** 300ms 合并写，避免插件循环 put 时频繁落盘。 */
  flush() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      writeJson(this.file, this.data).catch(() => {});
    }, 300);
  }
}

/** Cache API 兼容层：只覆盖插件实际用到的 match / put / delete。 */
class MemoryCache {
  constructor(limit = 200, maxBytes = 64 * 1024 * 1024, maxOne = 8 * 1024 * 1024) {
    this.limit = limit;
    this.maxBytes = maxBytes;
    this.maxOne = maxOne;
    this.bytes = 0;
    this.map = new Map();
  }

  static keyOf(req) {
    if (typeof req === "string") return req;
    if (req && typeof req.url === "string") return req.url;
    return String(req);
  }

  drop(key) {
    const row = this.map.get(key);
    if (!row) return;
    this.map.delete(key);
    this.bytes -= row.size || 0;
  }

  async match(req) {
    const key = MemoryCache.keyOf(req);
    const row = this.map.get(key);
    if (!row) return null;
    if (row.exp && row.exp <= Date.now()) {
      this.drop(key);
      return null;
    }
    this.map.delete(key);
    this.map.set(key, row);
    return new Response(row.body, { status: row.status, headers: row.headers });
  }

  async put(req, resp) {
    const key = MemoryCache.keyOf(req);
    const body = new Uint8Array(await resp.arrayBuffer());
    const headers = {};
    resp.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const cc = resp.headers.get("cache-control") || "";
    const maxAge = /max-age=(\d+)/i.exec(cc);
    const ttl = maxAge ? Number(maxAge[1]) : 1800;
    if (ttl <= 0) return;
    // 单条超上限直接放弃缓存；总容量按字节淘汰，避免条目数受限但体积无限增长。
    if (body.byteLength > this.maxOne) return;
    this.drop(key);
    while (this.map.size > 0 && (this.map.size + 1 > this.limit || this.bytes + body.byteLength > this.maxBytes)) {
      this.drop(this.map.keys().next().value);
    }
    this.map.set(key, { body, headers, status: resp.status, exp: Date.now() + ttl * 1000, size: body.byteLength });
    this.bytes += body.byteLength;
  }

  async delete(req) {
    this.drop(MemoryCache.keyOf(req));
  }
}

export class PluginRegistry {
  constructor({ dir, dataDir }) {
    this.dir = dir;
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, "plugins.json");
    this.kvDir = path.join(dataDir, "plugins");
    this.state = { disabled: [], keys: {}, names: {}, urls: {}, repo: { ids: [] } };
    this.items = new Map();
    this.cache = new MemoryCache();
    // 热加载序号：同一毫秒内连续上传也能拿到不同的 ESM 查询串。
    this.seq = 0;
    // 插件脚本按 CF 约定直接引用全局 caches，只补一次即可。
    if (typeof globalThis.caches === "undefined") {
      globalThis.caches = { default: this.cache };
    }
  }

  /** 读取持久化状态（plugins.json）；扫描与仓库同步都基于它，不能直接写默认值覆盖。 */
  async loadState() {
    const raw = await readJson(this.stateFile, {});
    this.state = {
      disabled: Array.isArray(raw.disabled) ? raw.disabled : [],
      keys: raw.keys && typeof raw.keys === "object" ? raw.keys : {},
      names: raw.names && typeof raw.names === "object" ? raw.names : {},
      urls: raw.urls && typeof raw.urls === "object" ? raw.urls : {},
      repo: raw.repo && typeof raw.repo === "object" && Array.isArray(raw.repo.ids) ? raw.repo : { ids: [] },
    };
  }

  /**
   * 从配置的插件仓库同步单文件插件（项目本体不内置任何插件）。
   * 下载后先用临时模块 import 校验能否导出 fetch，失败保留本地旧文件；只清理仓库已移除的托管插件。
   */
  async syncRepo() {
    const repo = pluginRepoUrl();
    if (!repo) return { ok: true, skipped: true, total: 0, written: 0, removed: 0, failed: 0 };
    await this.loadState();
    let files;
    try {
      files = await listRepoFiles(repo, { proxy: globalProxy() });
    } catch (error) {
      return {
        ok: false,
        skipped: false,
        error: String((error && error.message) || error),
        total: 0,
        written: 0,
        removed: 0,
        failed: 0,
      };
    }
    await fs.mkdir(this.dir, { recursive: true });
    const managed = new Set();
    let written = 0;
    let failed = 0;
    const keepExisting = async (id) => {
      if (!/^[\w.\-]{1,64}$/.test(id)) return;
      const exists = await fs.stat(path.join(this.dir, id + ".js")).then(() => true, () => false);
      if (exists) managed.add(id);
    };
    await mapPool(files, 4, async (file) => {
      const name = path.basename(String(file.name || ""));
      const id = name.replace(/\.js$/i, "");
      if (!id || !/^[\w.\-]{1,64}$/.test(id)) {
        failed += 1;
        console.warn(`[plugins] 仓库插件名不合法，跳过: ${name}`);
        return;
      }
      let code = await readIfHashMatches(path.join(this.dir, id + ".js"), file.hash);
      if (code == null) {
        try {
          code = await fetchRepoVerified(file.url, { proxy: globalProxy(), hash: file.hash });
        } catch (error) {
          failed += 1;
          console.warn(`[plugins] 拉取仓库插件 ${name} 失败: ${String((error && error.message) || error)}`);
          await keepExisting(id);
          return;
        }
      }
      const check = await this.validateCandidate(id, code);
      if (!check.ok) {
        failed += 1;
        console.warn(`[plugins] 仓库插件 ${name} 无效: ${check.error}`);
        await keepExisting(id);
        return;
      }
      const target = path.join(this.dir, id + ".js");
      const old = await fs.readFile(target, "utf8").catch(() => null);
      if (old !== code) {
        await fs.writeFile(target, code, "utf8");
        written += 1;
      }
      if (this.state.urls[id] !== file.url) this.state.urls[id] = file.url;
      managed.add(id);
    });
    const previous = Array.isArray(this.state.repo && this.state.repo.ids) ? this.state.repo.ids : [];
    let removed = 0;
    for (const id of previous) {
      if (typeof id !== "string" || managed.has(id)) continue;
      await fs.unlink(path.join(this.dir, id + ".js")).catch(() => {});
      delete this.state.urls[id];
      delete this.state.keys[id];
      delete this.state.names[id];
      this.state.disabled = this.state.disabled.filter((item) => item !== id);
      removed += 1;
    }
    this.state.repo = { url: repo, ids: Array.from(managed), syncedAt: Date.now() };
    await writeJson(this.stateFile, this.state);
    return { ok: true, skipped: false, total: managed.size, written, removed, failed };
  }

  /** 用带唯一查询串的临时文件 import 一遍，确认插件能正常导出 fetch。 */
  async validateCandidate(id, code) {
    const tmp = path.join(this.dir, `.sync-${id}-${process.pid}.mjs`);
    await fs.writeFile(tmp, code, "utf8");
    try {
      const mod = await import(pathToFileURL(tmp).href + "?v=" + Date.now() + "_" + Math.random().toString(36).slice(2));
      const handler = mod.default || mod;
      if (!handler || typeof handler.fetch !== "function") {
        return { ok: false, error: "插件必须导出 default.fetch(request, env, ctx)" };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  }

  /** 按插件绑定的仓库地址拉取新版本并热替换，失败保留旧版本（install 内部已回滚）。 */
  async update(id) {
    const item = this.items.get(id);
    if (!item) return null;
    const url = String((this.state.urls && this.state.urls[id]) || "").trim();
    if (!url) throw fail("BAD_INPUT", "该插件未绑定更新地址");
    const fetched = await fetchRemote(url, { timeout: 20000, maxBytes: 2 * 1024 * 1024, proxy: globalProxy() });
    if (fetched.status < 200 || fetched.status >= 300) throw fail("UPSTREAM", "下载插件失败：HTTP " + fetched.status);
    const code = await fetched.text();
    if (!/export\s+default/.test(code)) throw fail("BAD_INPUT", "插件文件格式不正确（缺少 export default）");
    const oldCode = await fs.readFile(item.file, "utf8").catch(() => null);
    const row = await this.install(id, code);
    return { plugin: row, updated: oldCode !== code && Boolean(row && !row.error) };
  }

  async scan() {
    await this.loadState();

    let files = [];
    try {
      files = (await fs.readdir(this.dir)).filter((name) => name.endsWith(".js")).sort();
    } catch {
      files = [];
    }

    this.items = new Map();
    for (const name of files) {
      const id = name.slice(0, -3);
      const file = path.join(this.dir, name);
      const kv = new KvStore(path.join(this.kvDir, id + ".kv.json"));
      await kv.load();
      const item = { id, file, kv, handler: null, error: "", loaded: false };
      await this.load(item);
      this.items.set(id, item);
    }
    return this.list();
  }

  /** 加载（或重新加载）单个插件；fresh 时用自增序号绕开 ESM 模块缓存。 */
  async load(item, fresh = false) {
    const prevHandler = item.handler;
    const wasLoaded = item.loaded;
    try {
      // 带版本查询串，改完文件重启或热加载都会拿到新版本（ESM 缓存按 URL 区分）。
      const stat = await fs.stat(item.file);
      item.updatedAt = stat.mtimeMs;
      const suffix = fresh ? ++this.seq : stat.mtimeMs;
      const mod = await import(pathToFileURL(item.file).href + "?v=" + suffix);
      const handler = mod.default || mod;
      if (!handler || typeof handler.fetch !== "function") {
        throw new Error("插件必须导出 default.fetch(request, env, ctx)");
      }
      item.handler = handler;
      item.loaded = true;
      item.error = "";
    } catch (error) {
      // 新代码加载失败时保留旧 handler，运行中的请求继续用旧版本。
      item.handler = wasLoaded ? prevHandler : null;
      item.loaded = wasLoaded;
      item.error = error && error.message ? error.message : String(error);
      console.warn(`[plugins] 加载失败 ${item.id}: ${item.error}`);
    }
    return item;
  }

  /** 不改文件名、不重启进程，重新读盘加载最新版本。 */
  async reload(id) {
    const item = this.items.get(id);
    if (!item) return null;
    await this.load(item, true);
    return this.list().find((row) => row.id === id) || null;
  }

  /**
   * 页面上传：不管显示名是什么，都覆盖 plugins/<id>.js，然后立刻替换内存里的 handler。
   * 新代码加载失败时回滚文件并继续跑旧版本，不会把线上插件写坏。
   */
  async install(id, code, name = "") {
    const file = path.join(this.dir, id + ".js");
    await fs.mkdir(this.dir, { recursive: true });
    let backup = null;
    try {
      backup = await fs.readFile(file, "utf8");
    } catch {
      backup = null;
    }
    await fs.writeFile(file, code, "utf8");

    let item = this.items.get(id);
    if (!item) {
      const kv = new KvStore(path.join(this.kvDir, id + ".kv.json"));
      await kv.load();
      item = { id, file, kv, handler: null, error: "", loaded: false };
      this.items.set(id, item);
    }

    // await 完这里，内存里的 handler 已经指向新代码。
    await this.load(item, true);
    if (item.error && backup != null) {
      const reason = item.error;
      await fs.writeFile(file, backup, "utf8");
      await this.load(item, true);
      item.error = reason;
    }

    // 上传被拒（已回滚）时不改显示名，避免名字和实际运行版本对不上。
    if (name && !item.error && this.state.names[id] !== name) {
      this.state.names[id] = name;
      await writeJson(this.stateFile, this.state);
    }
    return this.list().find((row) => row.id === id) || null;
  }

  list() {
    const out = [];
    for (const item of this.items.values()) {
      out.push({
        id: item.id,
        name: String(this.state.names[item.id] || item.id),
        updatedAt: item.updatedAt || 0,
        enabled: !this.state.disabled.includes(item.id),
        loaded: item.loaded,
        error: item.error,
        key: String(this.state.keys[item.id] || ""),
        updateUrl: String((this.state.urls && this.state.urls[item.id]) || ""),
        mount: PREFIX + item.id,
      });
    }
    return out;
  }

  async setEnabled(id, enabled) {
    if (!this.items.has(id)) return null;
    const set = new Set(this.state.disabled);
    if (enabled) set.delete(id);
    else set.add(id);
    this.state.disabled = [...set];
    await writeJson(this.stateFile, this.state);
    return this.list().find((row) => row.id === id) || null;
  }

  /** 改插件 RELAY_KEY：留空则回退到插件内置默认 KEY。 */
  async setKey(id, key) {
    if (!this.items.has(id)) return null;
    const next = String(key || "").trim();
    if (next) this.state.keys[id] = next;
    else delete this.state.keys[id];
    await writeJson(this.stateFile, this.state);
    return this.list().find((row) => row.id === id) || null;
  }

  /** 命中 /plugin/<id>/... 时返回 { item, subPath }，否则 null。 */
  resolve(pathname) {
    if (!pathname.startsWith(PREFIX)) return null;
    const rest = pathname.slice(PREFIX.length);
    const slash = rest.indexOf("/");
    const id = slash < 0 ? rest : rest.slice(0, slash);
    const item = this.items.get(id);
    if (!item) return null;
    const subPath = slash < 0 ? "/" : rest.slice(slash);
    return { item, subPath };
  }

  /**
   * 进程内直接调插件 handler（不经 HTTP）。
   * 宿主需要复用插件能力时用（如红果播放：宿主调 worker-a 的 /play 取加密流地址）。
   * 不走 HTTP 是为了避开内核的私网抓取校验，也省一次回环。
   * subPath 是「key 之后」的路径（如 "/play"），key 由这里补进 pathname 和 env.RELAY_KEY。
   */
  async call(id, subPath = "/", init = {}) {
    const item = this.items.get(id);
    if (!item) throw new Error("插件不存在: " + id);
    if (!item.loaded) throw new Error("插件加载失败：" + (item.error || "未知错误"));
    if (this.state.disabled.includes(id)) throw new Error("插件已停用: " + id);

    const pending = [];
    const key = String(this.state.keys[id] || "") || "local-call";
    const env = {
      HG_KV: item.kv,
      RELAY_KEY: key,
    };
    const ctx = { waitUntil: (promise) => promise && pending.push(Promise.resolve(promise)) };

    try {
      const rest = String(subPath || "/").startsWith("/") ? String(subPath || "/") : "/" + subPath;
      const target = new URL("/" + key + rest, "http://plugin.local");
      const response = await item.handler.fetch(new Request(target.toString(), init), env, ctx);
      if (!(response instanceof Response)) throw new Error("插件 fetch 没有返回 Response");
      return response;
    } finally {
      for (const promise of pending) promise.catch(() => {});
    }
  }

  async handle(req, res, url) {
    const hit = this.resolve(url.pathname);
    if (!hit) return false;
    const { item, subPath } = hit;

    if (!item.loaded) {
      sendJson(res, 500, { error: "插件加载失败：" + (item.error || "未知错误") });
      return true;
    }
    if (this.state.disabled.includes(item.id)) {
      sendJson(res, 404, { error: "插件已停用：" + item.id });
      return true;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, HEAD, OPTIONS",
        "access-control-allow-headers": req.headers["access-control-request-headers"] || "*",
        "access-control-max-age": "86400",
      });
      res.end();
      return true;
    }

    const pending = [];
    const env = {
      HG_KV: item.kv,
      RELAY_KEY: String(this.state.keys[item.id] || ""),
    };
    const ctx = { waitUntil: (promise) => promise && pending.push(Promise.resolve(promise)) };

    try {
      const request = await toWebRequest(req, url, subPath);
      const response = await item.handler.fetch(request, env, ctx);
      if (!(response instanceof Response)) {
        throw new Error("插件 fetch 没有返回 Response");
      }
      await pipeResponse(res, response);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      console.warn(`[plugins] ${item.id} 处理失败: ${message}`);
      if (!res.headersSent) sendJson(res, 502, { error: "插件执行失败：" + message });
      else res.destroy();
    }

    // 后台任务（预热等）不阻塞响应，失败只记日志。
    for (const promise of pending) {
      promise.catch((error) => console.warn(`[plugins] ${item.id} 后台任务失败: ${error && error.message}`));
    }
    return true;
  }
}

/** 插件仓库地址：环境变量 PLUGIN_REPO 优先，其次 settings.plugins.repo。 */
function pluginRepoUrl() {
  const env = String(process.env.PLUGIN_REPO || "").trim();
  if (env) return env;
  const settings = getSettings();
  return String((settings.plugins && settings.plugins.repo) || "").trim();
}

/** Node IncomingMessage → Web Request，路径已剥掉 /plugin/<id> 前缀。 */
async function toWebRequest(req, url, subPath) {
  const target = new URL(url.toString());
  target.pathname = subPath;

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }

  const init = { method: req.method || "GET", headers };
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new Error("请求体超过 " + MAX_BODY + " 字节");
      chunks.push(chunk);
    }
    if (chunks.length) init.body = Buffer.concat(chunks);
  }
  return new Request(target.toString(), init);
}

/** Web Response → Node ServerResponse；保留状态码、头，流式回写。 */
async function pipeResponse(res, response) {
  const headers = {};
  response.headers.forEach((value, name) => {
    if (name === "transfer-encoding") return;
    headers[name] = value;
  });
  // 浏览器跨域直接调用插件时省得各自加 CORS。
  if (!headers["access-control-allow-origin"]) headers["access-control-allow-origin"] = "*";
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body), res).catch(() => {});
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

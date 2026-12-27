import fs from "node:fs/promises";
import path from "node:path";
import { parseMeta, validateMeta, SourceRuntime } from "./kernel/sandbox/runtime.mjs";
import { HealthBook } from "./kernel/health.mjs";
import { fail } from "./kernel/errors.mjs";
import { readJson, writeJson } from "./kernel/store.mjs";
import { fetchRemote, fetchRepoVerified, fetchRepoText as fetchRepoTxt, listRepoFiles, mapPool, readIfHashMatches } from "./kernel/repolist.mjs";
import { pickProxy } from "./kernel/proxy.mjs";
import { getSettings } from "./kernel/settings.mjs";

const ENV_PROXY = pickProxy(
  process.env.OUTBOUND_PROXY,
  process.env.HTTPS_PROXY,
  process.env.https_proxy,
  process.env.HTTP_PROXY,
  process.env.http_proxy,
);

/**
 * 全局代理地址：设置页填的地址优先，没填则退回环境变量。
 * 设置里关掉总开关时一律返回空串（全部直连）。
 */
export function globalProxy() {
  const proxy = getSettings().proxy || {};
  if (proxy.enabled === false) return "";
  return pickProxy(proxy.url, ENV_PROXY);
}

/**
 * 源注册表。
 *
 * 两类源：
 *   builtin —— 随服务发布的只读源（server/builtin/*.js）
 *   user    —— 用户添加的源（data/sources/*.js），可增删启停
 *
 * 每个源一个独立 worker（SourceRuntime），模块级状态在多次调用之间保留。
 *
 * 一个源绑定一个更新地址（导入时的 URL，或 meta.updateUrl），
 * 更新时直接对该地址重新拉取覆盖本地文件。内置源被更新后写入 data/sources/，
 * 扫描时用户副本优先，从而不必改动仓库内的内置文件。
 */
export class SourceRegistry {
  constructor({ builtinDir, userDir, dataDir }) {
    this.builtinDir = builtinDir;
    this.userDir = userDir;
    this.stateFile = path.join(dataDir, "sources.json");
    this.book = new HealthBook(path.join(dataDir, "health.json"));
    this.items = new Map();
    // proxy：按源是否走代理。缺省（未配置过的源）视为走代理，保持「配好全局代理即全部生效」的直觉。
    this.state = { disabled: [], urls: {}, proxy: {} };
  }

  /** 读取持久化状态（sources.json）；扫描与仓库同步都基于它，不能直接写默认值覆盖。 */
  async loadState() {
    this.state = await readJson(this.stateFile, { disabled: [], urls: {}, proxy: {} });
    if (!Array.isArray(this.state.disabled)) this.state.disabled = [];
    if (!this.state.urls || typeof this.state.urls !== "object") this.state.urls = {};
    if (!this.state.proxy || typeof this.state.proxy !== "object") this.state.proxy = {};
    this.state.repo = this.state.repo && typeof this.state.repo === "object" && Array.isArray(this.state.repo.ids)
      ? this.state.repo
      : { ids: [] };
  }

  async scan() {
    await this.book.load();
    await this.loadState();

    const next = new Map();
    const seen = new Set();
    // 用户目录先扫：同 id 时用户副本覆盖内置源（更新内置源即写入用户副本，不必改仓库文件）。
    for (const [dir, builtin] of [[this.userDir, false], [this.builtinDir, true]]) {
      let files = [];
      try {
        files = (await fs.readdir(dir)).filter((name) => name.endsWith(".js")).sort();
      } catch {
        continue;
      }
      for (const name of files) {
        const file = path.join(dir, name);
        let code;
        try {
          code = await fs.readFile(file, "utf8");
        } catch {
          continue;
        }
        const { meta, problems } = validateMeta(code);
        if (problems.length) {
          console.warn(`[sources] 跳过 ${file}: ${problems.join("; ")}`);
          continue;
        }
        if (seen.has(meta.id)) {
          // 内置源被用户副本覆盖属于正常情况，不告警。
          if (!builtin) console.warn(`[sources] 跳过 ${file}: 源 id 重复（${meta.id}）`);
          continue;
        }
        seen.add(meta.id);
        const old = this.items.get(meta.id);
        // 源文件变化（更新/同步）或旧运行时已释放时重建 worker，避免继续跑旧代码或复用 disposed 运行时。
        let runtime = old && old.runtime && !old.runtime.disposed ? old.runtime : null;
        if (runtime && (old.code !== code || old.file !== file)) {
          runtime.dispose();
          runtime = null;
        }
        next.set(meta.id, {
          id: meta.id,
          code,
          file,
          meta,
          builtin,
          methods: collectMethods(code),
          runtime,
        });
      }
    }

    // 回收已消失的源
    for (const [id, item] of this.items) {
      if (!next.has(id) && item.runtime) item.runtime.dispose();
    }
    this.items = next;
    return this.list();
  }

  /**
   * 从配置的源仓库同步源文件（项目本体不内置任何源，只做壳）。
   *
   * - 仓库地址：环境变量 SOURCE_REPO 优先，其次 settings.sources.repo；
   *   支持 GitHub 仓库目录地址或一个 JSON 清单地址；
   * - 拉取失败/校验失败时保留本地已有缓存，不回滚已同步的源；
   * - 只清理上次由仓库下发、本轮仓库已移除的源，用户手动导入的源不受影响。
   */
  async syncRepo() {
    const repo = repoUrl();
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
    await fs.mkdir(this.userDir, { recursive: true });
    const managed = new Set();
    let written = 0;
    let failed = 0;
    const keepExisting = async (id) => {
      if (!/^[\w.\-]{1,64}$/.test(id)) return;
      const exists = await fs.stat(path.join(this.userDir, id + ".js")).then(() => true, () => false);
      if (exists) managed.add(id);
    };
    await mapPool(files, 4, async (file) => {
      const name = path.basename(String(file.name || ""));
      const fallbackId = name.replace(/\.js$/i, "");
      let code = await readIfHashMatches(path.join(this.userDir, fallbackId + ".js"), file.hash);
      if (code == null) {
        try {
          code = await fetchRepoVerified(file.url, { proxy: globalProxy(), hash: file.hash });
        } catch (error) {
          failed += 1;
          console.warn(`[sources] 拉取仓库源 ${name} 失败: ${String((error && error.message) || error)}`);
          await keepExisting(fallbackId);
          return;
        }
      }
      const { meta, problems } = validateMeta(code);
      if (problems.length) {
        failed += 1;
        console.warn(`[sources] 仓库源 ${name} 无效: ${problems.join("; ")}`);
        await keepExisting(fallbackId);
        return;
      }
      const target = path.join(this.userDir, meta.id + ".js");
      const old = await fs.readFile(target, "utf8").catch(() => null);
      if (old !== code) {
        await fs.writeFile(target, code, "utf8");
        written += 1;
      }
      // 单源「更新」按钮也回源到同一个仓库地址。
      if (this.state.urls[meta.id] !== file.url) this.state.urls[meta.id] = file.url;
      managed.add(meta.id);
    });
    const previous = Array.isArray(this.state.repo && this.state.repo.ids) ? this.state.repo.ids : [];
    let removed = 0;
    for (const id of previous) {
      if (typeof id !== "string" || managed.has(id)) continue;
      await fs.unlink(path.join(this.userDir, id + ".js")).catch(() => {});
      delete this.state.urls[id];
      removed += 1;
    }
    this.state.repo = { url: repo, ids: Array.from(managed), syncedAt: Date.now() };
    await writeJson(this.stateFile, this.state);
    return { ok: true, skipped: false, total: managed.size, written, removed, failed };
  }

  list({ tier, includeDisabled = true } = {}) {
    const out = [];
    for (const item of this.items.values()) {
      if (tier && item.meta.tier !== tier) continue;
      if (!includeDisabled && this.state.disabled.includes(item.id)) continue;
      out.push(this.rowOf(item));
    }
    return out;
  }

  /** 单个源对外的行数据；找不到返回 null。避免为了取一行而构建整个 list。 */
  row(id) {
    const item = this.items.get(id);
    return item ? this.rowOf(item) : null;
  }

  rowOf(item) {
    return {
      id: item.id,
      name: item.meta.name,
      tier: item.meta.tier,
      content: item.meta.content,
      version: item.meta.version,
      description: item.meta.description,
      builtin: item.builtin,
      noDirect: item.meta.noDirect,
      icon: item.meta.icon || "",
      updateUrl: this.updateUrlOf(item),
      // proxyEnabled：该源是否被允许走代理；proxy：最终实际使用的代理地址（空串=直连）。
      proxyEnabled: this.proxyAllowed(item.id),
      proxy: this.proxyUrlFor(item.id),
      enabled: !this.state.disabled.includes(item.id),
      health: this.book.state(item.id),
    };
  }

  /** 更新地址优先级：导入时记录的 URL > 源内声明的 meta.updateUrl。 */
  updateUrlOf(item) {
    return this.state.urls[item.id] || item.meta.updateUrl || "";
  }

  /** 该源是否允许走代理：显式关掉的为 false，其余（含未配置）为 true。 */
  proxyAllowed(id) {
    return this.state.proxy[id] !== false;
  }

  /**
   * 该源最终使用的代理地址（业务流量：列表/详情/播放取流）。
   * 完全按用户配置：总开关关闭或该源代理关闭时直连；开启时用设置页/环境变量的全局代理；
   * 只有用户完全没配全局代理时，才回退到源内 meta.proxy。
   */
  proxyUrlFor(id) {
    const proxy = getSettings().proxy || {};
    if (proxy.enabled === false) return "";
    if (!this.proxyAllowed(id)) return "";
    const configured = globalProxy();
    if (configured) return configured;
    const item = this.items.get(id);
    return pickProxy(item && item.meta.proxy);
  }

  async setProxy(id, enabled) {
    if (!this.items.has(id)) throw fail("NOT_FOUND", "源不存在: " + id);
    if (enabled) delete this.state.proxy[id];
    else this.state.proxy[id] = false;
    await writeJson(this.stateFile, this.state);
    return this.list().find((row) => row.id === id);
  }

  get(id) {
    return this.items.get(id) || null;
  }

  runtime(id) {
    const item = this.items.get(id);
    if (!item) throw fail("NOT_FOUND", "源不存在: " + id);
    if (!item.runtime) {
      item.runtime = new SourceRuntime({
        code: item.code,
        meta: item.meta,
        file: item.file,
        // 每次 fetch 现算：设置页改代理或切某源开关后立即生效，不用重建 worker。
        proxyProvider: () => this.proxyUrlFor(id),
      });
    }
    return item.runtime;
  }

  async call(id, method, args = [], timeoutMs = 40000) {
    const item = this.items.get(id);
    if (!item) throw fail("NOT_FOUND", "源不存在: " + id);
    if (this.state.disabled.includes(id)) throw fail("UPSTREAM_COOLDOWN", "源已停用: " + item.meta.name);
    const health = this.book.state(id);
    if (health.state === "dead") throw fail("UPSTREAM_COOLDOWN", "源已永久停用: " + item.meta.name);
    if (health.state === "cooling") {
      const minutes = Math.max(1, Math.ceil((health.until - Date.now()) / 60000));
      throw fail("UPSTREAM_COOLDOWN", `源冷却中（${item.meta.name}，约 ${minutes} 分钟后重试）`);
    }
    if (!item.methods.has(method)) {
      throw fail("BAD_METHOD", `源 ${item.meta.name} 不支持 ${method}`);
    }
    const started = Date.now();
    try {
      const result = await this.runtime(id).call(method, args, timeoutMs);
      this.book.ok(id, Date.now() - started);
      return result;
    } catch (error) {
      // 运行时被回收（更新源 / 停服）时在途请求会抛「源已释放」，这不算源自身故障，
      // 否则一次重启就会让源白冷却 30 分钟。
      const message = String((error && error.message) || "");
      const lifecycle = error && error.code === "SOURCE_LOAD" && message.includes("已释放");
      // 业务型错误（无效 ID、分集需解锁、没有这一集）不是源故障，不应把整个源冷却。
      const business = error && ["FORBIDDEN", "INVALID_ID", "MISSING_EPISODE", "NOT_FOUND"].includes(error.code);
      if (!lifecycle && !business) this.book.fail(id, error);
      throw error;
    }
  }

  async setEnabled(id, enabled) {
    if (!this.items.has(id)) throw fail("NOT_FOUND", "源不存在: " + id);
    const set = new Set(this.state.disabled);
    if (enabled) set.delete(id);
    else set.add(id);
    this.state.disabled = Array.from(set);
    await writeJson(this.stateFile, this.state);
    if (enabled) this.book.reset(id);
    return this.list().find((row) => row.id === id);
  }

  async add(code, { url = "" } = {}) {
    const { meta, problems } = validateMeta(code);
    if (problems.length) throw fail("INVALID_SOURCE", problems.join("; "));
    if (this.items.has(meta.id)) throw fail("INVALID_SOURCE", "源 id 已存在: " + meta.id);
    await fs.mkdir(this.userDir, { recursive: true });
    await fs.writeFile(path.join(this.userDir, meta.id + ".js"), code);
    await this.rememberUrl(meta.id, url);
    await this.scan();
    return this.list().find((row) => row.id === meta.id);
  }

  /** 记录源的更新地址（导入 URL 或 meta.updateUrl），供后续直接对 URL 更新。 */
  async rememberUrl(id, url) {
    const next = String(url || "").trim();
    if (!next) return;
    if (this.state.urls[id] === next) return;
    this.state.urls[id] = next;
    await writeJson(this.stateFile, this.state);
  }

  /**
   * 更新源：对该源绑定的 URL 重新拉取，校验 id 一致后覆盖本地文件。
   * 内置源更新后落到 data/sources/，扫描时用户副本优先，仓库文件保持不动。
   */
  async update(id) {
    const item = this.items.get(id);
    if (!item) throw fail("NOT_FOUND", "源不存在: " + id);
    const url = this.updateUrlOf(item);
    if (!url) throw fail("BAD_INPUT", "该源没有更新地址");

    const before = item.meta.version;
    const beforeCode = item.code;
    // 更新地址多在 GitHub：下载更新走全局代理（GitHub 系域名代理优先），
    // 不受「该源业务流量是否走代理」开关影响，避免按源直连时被黑洞卡满 20s 超时。
    const fetched = await fetchSourceCode(url, { proxy: globalProxy() });
    if (fetched.status < 200 || fetched.status >= 300) {
      throw fail("UPSTREAM", `下载源失败: HTTP ${fetched.status}`);
    }
    const code = fetched.text();
    const { meta, problems } = validateMeta(code);
    if (problems.length) throw fail("INVALID_SOURCE", "新版本无效: " + problems.join("; "));
    if (meta.id !== id) throw fail("INVALID_SOURCE", `新版本 id 不一致（${meta.id} ≠ ${id}）`);

    const target = item.builtin ? path.join(this.userDir, id + ".js") : item.file;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, code);
    // 记下这次用的地址：内置源被覆盖成用户副本后仍能继续对同一 URL 更新。
    await this.rememberUrl(id, url);
    if (item.runtime) item.runtime.dispose();
    this.book.reset(id);
    await this.scan();
    const row = this.list().find((entry) => entry.id === id);
    return { source: row, previous: before, updated: beforeCode !== code || before !== meta.version };
  }

  async remove(id) {
    const item = this.items.get(id);
    if (!item) throw fail("NOT_FOUND", "源不存在: " + id);
    if (item.builtin) throw fail("PROTECTED", "内置源不能删除");
    if (item.runtime) item.runtime.dispose();
    await fs.unlink(item.file).catch(() => {});
    this.book.reset(id);
    await this.scan();
    return { ok: true };
  }

  async probe(id) {
    const started = Date.now();
    const home = await this.call(id, "home", [{}], 20000);
    return {
      ok: true,
      latency: Date.now() - started,
      classes: Array.isArray(home && home.class) ? home.class.length : 0,
    };
  }
}

const METHOD_PATTERN = /\b(home|category|detail|search|play|init)\s*[:(]/g;

/** 扫描阶段一次算好源支持的方法集合，调用时不再对整份源码跑正则。 */
function collectMethods(code) {
  const methods = new Set();
  for (const match of String(code).matchAll(METHOD_PATTERN)) methods.add(match[1]);
  return methods;
}

/**
 * 拉取源文件：普通站点先直连、失败或非 2xx 时若配了出站代理再走一次代理；
 * GitHub 系域名配了代理时改为代理优先。添加与更新共用同一条路径。
 */
export async function fetchSourceCode(url, options = {}) {
  return fetchRemote(url, {
    timeout: options.timeout,
    maxBytes: options.maxBytes,
    proxy: options.proxy === undefined ? globalProxy() : options.proxy,
    headers: options.headers,
  });
}

/** 源仓库地址：环境变量 SOURCE_REPO 优先，其次 settings.sources.repo。 */
function repoUrl() {
  const env = String(process.env.SOURCE_REPO || "").trim();
  if (env) return env;
  const settings = getSettings();
  return String((settings.sources && settings.sources.repo) || "").trim();
}

function fetchRepoText(url, headers = {}) {
  return fetchRepoTxt(url, { proxy: globalProxy(), headers });
}

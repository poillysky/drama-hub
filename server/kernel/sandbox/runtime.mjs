import { Worker } from "node:worker_threads";
import { fail } from "../errors.mjs";
import { safeFetch, PRIVATE_FETCH_ALLOWED } from "../net.mjs";

// 元信息与核心方法约定，与糖葫芦（THLRedGuo / CatPaw）单文件源保持一致。
// drama-hub 在此基础上扩展三件事：
//   tier      —— 分级归区，serious（正经） / private（私密）
//   content   —— 内容类型（短剧 / 漫剧 / AI 剧 …），前端用来分组
//   noDirect  —— 播放地址不能直给客户端，必须走后端代理（剧果这类带签名 Cookie 的站）
const RE_ID = /\bid\s*:\s*["']([^"']+)["']/;
const RE_NAME = /\bname\s*:\s*["']([^"']+)["']/;
const RE_VER = /\bversion\s*:\s*["']([^"']+)["']/;
const RE_UPDATE_URL = /\bupdateUrl\s*:\s*["']([^"']+)["']/;
const RE_DESC = /\bdescription\s*:\s*["']([^"']*)["']/;
const RE_TIER = /\btier\s*:\s*["']([^"']+)["']/;
const RE_CONTENT = /\bcontent\s*:\s*["']([^"']+)["']/;
const RE_NO_DIRECT = /\bnoDirect\s*:\s*(true|false)\b/;
const RE_PROXY = /\bproxy\s*:\s*["']([^"']*)["']/;
const RE_ICON = /\bicon\s*:\s*["']([^"']*)["']/;
// home/detail/play 是任何源都必须能回答的三件事；category/search 允许缺省。
const REQUIRED_METHODS = ["home", "detail", "play"];
const TIERS = new Set(["serious", "private"]);
const LOG_LIMIT = 120;
const LOG_CHARS = 400;

const WORKER_LOAD_TIMEOUT = 45000;
const WORKER_OLD_MB = Math.max(32, Number(process.env.SOURCE_WORKER_MAX_OLD_MB) || 64);
const WORKER_YOUNG_MB = Math.max(8, Number(process.env.SOURCE_WORKER_MAX_YOUNG_MB) || 16);
const WORKER_STACK_MB = Math.max(2, Number(process.env.SOURCE_WORKER_STACK_MB) || 4);
// 空闲回收：worker 是独立 isolate，常驻会按已启用源数量累加内存；空闲后释放，下次调用按需重建。
const WORKER_IDLE_MS = Math.max(30000, Number(process.env.SOURCE_WORKER_IDLE_MS) || 10 * 60 * 1000);
// 同时存活的源 worker 上限：/api/home 会并行唤醒全部启用源，不设上限会按源数量线性放大常驻内存。
const MAX_LIVE_WORKERS = Math.max(1, Number(process.env.SOURCE_WORKER_MAX_LIVE) || 4);
const WORKER_URL = new URL("./worker.mjs", import.meta.url);

const liveRuntimes = new Set();

function trimLiveWorkers() {
  if (liveRuntimes.size <= MAX_LIVE_WORKERS) return;
  const evictable = [];
  for (const rt of liveRuntimes) {
    if (rt.disposed || !rt.worker || rt.readyState !== "ready" || rt.pendingCalls.size > 0 || rt.activeCalls > 0) continue;
    evictable.push(rt);
  }
  evictable.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  for (const rt of evictable) {
    if (liveRuntimes.size <= MAX_LIVE_WORKERS) break;
    rt.terminateWorker();
  }
}

/** 供 /api/cache 观测源 worker 池状态。 */
export function workerPoolStats() {
  return { live: liveRuntimes.size, maxLive: MAX_LIVE_WORKERS, idleMs: WORKER_IDLE_MS };
}

export function parseMeta(code) {
  const id = RE_ID.exec(code);
  const name = RE_NAME.exec(code);
  const version = RE_VER.exec(code);
  const updateUrl = RE_UPDATE_URL.exec(code);
  const description = RE_DESC.exec(code);
  const tier = RE_TIER.exec(code);
  const content = RE_CONTENT.exec(code);
  const noDirect = RE_NO_DIRECT.exec(code);
  const proxy = RE_PROXY.exec(code);
  const icon = RE_ICON.exec(code);
  return {
    id: id ? id[1] : "",
    name: name ? name[1] : "",
    version: version ? version[1] : "",
    updateUrl: updateUrl ? updateUrl[1] : "",
    description: description ? description[1] : "",
    tier: tier && TIERS.has(tier[1]) ? tier[1] : "serious",
    content: content ? content[1] : "短剧",
    noDirect: noDirect ? noDirect[1] === "true" : false,
    proxy: proxy ? proxy[1] : "",
    icon: icon ? icon[1] : "",
  };
}

export function validateMeta(code) {
  const meta = parseMeta(code);
  const problems = [];
  if (!meta.id) problems.push('缺少 id: "..."');
  else if (!/^[\w.\-]{1,64}$/.test(meta.id)) problems.push("id 只能包含字母、数字、下划线、点、横线（1–64 位）");
  if (!meta.name) problems.push('缺少 name: "..."');
  if (meta.version && !/^\d{1,9}\.\d{1,9}\.\d{1,9}/.test(meta.version)) problems.push("version 不是 x.y.z 形式");
  if (!/\bspider\b/.test(code)) problems.push("没有 spider 对象");
  if (/^\s*(import|export)\s/m.test(code)) problems.push("含 ES Module 语法（沙箱不支持）");
  if (/\brequire\s*\(/.test(code)) problems.push("含 require()（沙箱不支持）");
  const missing = REQUIRED_METHODS.filter((method) => !new RegExp("\\b" + method + "\\s*[:(]").test(code));
  if (missing.length) problems.push("缺少方法: " + missing.join(", "));
  return { meta, problems };
}

async function performFetch(payload, proxy = "") {
  const options = payload || {};
  const response = await safeFetch(String(options.url || ""), {
    method: String(options.method || "GET").toUpperCase(),
    headers: options.headers || {},
    body: options.body,
    redirect: options.redirect || "follow",
    timeoutMs: Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 12000,
    allowPrivate: PRIVATE_FETCH_ALLOWED,
    message: "源脚本不允许访问内网地址（如确需内网，设置 ALLOW_PRIVATE_FETCH=1）",
    proxy,
  });
  const MAX_FETCH_BYTES = 32 * 1024 * 1024;
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_FETCH_BYTES) {
    try { response.discard(); } catch {}
    throw fail("TOO_BIG", "源脚本请求的响应超过 32MB 上限");
  }
  const buffer = await response.bytes();
  if (buffer.length > MAX_FETCH_BYTES) throw fail("TOO_BIG", "源脚本请求的响应超过 32MB 上限");
  const headers = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  // 多个 Set-Cookie 会被 forEach 覆盖成一个，单独取出完整列表按行拼好。
  if (typeof response.headers.getSetCookie === "function") {
    const cookies = response.headers.getSetCookie();
    if (cookies && cookies.length) headers["set-cookie"] = cookies.join("\n");
  }
  // 只回传一份原始字节：能独占底层 ArrayBuffer 时随 postMessage 零拷贝移交 worker，
  // 文本解码交给 worker 按需做，主线程不再同时保留 text + bytes 两份拷贝。
  const bytes = buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
    ? buffer.buffer
    : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  return {
    status: response.status,
    ok: response.ok,
    url: response.url,
    headers: headers,
    buffer: bytes,
  };
}

// 每个源一个独立 worker_threads isolate：模块级状态（缓存、会话）在多次调用之间保留。
// 主线程只通过消息通道执行 fetch/返回结果；源本身拿不到主进程的 require/process/文件系统。
export class SourceRuntime {
  constructor({ code, meta, file, proxyProvider }) {
    this.code = code;
    this.meta = meta;
    this.file = file;
    // 每次 fetch 现取代理地址，用户在设置里改代理 / 切源开关后无需重建 worker。
    this.proxyProvider = typeof proxyProvider === "function" ? proxyProvider : null;
    this.worker = null;
    this.loading = null;
    this.readyState = "idle";
    this.pendingCalls = new Map();
    this.callSeq = 0;
    this.logs = [];
    this.disposed = false;
    this.idleTimer = null;
    this.lastUsedAt = 0;
    this.activeCalls = 0;
  }

  clearIdle() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  /** 无在途调用时启动空闲回收定时器；有调用进来会被 clearIdle 取消。 */
  scheduleIdle() {
    this.clearIdle();
    if (this.disposed || !this.worker || this.pendingCalls.size > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.pendingCalls.size > 0) return;
      this.terminateWorker();
    }, WORKER_IDLE_MS);
    if (typeof this.idleTimer.unref === "function") this.idleTimer.unref();
  }

  pushLog(line) {
    this.logs.push(String(line).slice(0, LOG_CHARS));
    while (this.logs.length > LOG_LIMIT) this.logs.shift();
  }

  // 并发安全：同时到达的请求共享同一次装载。
  async ensure() {
    this.clearIdle();
    if (this.disposed) throw fail("SOURCE_LOAD", "源已释放");
    if (this.readyState === "ready" && this.worker) return;
    if (!this.loading) {
      this.loading = this.startWorker().finally(() => { this.loading = null; });
    }
    await this.loading;
  }

  startWorker() {
    if (this.disposed) return Promise.reject(fail("SOURCE_LOAD", "源已释放"));
    this.terminateWorker();
    let worker;
    try {
      worker = new Worker(WORKER_URL, {
        workerData: { code: this.code, file: this.file },
        resourceLimits: {
          maxOldGenerationSizeMb: WORKER_OLD_MB,
          maxYoungGenerationSizeMb: WORKER_YOUNG_MB,
          stackSizeMb: WORKER_STACK_MB,
        },
      });
    } catch (error) {
      return Promise.reject(fail("SOURCE_LOAD", "源运行时创建失败: " + String((error && error.message) || error)));
    }
    worker.unref();
    this.worker = worker;
    this.readyState = "starting";
    liveRuntimes.add(this);

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          this.terminateWorker();
          reject(error);
        } else {
          this.readyState = "ready";
          this.scheduleIdle();
          trimLiveWorkers();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        finish(fail("SOURCE_LOAD", "源脚本加载超时"));
      }, WORKER_LOAD_TIMEOUT);

      worker.on("message", (message) => {
        if (!message || typeof message !== "object") return;
        if (message.type === "log") { this.pushLog(message.line); return; }
        if (message.type === "ready") { finish(); return; }
        if (message.type === "load-error") {
          finish(fail("SOURCE_LOAD", "源脚本执行失败: " + ((message.error && message.error.message) || "未知错误")));
          return;
        }
        if (message.type === "crash") {
          const failure = fail("SOURCE_CRASH", "源进程运行期异常: " + ((message.error && message.error.message) || "未知错误"));
          if (!settled) {
            finish(failure);
            return;
          }
          this.failPending(failure);
          // 运行期异常后该 isolate 状态不可信，直接回收，避免留下半死进程。
          this.terminateWorker();
          return;
        }
        if (message.type === "fetch") { this.handleFetch(message); return; }
        if (message.type === "result") { this.resolveCall(message); return; }
      });
      worker.on("error", (error) => {
        const failure = error && error.code === "ERR_WORKER_OUT_OF_MEMORY"
          ? fail("SOURCE_OOM", "源脚本内存超限")
          : fail("SOURCE_LOAD", "源脚本执行失败: " + String((error && error.message) || error));
        if (!settled) {
          finish(failure);
          this.failPending(failure);
          return;
        }
        // 已就绪后发生错误（含运行期 OOM）：回收 worker 并让所有在途调用失败。
        if (this.worker === worker) this.terminateWorker();
        this.failPending(failure);
      });
      worker.on("exit", (code) => {
        if (!settled) {
          finish(fail("SOURCE_LOAD", "源进程异常退出: " + code));
          return;
        }
        if (this.worker === worker) {
          this.terminateWorker();
          this.failPending(fail("SOURCE_CRASH", "源进程异常退出: " + code));
        }
      });
    });
  }

  handleFetch(message) {
    const worker = this.worker;
    const proxy = this.proxyProvider ? this.proxyProvider() || "" : "";
    performFetch(message.payload, proxy).then(
      (result) => {
        try {
          if (worker && this.worker === worker) {
            const transfer = result && result.buffer instanceof ArrayBuffer ? [result.buffer] : [];
            worker.postMessage({ type: "fetch-result", id: message.id, ok: true, result: result }, transfer);
          }
        } catch {}
      },
      (error) => {
        const failure = {
          code: (error && error.code) || "HTTP_0",
          message: String((error && error.message) || "网络请求失败"),
        };
        try { if (worker && this.worker === worker) worker.postMessage({ type: "fetch-result", id: message.id, ok: false, error: failure }); } catch {}
      },
    );
  }

  resolveCall(message) {
    const pending = this.pendingCalls.get(message.id);
    if (!pending) return;
    this.pendingCalls.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      const error = new Error(String((message.error && message.error.message) || "源执行失败"));
      error.code = (message.error && message.error.code) || "SOURCE_ERROR";
      this.pushLog("[" + pending.method + "] 失败 " + (Date.now() - pending.started) + "ms: " + error.message);
      pending.reject(error);
      if (this.pendingCalls.size === 0) {
        this.scheduleIdle();
        trimLiveWorkers();
      }
      return;
    }
    this.pushLog("[" + pending.method + "] ok " + (Date.now() - pending.started) + "ms");
    this.lastUsedAt = Date.now();
    const json = message.json;
    if (json == null) {
      pending.resolve(null);
      if (this.pendingCalls.size === 0) {
        this.scheduleIdle();
        trimLiveWorkers();
      }
      return;
    }
    try { pending.resolve(JSON.parse(json)); } catch { pending.resolve(json); }
    if (this.pendingCalls.size === 0) {
      this.scheduleIdle();
      trimLiveWorkers();
    }
  }

  failPending(error) {
    const calls = Array.from(this.pendingCalls.values());
    this.pendingCalls.clear();
    for (const pending of calls) {
      clearTimeout(pending.timer);
      try { pending.reject(error); } catch {}
    }
  }

  terminateWorker() {
    this.clearIdle();
    liveRuntimes.delete(this);
    const worker = this.worker;
    this.worker = null;
    this.readyState = "dead";
    if (!worker) return;
    try { worker.removeAllListeners(); } catch {}
    try {
      const pending = worker.terminate();
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch {}
  }

  async call(method, args = [], timeoutMs = 40000) {
    this.lastUsedAt = Date.now();
    this.activeCalls += 1;
    // 一次调用从 ensure 开始到结果/失败为止都算「活跃」，避免在等待装载的窗口被 worker 池淘汰。
    const release = () => {
      this.activeCalls = Math.max(0, this.activeCalls - 1);
      if (this.activeCalls === 0 && this.pendingCalls.size === 0) {
        this.scheduleIdle();
        trimLiveWorkers();
      }
    };
    try {
      await this.ensure();
      this.clearIdle();
      if (!this.worker || this.readyState !== "ready") throw fail("SOURCE_LOAD", "源运行时不可用");
      const id = ++this.callSeq;
      const started = Date.now();
      const worker = this.worker;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingCalls.delete(id);
          this.pushLog("[" + method + "] 超时 " + (Date.now() - started) + "ms");
          const error = fail("TIMEOUT", "源响应超时: " + method);
          // 只有最后一个在途调用超时才回收 worker；否则仅结束当前请求，避免误伤并发调用。
          if (this.pendingCalls.size === 0) {
            this.terminateWorker();
            this.failPending(error);
          }
          reject(error);
        }, timeoutMs);
        this.pendingCalls.set(id, {
          resolve: (value) => { release(); resolve(value); },
          reject: (error) => { release(); reject(error); },
          timer: timer,
          method: method,
          started: started,
        });
        try {
          worker.postMessage({ type: "invoke", id: id, method: method, args: args });
        } catch (error) {
          clearTimeout(timer);
          this.pendingCalls.delete(id);
          reject(fail("SOURCE_LOAD", "源运行时不可用: " + String((error && error.message) || error)));
        }
      });
    } catch (error) {
      release();
      throw error;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.failPending(fail("SOURCE_LOAD", "源已释放"));
    this.terminateWorker();
  }
}

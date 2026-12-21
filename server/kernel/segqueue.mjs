import { segmentCache } from "./mediacache.mjs";

/**
 * 分片出站调度。
 *
 * 为什么需要：短剧源站对单 IP 带宽有限，且高频并发会触发更狠的限速
 * （单连接从 ~400KB/s 劣化到 ~100KB/s）。播放 miss、服务端预热两条路径都会出站，
 * 不调度时叠加 6-8 并发反而更卡。
 *
 * 三条策略：
 * 1) 全局最多 maxConcurrent 个分片出站，普通请求 FIFO 排队；
 * 2) 同 URL 出站合并（flights），预热与播放不双拉同一片；
 * 3) 预热不排队 —— 无空位直接放弃本轮，把出站让给播放请求。
 */

let maxConcurrent = 3;
let inFlight = 0;
const waiters = [];
const flights = new Map();

export function setConcurrency(value) {
  const num = Number(value);
  if (Number.isFinite(num) && num >= 1) maxConcurrent = Math.min(8, Math.floor(num));
}

export function queueState() {
  return { maxConcurrent, inFlight, waiting: waiters.length, flights: flights.size };
}

function release() {
  inFlight -= 1;
  const next = waiters.shift();
  if (next && inFlight < maxConcurrent) {
    inFlight += 1;
    next();
  }
}

function acquire() {
  return new Promise((resolve) => {
    if (inFlight < maxConcurrent) {
      inFlight += 1;
      resolve();
    } else {
      waiters.push(resolve);
    }
  });
}

/**
 * 取一片并写入缓存。
 *
 * loader(target) 应返回 { contentType, buf } 或 null（失败）。
 * queue=false 用于预热：无空位立即返回，绝不排队。
 */
export function fetchThroughCache(target, loader, { queue = true } = {}) {
  const existing = flights.get(target);
  if (existing) return existing;
  // 预热不排队：没有空位直接放弃，不能让已在途的 flights 留下一个永远 resolved 的占位。
  if (!queue && inFlight >= maxConcurrent) return Promise.resolve();

  const job = (async () => {
    if (queue) await acquire();
    else inFlight += 1;
    try {
      // 先让出一次微任务，确保 job 已登记进 flights；loader 同步抛错时也不会留下过期占位。
      await Promise.resolve();
      if (segmentCache.get(target)) return; // 排队期间已被他人写入
      const result = await loader(target);
      if (!result || !result.buf || !result.buf.length) return;
      segmentCache.set(target, result.contentType || "video/mp2t", result.buf);
    } catch {
      // 失败静默：请求方按原路径重试，只是多一次出站
    } finally {
      release();
      flights.delete(target);
    }
  })();

  flights.set(target, job);
  return job;
}

/**
 * 预热一组分片。
 *
 * 第一片同步等（起播必经路径，等它不增加总起播时长），其余节奏预热。
 * 返回的 Promise 在第一片完成（或超时）后 resolve，不阻塞响应。
 */
export async function prefetchSegments(targets, loader, { firstDeadlineMs = 6000, intervalMs = 150 } = {}) {
  if (!Array.isArray(targets) || targets.length === 0) return;
  await Promise.race([
    fetchThroughCache(targets[0], loader),
    new Promise((resolve) => {
      const timer = setTimeout(resolve, firstDeadlineMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]);

  const rest = targets.slice(1);
  const step = (index) => {
    if (index >= rest.length) return;
    const target = rest[index];
    if (segmentCache.has(target)) {
      step(index + 1);
      return;
    }
    fetchThroughCache(target, loader, { queue: false }).finally(() => {
      const timer = setTimeout(() => step(index + 1), intervalMs);
      if (typeof timer.unref === "function") timer.unref();
    });
  };
  step(0);
}

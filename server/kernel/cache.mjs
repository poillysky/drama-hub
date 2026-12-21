/**
 * 进程内缓存：同一 key 并发只打一次源站，过期即失效。
 * 缓存内容都是可重算的，所以淘汰策略只需「别无限涨」。
 */
const store = new Map();
const inflight = new Map();
const MAX_ENTRIES = 600;

export function cacheGet(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expires && hit.expires < Date.now()) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

export function cacheSet(key, value, ttl) {
  if (store.size >= MAX_ENTRIES) {
    // 简单淘汰：清掉最早写入的一批，够用
    let index = 0;
    for (const old of store.keys()) {
      store.delete(old);
      if (++index > 100) break;
    }
  }
  store.set(key, { value, expires: ttl ? Date.now() + ttl : 0 });
}

/** 带缓存取数。 */
export async function cached(key, ttl, loader) {
  const hit = cacheGet(key);
  if (hit) return hit;
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    try {
      const value = await loader();
      cacheSet(key, value, ttl);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, job);
  return job;
}

/** 手动失效（源站更新后清缓存用）。 */
export function cacheDrop(prefix) {
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) store.delete(key);
  }
}

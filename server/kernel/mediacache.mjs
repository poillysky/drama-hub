/**
 * 媒体 LRU 缓存：封面小图 + 视频分片。
 *
 * 两个缓存同构，只是容量与 TTL 不同：
 * - 封面：一屏几十张，出站 0.5-1s/张，命中率极高；
 * - 分片：重播 / 拖动回看 / 连播下一集都重复拉同一片，命中后 2ms 返回。
 *
 * 淘汰：写入前按「条目数 + 总字节」双上限从队首（最久未用）淘汰。
 * 命中后把条目移到队尾，维持 LRU 顺序（Map 保证插入序）。
 */

const MB = 1024 * 1024;

function createLruCache({ maxItems, maxBytes, ttlMs, maxOne }) {
  const store = new Map();
  let bytes = 0;
  let hits = 0;
  let misses = 0;

  const cache = {
    limits: { maxItems, maxBytes, ttlMs, maxOne },

    get(key) {
      const hit = store.get(key);
      if (!hit) {
        misses += 1;
        return null;
      }
      if (Date.now() > hit.expiresAt) {
        store.delete(key);
        bytes -= hit.bytes;
        misses += 1;
        return null;
      }
      store.delete(key);
      store.set(key, hit);
      hits += 1;
      return hit;
    },

    has(key) {
      const hit = store.get(key);
      if (!hit) return false;
      if (Date.now() > hit.expiresAt) {
        store.delete(key);
        bytes -= hit.bytes;
        return false;
      }
      return true;
    },

    set(key, contentType, buf) {
      if (!buf || buf.length === 0) return;
      if (cache.limits.maxOne > 0 && buf.length > cache.limits.maxOne) return;
      const old = store.get(key);
      if (old) {
        store.delete(key);
        bytes -= old.bytes;
      }
      while (
        store.size > 0 &&
        (store.size + 1 > cache.limits.maxItems || bytes + buf.length > cache.limits.maxBytes)
      ) {
        const oldest = store.keys().next().value;
        const evict = store.get(oldest);
        store.delete(oldest);
        bytes -= evict.bytes;
      }
      if (cache.limits.maxItems <= 0 || cache.limits.maxBytes <= 0) return;
      store.set(key, {
        buf,
        contentType,
        bytes: buf.length,
        expiresAt: Date.now() + cache.limits.ttlMs,
      });
      bytes += buf.length;
    },

    configure({ maxItems: items, maxBytes: limit, ttlMs: ttl }) {
      if (Number.isFinite(items) && items >= 0) cache.limits.maxItems = items;
      if (Number.isFinite(limit) && limit >= 0) cache.limits.maxBytes = limit;
      if (Number.isFinite(ttl) && ttl >= 0) cache.limits.ttlMs = ttl;
      while (store.size > cache.limits.maxItems || bytes > cache.limits.maxBytes) {
        if (store.size === 0) break;
        const oldest = store.keys().next().value;
        const evict = store.get(oldest);
        store.delete(oldest);
        bytes -= evict.bytes;
      }
    },

    clear() {
      store.clear();
      bytes = 0;
    },

    stats() {
      const total = hits + misses;
      return {
        entries: store.size,
        bytes,
        hits,
        misses,
        hitRate: total ? Math.round((hits / total) * 1000) / 1000 : 0,
        maxItems: cache.limits.maxItems,
        maxBytes: cache.limits.maxBytes,
        ttlMs: cache.limits.ttlMs,
      };
    },
  };

  return cache;
}

export const imageCache = createLruCache({
  maxItems: 600,
  maxBytes: 256 * MB,
  ttlMs: 6 * 60 * 60 * 1000,
  maxOne: 1 * MB,
});

export const segmentCache = createLruCache({
  maxItems: 240,
  maxBytes: 512 * MB,
  ttlMs: 30 * 60 * 1000,
  maxOne: 8 * MB,
});

/** 设置页改了容量/并发后热更新，不必重启。 */
export function configureCaches(network) {
  if (!network) return;
  if (Number.isFinite(network.imageCacheMB)) {
    imageCache.configure({ maxBytes: Math.round(network.imageCacheMB * MB) });
  }
  if (Number.isFinite(network.segmentCacheMB)) {
    segmentCache.configure({ maxBytes: Math.round(network.segmentCacheMB * MB) });
  }
  if (Number.isFinite(network.segmentCacheTTLMin)) {
    segmentCache.configure({ ttlMs: Math.round(network.segmentCacheTTLMin * 60 * 1000) });
  }
}

export function cacheStats() {
  return { image: imageCache.stats(), segment: segmentCache.stats() };
}

export function clearCache(which = "all") {
  if (which === "image" || which === "all") imageCache.clear();
  if (which === "segment" || which === "all") segmentCache.clear();
  return cacheStats();
}

/**
 * 分片是否值得缓存。
 *
 * 短剧源的分片地址普遍带签名 query（?md=...&c=...），不能因为「有 ?」就放弃缓存：
 * 同一集内这些参数在有效期内稳定，过期后 URL 变化只会变成新 key，不会命中旧内容。
 * 判断只看 pathname 后缀 + content-type，m3u8 必须整份透传重写，绝不进分片缓存。
 */
export function isCacheableSegment(target, contentType) {
  const type = String(contentType || "");
  if (type.includes("mpegurl") || type.includes("mpegURL")) return false;
  let pathname = "";
  try {
    pathname = new URL(target).pathname;
  } catch {
    pathname = String(target).split("?")[0];
  }
  if (/\.m3u8$/i.test(pathname)) return false;
  return /\.(ts|m4s|mp4|aac|key)$/i.test(pathname) || type.includes("video/mp2t");
}

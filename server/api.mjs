import { handleStream } from "./stream.mjs";
import { handleCover, isEncryptedCover, signCover } from "./cover.mjs";
import { handleBrand } from "./brand.mjs";
import { handleHongguoStream, resolveHongguoTier, resetHongguo } from "./hongguo.mjs";
import { searchHongguo, detailHongguo, homeHongguo, categoryHongguo } from "./hongguo-sdk.mjs";
import { issueToken } from "./kernel/token.mjs";
import { baseUrlOf } from "./kernel/playlist.mjs";
import { fetchSourceCode } from "./sources.mjs";
import { fail, statusOf, publicMessage } from "./kernel/errors.mjs";
import { getSettings, patchSettings, resetSettings } from "./kernel/settings.mjs";
import { cacheStats, clearCache, configureCaches } from "./kernel/mediacache.mjs";
import { setConcurrency, queueState } from "./kernel/segqueue.mjs";
import { workerPoolStats } from "./kernel/sandbox/runtime.mjs";
import { createRex } from "./rex.mjs";

const APP_NAME = "聚合短剧";
const APP_VERSION = "1.0.8";
const MAX_BODY = 2 * 1024 * 1024;
const PRIVATE_CODE = String(process.env.PRIVATE_ACCESS_CODE || "");

export function createApi({ registry, plugins }) {
  const rex = createRex({
    registry,
    appVersion: APP_VERSION,
    loadHome: (id) => homeSource(registry, id),
    normalizeHome,
  });
  return async function handle(req, res, url) {
    const route = url.pathname.replace(/^\/api/, "") || "/";
    try {
      if (route === "/health") return sendJson(res, 200, { ok: true, name: APP_NAME, version: APP_VERSION });

      if (route === "/rex/link" && req.method === "GET") {
        return sendJson(res, 200, rex.link(req));
      }
      if (route === "/rex/widget.js" && req.method === "GET") {
        const js = await rex.widgetJs(req);
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
          "content-disposition": 'inline; filename="DramaHub-Rex.js"',
        });
        return res.end(js);
      }
      if (route === "/rex/widgets.rex" && req.method === "GET") {
        res.setHeader("access-control-allow-origin", "*");
        res.setHeader("cache-control", "no-store");
        return sendJson(res, 200, rex.widgetsRex(req));
      }

      if (route === "/settings" && req.method === "GET") {
        return sendJson(res, 200, { settings: getSettings() });
      }
      if (route === "/settings" && (req.method === "PATCH" || req.method === "POST")) {
        const body = await readBody(req);
        if (body && body.reset === true) {
          const settings = resetSettings();
          applyRuntimeSettings(settings);
          return sendJson(res, 200, { settings });
        }
        const settings = patchSettings(body);
        applyRuntimeSettings(settings);
        return sendJson(res, 200, { settings });
      }

      if (route === "/cache" && req.method === "GET") {
        return sendJson(res, 200, {
          cache: cacheStats(),
          queue: queueState(),
          workers: workerPoolStats(),
          memory: memorySnapshot(),
        });
      }
      if (route === "/cache" && req.method === "POST") {
        const body = await readBody(req);
        const which = String(body.which || "all");
        return sendJson(res, 200, { cache: clearCache(which) });
      }

      if (route === "/sources" && req.method === "GET") {
        return sendJson(res, 200, { sources: registry.list() });
      }
      if (route === "/sources/sync" && req.method === "POST") {
        const sync = await registry.syncRepo();
        if (sync.ok && !sync.skipped) await registry.scan();
        return sendJson(res, 200, { sync, sources: registry.list() });
      }
      if (route === "/sources" && req.method === "POST") {
        const body = await readBody(req);
        const url = String(body.url || "").trim();
        let code = String(body.code || "");
        if (!code && url) {
          const fetched = await fetchSourceCode(url, { timeout: 20000 });
          if (fetched.status < 200 || fetched.status >= 300) throw fail("UPSTREAM", `下载源失败: HTTP ${fetched.status}`);
          code = fetched.text();
        }
        if (!code.trim()) throw fail("BAD_INPUT", "缺少源文件：请选择文件或填写链接");
        const row = await registry.add(code, { url });
        return sendJson(res, 200, { source: row });
      }

      if (route === "/plugins" && req.method === "GET") {
        return sendJson(res, 200, { plugins: plugins.list() });
      }
      if (route === "/plugins/sync" && req.method === "POST") {
        const sync = await plugins.syncRepo();
        if (sync.ok && !sync.skipped) await plugins.scan();
        return sendJson(res, 200, { sync, plugins: plugins.list() });
      }
      if (route === "/plugins" && req.method === "POST") {
        const body = await readBody(req);
        const code = String(body.code || "");
        if (!code.trim()) throw fail("BAD_INPUT", "缺少插件文件内容");
        if (!/export\s+default/.test(code)) {
          throw fail("BAD_INPUT", "插件必须是 export default { fetch(request, env, ctx) } 形态");
        }
        // name 是展示名（取上传文件名，可含中文）；id 仅作内部标识与挂载路径。
        const name = String(body.name || "").trim().replace(/\.js$/i, "");
        const id = String(body.id || name || "").trim().replace(/\.js$/i, "");
        if (!/^[\w.\-]+$/.test(id)) throw fail("BAD_INPUT", "插件名只能用字母、数字、下划线、点、横线");
        return sendJson(res, 200, { plugin: await plugins.install(id, code, name) });
      }
      const pluginAction = /^\/plugins\/([\w.\-]+)\/(enable|reload|key|update)$/.exec(route);
      if (pluginAction && req.method === "POST") {
        const id = pluginAction[1];
        if (pluginAction[2] === "reload") {
          const row = await plugins.reload(id);
          if (!row) throw fail("NOT_FOUND", "插件不存在: " + id);
          return sendJson(res, 200, { plugin: row });
        }
        if (pluginAction[2] === "update") {
          const result = await plugins.update(id);
          if (!result) throw fail("NOT_FOUND", "插件不存在: " + id);
          return sendJson(res, 200, result);
        }
        const body = await readBody(req);
        if (pluginAction[2] === "key") {
          const row = await plugins.setKey(id, body.key);
          if (!row) throw fail("NOT_FOUND", "插件不存在: " + id);
          return sendJson(res, 200, { plugin: row });
        }
        const row = await plugins.setEnabled(id, body.enabled !== false);
        if (!row) throw fail("NOT_FOUND", "插件不存在: " + id);
        return sendJson(res, 200, { plugin: row });
      }

      if (route === "/stream") {
        return await handleStream(req, res, url);
      }

      if (route === "/cover") {
        return await handleCover(req, res, url);
      }

      if (route === "/brand") {
        return await handleBrand(req, res, url, registry);
      }

      // 红果加密流：宿主侧解密后按 Range 回吐（源沙箱访问不到本机，只能宿主做）。
      if (route === "/hg/stream") {
        return await handleHongguoStream(req, res, url, { proxy: registry.proxyUrlFor("hongguo") });
      }
      // 手动重置某集的降级状态：清 worker 缓存与已解密的明文，下次重新从最高档试起。
      if (route === "/hg/reset" && req.method === "POST") {
        const vid = requireParam(url, "vid");
        return sendJson(res, 200, await resetHongguo(vid));
      }

      const sourceAction = /^\/sources\/([\w.\-]+)(?:\/(enable|probe|update|proxy))?$/.exec(route);
      if (sourceAction) {
        const id = sourceAction[1];
        if (req.method === "DELETE" && !sourceAction[2]) {
          return sendJson(res, 200, await registry.remove(id));
        }
        if (req.method === "POST" && sourceAction[2] === "enable") {
          const body = await readBody(req);
          return sendJson(res, 200, { source: await registry.setEnabled(id, body.enabled !== false) });
        }
        if (req.method === "POST" && sourceAction[2] === "proxy") {
          const body = await readBody(req);
          return sendJson(res, 200, { source: await registry.setProxy(id, body.enabled !== false) });
        }
        if (req.method === "POST" && sourceAction[2] === "probe") {
          return sendJson(res, 200, { probe: await registry.probe(id) });
        }
        if (req.method === "POST" && sourceAction[2] === "update") {
          return sendJson(res, 200, await registry.update(id));
        }
      }

      if (route === "/home") {
        const tier = url.searchParams.get("tier") || "serious";
        const single = url.searchParams.get("source");
        if (single) {
          // 单源首页按源自身 tier 校验，不能信任 query 里的 tier（可被伪造成 serious 绕过访问码）。
          guardPrivate(req, sourceTier(registry, single));
          const home = await homeSource(registry, single);
          return sendJson(res, 200, { sources: [{ source: sourceOf(registry, single), home: normalizeHome(home) }] });
        }
        guardPrivate(req, tier);
        const rows = registry.list({ tier, includeDisabled: false });
        const settled = await Promise.allSettled(
          rows.map(async (row) => ({ source: row, home: normalizeHome(await homeSource(registry, row.id)) })),
        );
        const sources = [];
        const errors = [];
        settled.forEach((item, index) => {
          const row = rows[index];
          if (item.status === "fulfilled") sources.push(item.value);
          else errors.push({ id: row.id, name: row.name, message: publicMessage(item.reason) });
        });
        return sendJson(res, 200, { tier, sources, errors });
      }

      if (route === "/category") {
        const source = requireParam(url, "source");
        const tid = url.searchParams.get("tid") || "";
        const page = Number(url.searchParams.get("page")) || 1;
        guardPrivate(req, sourceTier(registry, source));
        const filter = parseFilter(url.searchParams);
        const data = await categorySource(registry, source, tid, page, filter);
        return sendJson(res, 200, normalizePage(source, data, req));
      }

      if (route === "/search") {
        const source = url.searchParams.get("source") || "";
        const word = String(url.searchParams.get("wd") || "").trim();
        const page = Number(url.searchParams.get("page")) || 1;
        // source=all（或缺省）= 聚合搜索：一次并行问所有启用的源，结果按源分组。
        if (!source || source === "all") {
          const tier = url.searchParams.get("tier") || "serious";
          guardPrivate(req, tier);
          return sendJson(res, 200, await searchAll(req, registry, word, page, tier));
        }
        guardPrivate(req, sourceTier(registry, source));
        return sendJson(res, 200, await searchSource(req, registry, source, word, page));
      }

      if (route === "/detail") {
        const source = requireParam(url, "source");
        const id = stripSourcePrefix(source, requireParam(url, "id"));
        guardPrivate(req, sourceTier(registry, source));
        const data = await detailSource(registry, source, id);
        return sendJson(res, 200, normalizeDetail(registry, source, data, req));
      }

      if (route === "/play") {
        const source = requireParam(url, "source");
        const flag = url.searchParams.get("flag") || "";
        const id = requireParam(url, "id");
        guardPrivate(req, sourceTier(registry, source));
        const data = await registry.call(source, "play", [flag, id, []], 30000);
        return sendJson(res, 200, await buildPlay(req, registry, source, data, url.searchParams.get("tier")));
      }

      throw fail("NOT_FOUND", "接口不存在: " + url.pathname);
    } catch (error) {
      const code = (error && error.code) || "UPSTREAM";
      sendJson(res, statusOf(code), { error: publicMessage(error), code });
    }
  };
}

/* ---------------- 红果宿主通道 ---------------- */

// 红果官网搜索 JSON 被安全壳拦截、详情 SSR 只给少量免费分集：
// 优先走宿主封装的 openhongguo SDK 取搜索与完整分集，失败再回落源脚本自身实现。
async function searchSource(req, registry, source, word, page) {
  if (source === "hongguo") {
    try {
      const data = await searchHongguo(word, page);
      if (data.list.length || Number(page) === 1) return normalizePage(source, data, req);
    } catch {
      /* SDK 不可用时回落官网实现 */
    }
  }
  const data = await registry.call(source, "search", [word, false, page]);
  return normalizePage(source, data, req);
}

async function detailSource(registry, source, id) {
  if (source === "hongguo") {
    try {
      const data = await detailHongguo(id);
      if (data && data.list && data.list.length) return data;
    } catch {
      /* SDK 不可用时回落官网 SSR */
    }
  }
  return await registry.call(source, "detail", [id]);
}

async function homeSource(registry, source) {
  if (source === "hongguo") {
    try {
      return await homeHongguo();
    } catch {
      /* SDK 不可用时回落官网 SSR */
    }
  }
  return await registry.call(source, "home", [{}]);
}

async function categorySource(registry, source, tid, page, filter) {
  if (source === "hongguo") {
    try {
      const data = await categoryHongguo(tid, page, filter);
      if (data) return data;
    } catch {
      /* SDK 不可用时回落官网 SSR */
    }
  }
  return await registry.call(source, "category", [tid, page, filter, {}]);
}

/* ---------------- 归一化 ---------------- */

// 设置改动后立刻生效的部分：缓存容量、分片并发。其余（主题等）纯前端消费。
function applyRuntimeSettings(settings) {
  if (!settings) return;
  configureCaches(settings.network);
  setConcurrency(settings.network && settings.network.segConcurrency);
}

function sourceOf(registry, id) {
  const row = registry.row(id);
  if (!row) throw fail("NOT_FOUND", "源不存在: " + id);
  return row;
}

function sourceTier(registry, id) {
  return sourceOf(registry, id).tier;
}

function stripSourcePrefix(source, id) {
  const prefix = source + ":";
  return String(id).startsWith(prefix) ? String(id).slice(prefix.length) : String(id);
}

// /category 的筛选参数统一走 f_<key>=<value>，还原成源侧 filter 对象。
// 前端同一上游参数名可能对应多个维度（七猫 4 组 tag_id、西饭 5 组 category），
// 因此允许写成 f_<key>@<slot>=<value>：剥掉槽位后按 key 归并，同一 key 只保留最后一个。
function parseFilter(params) {
  const filter = {};
  for (const [name, value] of params) {
    if (!name.startsWith("f_")) continue;
    const raw = name.slice(2);
    const key = raw.split("@")[0];
    if (!key || value == null || value === "") continue;
    filter[key] = value;
  }
  return filter;
}

// 聚合搜索：并行问所有启用的源，任一源失败不拖垮其他源。
// 只搜指定 tier（默认正经区），不跨 tier 混搜，避免私密区结果漏到公开页。
async function searchAll(req, registry, word, page, tier) {
  if (!word) throw fail("BAD_INPUT", "缺少搜索关键词");
  const rows = registry.list({ tier, includeDisabled: false });
  const settled = await Promise.allSettled(
    rows.map(async (row) => ({
      source: row.id,
      name: row.name,
      icon: row.icon || "",
      ...(await searchSource(req, registry, row.id, word, page)),
    })),
  );
  const groups = [];
  const errors = [];
  settled.forEach((item, index) => {
    if (item.status === "fulfilled") {
      if (item.value.items.length) groups.push(item.value);
    } else {
      errors.push({ id: rows[index].id, name: rows[index].name, message: publicMessage(item.reason) });
    }
  });
  return { scope: "all", wd: word, page, groups, errors };
}

// 把各源松散的 home() 统一成 class / filters / rankings 三块，缺的补空数组。
function normalizeHome(home) {
  const raw = home || {};
  const classes = Array.isArray(raw.class) ? raw.class : Array.isArray(raw.classes) ? raw.classes : [];
  return {
    class: classes
      .map((row) => ({
        type_id: String((row && (row.type_id != null ? row.type_id : row.id)) ?? ""),
        type_name: String((row && (row.type_name || row.name)) || ""),
      }))
      .filter((row) => row.type_id && row.type_name),
    filters: normalizeFilters(raw.filters),
    rankings: normalizeRankings(raw.rankings),
  };
}

// 兼容两种写法：[{key,name,options:[{value,name}]}] 与 { key: [{value,name}] }。
function normalizeFilters(raw) {
  const groups = [];
  if (Array.isArray(raw)) {
    for (const group of raw) {
      if (!group || typeof group !== "object") continue;
      const key = String(group.key || group.name || "");
      if (!key) continue;
      groups.push({ key, name: String(group.name || group.label || key), options: group.options, types: group.types });
    }
  } else if (raw && typeof raw === "object") {
    for (const key of Object.keys(raw)) groups.push({ key, name: key, options: raw[key] });
  }
  return groups
    .map((group) => {
      const seen = new Set();
      const options = (Array.isArray(group.options) ? group.options : [])
        .map((option) => ({
          value: String((option && (option.value != null ? option.value : option.id)) ?? ""),
          name: String((option && (option.name || option.label || option.value)) || ""),
        }))
        .filter((option) => {
          if (!option.value || seen.has(option.value)) return false;
          seen.add(option.value);
          return true;
        });
      const row = { key: group.key, name: group.name, options };
      // types 是可选的分类作用域：声明后前端只在该分类下显示这个维度。
      const types = (Array.isArray(group.types) ? group.types : [])
        .map((type) => String(type || ""))
        .filter(Boolean);
      if (types.length) row.types = types;
      return row;
    })
    .filter((group) => group.options.length > 0);
}

function normalizeRankings(raw) {
  const rows = Array.isArray(raw) ? raw : [];
  return rows
    .map((row) => ({
      id: String((row && (row.id != null ? row.id : row.tid)) ?? ""),
      name: String((row && (row.name || row.title)) || ""),
    }))
    .filter((row) => row.id && row.name);
}

function normalizeItem(source, item, req) {
  const rawId = item && (item.vod_id != null ? item.vod_id : item.id);
  return {
    id: source + ":" + String(rawId == null ? "" : rawId),
    source,
    name: String((item && (item.vod_name || item.name)) || ""),
    pic: coverUrl(req, String((item && (item.vod_pic || item.pic)) || "")),
    remarks: String((item && (item.vod_remarks || item.remarks)) || ""),
  };
}

// 黄果 AI 的封面是 AES 加密图，交给后端 /api/cover 解密后再给前端。
// 配置私密访问码时附带封面签名，/api/cover 校验通过才解密。
function coverUrl(req, pic) {
  if (!pic || !isEncryptedCover(pic)) return pic;
  const sig = signCover(pic);
  return `${baseUrlOf(req)}/api/cover?u=${encodeURIComponent(pic)}` + (sig ? `&k=${sig}` : "");
}

function normalizePage(source, data, req) {
  const list = Array.isArray(data && data.list) ? data.list : [];
  return {
    source,
    page: Number(data && data.page) || 1,
    hasMore: Boolean(data && data.hasMore),
    items: list.map((item) => normalizeItem(source, item, req)),
  };
}

function parseEpisodes(raw) {
  const text = String(raw || "");
  if (!text) return [];
  const route = text.split("$$$")[0];
  return route
    .split("#")
    .map((segment, index) => {
      const part = segment.trim();
      if (!part) return null;
      const cut = part.indexOf("$");
      if (cut < 0) return { name: "第" + (index + 1) + "集", id: part };
      return { name: part.slice(0, cut) || "第" + (index + 1) + "集", id: part.slice(cut + 1) };
    })
    .filter(Boolean);
}

function normalizeDetail(registry, source, data, req) {
  const item = Array.isArray(data && data.list) ? data.list[0] : data;
  if (!item || (item.vod_id == null && item.id == null)) throw fail("EMPTY", "源没有返回详情");
  // CatPaw 用 $$$ 分隔多条播放线路：vod_play_from 是线路名、vod_play_url 是各线路的集数。
  // 只取第一条会丢掉「线路2/1080P」这类备用源，播放失败时无路可退。
  const routes = parseRoutes(item.vod_play_from, item.vod_play_url);
  const first = routes[0] || { name: "", episodes: [] };
  return {
    id: source + ":" + String(item.vod_id != null ? item.vod_id : item.id),
    source,
    name: String(item.vod_name || item.name || ""),
    pic: coverUrl(req, String(item.vod_pic || item.pic || "")),
    desc: String(item.vod_content || item.desc || ""),
    remarks: String(item.vod_remarks || item.remarks || ""),
    // flag 是源侧线路标识（play(flag, id) 用它选线路），必须是单条线路名而不是 $$$ 原串。
    flag: first.name,
    episodes: first.episodes,
    routes,
  };
}

function parseRoutes(rawFrom, rawUrl) {
  const urls = String(rawUrl || "").split("$$$");
  const names = String(rawFrom || "").split("$$$");
  const routes = [];
  urls.forEach((segment, index) => {
    const episodes = parseEpisodes(segment);
    if (!episodes.length) return;
    routes.push({
      name: String(names[index] || "").trim() || "线路" + (index + 1),
      episodes,
    });
  });
  return routes;
}

async function buildPlay(req, registry, source, data, tier) {
  // 本地流：源只回 vid，宿主优先走原生 App 取流 + CENC 解密，失败才回落官网 360P。
  if (data && data.local === true) {
    // 手动切档：tier 由前端透传，拼进本地流地址；不传则自动（高码率优先逐档降级）。
    const wanted = String(tier || "").trim();
    const target = new URL(baseUrlOf(req) + String(data.url || ""));
    if (wanted) target.searchParams.set("tier", wanted);
    const proxy = registry.proxyUrlFor(source);
    let actual = "";
    try {
      // 手动切档也要按实际可用档位回传 quality：请求 720p 但源没有该档时会退回可用最高档。
      actual = await resolveHongguoTier(data.vid, wanted, proxy);
    } catch (error) {
      const fallback = String(data.fallbackUrl || "");
      if (!fallback) throw error;
      const header = data.header || {};
      const referer = header.Referer || header.referer || "";
      const userAgent = header["User-Agent"] || header["user-agent"] || "";
      const token = issueToken({
        source,
        url: fallback,
        referer,
        cookie: "",
        userAgent,
        cdnHeaders: {},
        proxy,
        hosts: [new URL(fallback).hostname],
      });
      return {
        url: `${baseUrlOf(req)}/api/stream?t=${token}&u=${encodeURIComponent(fallback)}`,
        directUrl: fallback,
        source,
        noDirect: false,
        quality: "360p",
        degraded: true,
      };
    }
    return {
      url: target.toString(),
      directUrl: "",
      source,
      noDirect: true,
      quality: actual,
      degraded: Boolean(data.degraded || (wanted && actual && actual !== wanted)),
    };
  }
  const direct = String((data && data.url) || "");
  if (!/^https?:\/\//i.test(direct)) throw fail("NO_URL", "源没有返回可播放地址");
  const header = (data && data.header) || {};
  const referer = header.Referer || header.referer || "";
  const cookie = header.Cookie || header.cookie || "";
  const userAgent = header["User-Agent"] || header["user-agent"] || "";
  const cdnHeaders = {};
  for (const key of ["x-cdn-auth", "x-cdn-app"]) {
    const value = header[key] || header[key.toUpperCase()] || "";
    if (value) cdnHeaders[key] = String(value);
  }
  const token = issueToken({
    source,
    url: direct,
    referer,
    cookie,
    userAgent,
    cdnHeaders,
    proxy: registry.proxyUrlFor(source),
    hosts: [new URL(direct).hostname],
  });
  const proxy = `${baseUrlOf(req)}/api/stream?t=${token}&u=${encodeURIComponent(direct)}`;
  // quality/degraded 由源自己回传（如红果高码率空包降到 360P），前端据此提示。
  return {
    url: proxy,
    directUrl: direct,
    source,
    noDirect: Boolean(registry.get(source)?.meta.noDirect),
    quality: String((data && data.tier) || ""),
    degraded: Boolean(data && data.degraded),
  };
}

/* ---------------- 输入输出 ---------------- */

function guardPrivate(req, tier) {
  if (!PRIVATE_CODE || tier !== "private") return;
  const sent = String(req.headers["x-access-code"] || "");
  if (sent !== PRIVATE_CODE) throw fail("UNAUTHORIZED", "私密区访问码不正确");
}

function memorySnapshot() {
  const usage = process.memoryUsage();
  const mb = (value) => Math.round(value / 1048576);
  return {
    rssMB: mb(usage.rss),
    heapUsedMB: mb(usage.heapUsed),
    heapTotalMB: mb(usage.heapTotal),
    externalMB: mb(usage.external),
    arrayBuffersMB: mb(usage.arrayBuffers),
  };
}

function requireParam(url, name) {
  const value = url.searchParams.get(name);
  if (!value) throw fail("BAD_INPUT", "缺少参数: " + name);
  return value;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(fail("TOO_BIG", "请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(fail("BAD_JSON", "请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

export function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 红果官方 App 数据通道（openhongguo SDK）。
 *
 * 官网搜索 JSON 接口已被安全壳拦成 444，详情页 SSR 只暴露少量免费分集；
 * 这里用匿名 SDK 补全「搜索」与「完整分集目录」，播放仍走公开 360P 源。
 * SDK 按需加载：依赖缺失或上游异常时由调用方回落到源脚本自身的官网实现。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(HERE, "..", "data");
const PROFILE_FILE = path.join(DATA_DIR, "openhongguo-device.json");

const SEARCH_TTL = 5 * 60 * 1000;
const SEARCH_MAX = 24;
const PAGE_SIZE = 20;
const EPISODE_PAGE_SIZE = 100;
const EPISODE_MAX = 6000;
const CATALOG_TTL = 5 * 60 * 1000;
const CATALOG_MAX = 24;
const PANEL_TTL = 10 * 60 * 1000;

const GENRE_BY_ROUTE = {
  "real-drama": "short_play",
  "comic-drama": "comic_series",
  "ai-drama": "ai_series",
};
const RANKS = [
  { id: "rank:hot-drama", name: "热播总榜", query: { content: "all", board: "ranklist_hot_play_sc" } },
  { id: "rank:hot-real-drama", name: "真人剧热播榜", query: { content: "human" } },
  { id: "rank:hot-comic-drama", name: "漫剧热播榜", query: { content: "comic_series_rank" } },
  { id: "rank:hot-ai-drama", name: "AI剧热播榜", query: { content: "ai_playlet" } },
];
const RANK_BY_ID = new Map(RANKS.map((row) => [row.id, row]));

const searchStates = new Map();
const catalogStates = new Map();
const panelCache = new Map();
let clientPromise = null;

async function getClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      const { createClient } = await import("openhongguo");
      await fs.mkdir(DATA_DIR, { recursive: true });
      return createClient({
        profile: PROFILE_FILE,
        timeoutMs: 20000,
        retryAttempts: 2,
        // 搜索/分集只读匿名额度，设备被拒时最多换一台即可，避免消耗过多注册额度。
        deviceResets: 1,
        log: (line) => console.log("[hongguo-sdk] " + line),
      });
    })().catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

// fqnovelpic 的签名封面多为 HEIC，浏览器无法解码；用同一图片 hash 重建 byteimg JPEG。
function normalizeCover(value) {
  const raw = value == null ? "" : String(value).trim();
  if (!raw) return "";
  const match = raw.match(/\/novel-pic\/([0-9a-f]{32})/i);
  if (match && (/fqnovelpic\.com/i.test(raw) || /\.heic(?:\?|$)/i.test(raw))) {
    return `https://p3-novel.byteimg.com/novel-pic/${match[1]}~tplv-shrink:640:0.image`;
  }
  return raw;
}

function text(value) {
  return value == null ? "" : String(value);
}

function toSearchItem(series) {
  const raw = series || {};
  const id = text(raw.id).trim();
  if (!/^\d+$/.test(id)) return null;
  const name = text(raw.title).trim();
  if (!name) return null;
  const count = Number(raw.episode_count) || 0;
  const remarks = [];
  if (text(raw.right_text).trim()) remarks.push(text(raw.right_text).trim());
  else if (count > 0) remarks.push("全" + count + "集");
  return {
    vod_id: id,
    vod_name: name,
    vod_pic: normalizeCover(raw.cover_url),
    vod_remarks: remarks.join(" · "),
  };
}

/**
 * 搜索一页：SDK 用游标分页，这里按关键词缓存已翻过的页，
 * 支持前端传 page=1/2/...，不额外暴露游标。
 */
export async function searchHongguo(keyword, page = 1) {
  const kw = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  const target = Math.max(1, Number(page) || 1);
  if (!kw) return { page: 1, hasMore: false, list: [] };

  let state = searchStates.get(kw);
  if (state && Date.now() - state.at > SEARCH_TTL) {
    searchStates.delete(kw);
    state = null;
  }
  if (!state) {
    state = { at: Date.now(), pages: new Map(), cursor: "", hasMore: true, seen: new Set() };
    searchStates.set(kw, state);
    while (searchStates.size > SEARCH_MAX) searchStates.delete(searchStates.keys().next().value);
  }

  const client = await getClient();
  while (state.pages.size < target && state.hasMore) {
    const nextPage = state.pages.size + 1;
    const previousCursor = state.cursor;
    const result = await client.search(kw, {
      pageSize: PAGE_SIZE,
      ...(previousCursor ? { cursor: previousCursor } : {}),
    });
    const rawItems = Array.isArray(result && result.items) ? result.items : [];
    // 上游不同页会重复返回同一部剧，按 series id 跨页去重。
    const items = rawItems.filter((item) => {
      const id = text(item && item.id);
      if (!/^\d+$/.test(id) || state.seen.has(id)) return false;
      state.seen.add(id);
      return true;
    });
    const nextCursor = text(result && result.cursor);
    state.pages.set(nextPage, { items, hasMore: Boolean(result && result.has_more) });
    state.cursor = nextCursor;
    state.hasMore = Boolean(result && result.has_more && rawItems.length > 0 && nextCursor && nextCursor !== previousCursor);
    state.at = Date.now();
    if (!rawItems.length) break;
  }

  const current = state.pages.get(target);
  const list = ((current && current.items) || []).map(toSearchItem).filter(Boolean);
  return {
    page: target,
    hasMore: Boolean(current && current.hasMore),
    list,
  };
}

function toCatalogVod(series) {
  const raw = series || {};
  const id = text(raw.id !== undefined ? raw.id : raw.series_id).trim();
  if (!/^\d+$/.test(id)) return null;
  const name = text(raw.title || raw.series_title).trim();
  if (!name) return null;
  const count = Number(raw.episode_count || raw.episode_cnt) || 0;
  const tag = text(raw.tag).trim();
  const remarks = [];
  if (tag) remarks.push(tag);
  if (count > 0) remarks.push("全" + count + "集");
  return {
    vod_id: id,
    vod_name: name,
    vod_pic: normalizeCover(raw.cover_url || raw.cover),
    vod_remarks: remarks.join(" · "),
  };
}

function catalogStateKey(kind, key) {
  return kind + "\0" + key;
}

async function loadCatalogPage(kind, key, target, loader) {
  const stateKey = catalogStateKey(kind, key);
  let state = catalogStates.get(stateKey);
  if (state && Date.now() - state.at > CATALOG_TTL) {
    catalogStates.delete(stateKey);
    state = null;
  }
  if (!state) {
    state = { at: Date.now(), pages: new Map(), cursor: "", hasMore: true, seen: new Map() };
    catalogStates.set(stateKey, state);
    while (catalogStates.size > CATALOG_MAX) catalogStates.delete(catalogStates.keys().next().value);
  }
  while (state.pages.size < target && state.hasMore) {
    const previousCursor = state.cursor;
    const result = await loader(previousCursor);
    const rawItems = Array.isArray(result && result.items) ? result.items : [];
    const fresh = [];
    for (const raw of rawItems) {
      const id = text(raw && (raw.id !== undefined ? raw.id : raw.series_id)).trim();
      if (!/^\d+$/.test(id) || state.seen.has(id)) continue;
      const mapped = toCatalogVod(raw);
      if (!mapped) continue;
      state.seen.set(id, true);
      fresh.push(mapped);
    }
    const nextCursor = text(result && result.cursor);
    state.pages.set(state.pages.size + 1, { items: fresh, hasMore: Boolean(result && result.has_more) });
    state.cursor = nextCursor;
    state.hasMore = Boolean(
      result && result.has_more && rawItems.length > 0 && nextCursor && nextCursor !== previousCursor,
    );
    state.at = Date.now();
    if (!rawItems.length) break;
  }
  const current = state.pages.get(target);
  return {
    page: target,
    hasMore: Boolean(current && current.hasMore),
    list: (current && current.items) || [],
  };
}

/** 原生 App 首页：分类、题材筛选与榜单入口（与官网 SSR home 同构）。 */
export async function homeHongguo() {
  const client = await getClient();
  const classes = [
    { type_id: "real-drama", type_name: "真人剧" },
    { type_id: "comic-drama", type_name: "漫剧" },
    { type_id: "ai-drama", type_name: "AI剧" },
    { type_id: "comic", type_name: "漫画" },
  ];
  const filters = [];
  for (const [route, genre] of Object.entries(GENRE_BY_ROUTE)) {
    let rows;
    const cached = panelCache.get(genre);
    if (cached && Date.now() - cached.at < PANEL_TTL) rows = cached.rows;
    else {
      rows = await client.shortFilterPanel(genre);
      panelCache.set(genre, { at: Date.now(), rows });
    }
    const theme = (Array.isArray(rows) ? rows : []).find((row) => row && row.key === "category_dim_theme");
    const options = [];
    const seen = new Set();
    for (const option of (theme && Array.isArray(theme.options) ? theme.options : [])) {
      const value = text(option && option.value).trim();
      const name = text(option && option.name).trim();
      if (!value || !name || seen.has(value)) continue;
      seen.add(value);
      options.push({ value, name });
    }
    if (options.length) filters.push({ key: "topic", name: "题材", types: [route], options });
  }
  return {
    class: classes,
    filters,
    rankings: RANKS.map((row) => ({ id: row.id, name: row.name })),
  };
}

/** 原生 App 分类/榜单分页；不支持的分类（漫画）返回 null 交由官网 SSR 兜底。 */
export async function categoryHongguo(tid, page = 1, filter = {}) {
  const key = text(tid).trim();
  const target = Math.max(1, Number(page) || 1);
  const client = await getClient();
  const rank = RANK_BY_ID.get(key);
  if (rank) {
    return await loadCatalogPage("rank", key, target, async (cursor) => {
      const query = { ...rank.query };
      if (cursor) query.cursor = cursor;
      return await client.shortRank(query);
    });
  }
  const genre = GENRE_BY_ROUTE[key];
  if (!genre) return null;
  const topic = text(filter && filter.topic).trim();
  const selections = { genre: [genre] };
  if (topic) selections.category_dim_theme = [topic];
  return await loadCatalogPage("filter", key + "\0" + topic, target, async (cursor) => {
    const query = { selections };
    if (cursor) query.cursor = cursor;
    return await client.shortFilter(query);
  });
}

/** 取整部剧的完整分集目录（官网 SSR 只给前几集免费内容）。 */
export async function detailHongguo(id) {
  const sid = text(id).replace(/^hongguo:/i, "").trim();
  if (!/^\d+$/.test(sid)) throw new Error("红果剧集 ID 无效");

  const client = await getClient();
  const series = await client.getSeries(sid);
  if (!series || text(series.id) !== sid) throw new Error("红果没有返回该剧");

  const episodes = [];
  let cursor = "";
  for (let round = 0; round < Math.ceil(EPISODE_MAX / EPISODE_PAGE_SIZE); round++) {
    const page = await client.listEpisodes(sid, {
      pageSize: EPISODE_PAGE_SIZE,
      ...(cursor ? { cursor } : {}),
    });
    const rows = Array.isArray(page && page.items) ? page.items : [];
    episodes.push(...rows);
    const nextCursor = text(page && page.cursor);
    if (!page || !page.has_more || !nextCursor || nextCursor === cursor || !rows.length) break;
    cursor = nextCursor;
    if (episodes.length >= EPISODE_MAX) break;
  }

  const usable = episodes
    .filter((ep) => ep && /^\d+$/.test(text(ep.id)))
    .slice(0, EPISODE_MAX);
  if (!usable.length) throw new Error("红果没有返回可播放剧集");
  usable.sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));

  const playUrls = usable.map((episode, index) => {
    const fallback = "第" + (Number(episode.number) || index + 1) + "集";
    const title = text(episode.title || fallback).replace(/[#$]/g, "").trim() || fallback;
    return title + "$" + text(episode.id).trim();
  });
  const coverSource = series.cover_url || (usable[0] && usable[0].cover_url) || "";
  const description = text(series.description || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  return {
    list: [
      {
        vod_id: sid,
        vod_name: text(series.title).trim() || "红果 " + sid,
        vod_pic: normalizeCover(coverSource),
        vod_content: description,
        vod_remarks: text(series.right_text).trim() || "全" + usable.length + "集",
        vod_play_from: "红果",
        vod_play_url: playUrls.join("#"),
      },
    ],
  };
}

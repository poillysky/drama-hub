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

const searchStates = new Map();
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

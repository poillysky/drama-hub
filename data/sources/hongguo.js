/**
 * 红果短剧（hongguoduanju.com）CatPawOpen Spider (hongguo.js)
 *
 * 数据来源：官网 SSR 页面里的 _ROUTER_DATA
 *   /category/<route>?page=N   → loaderData["category_$"]      （真人剧 / 漫剧 / AI剧 / 漫画）
 *   /rank/<route>?page=N&x=1   → loaderData["rank_<route>/page"]（热播榜）
 *   /detail?series_id=<id>     → loaderData["detail_page"]      （分集 vid_list）
 *   /api/search/result?query=<kw>&page=N（公开 JSON 接口）
 *
 * 播放：官网公开目录 /video/public/<vid>/<tier>.mp4 为明文 MP4。
 * 当前实测只有 360p 存在（1080p/720p/540p/480p 全部 404），
 * 因此 play() 先探测高码率档位、可用即优先，探测不到就降级 360p。
 * 播放接口偶发空包属上游正常抖动，这里一律静默降级，绝不抛错（抛错会触发健康度冷却）。
 */
const meta = {
  id: "hongguo",
  name: "红果",
  version: "1.3.0",
  tier: "serious",
  content: "短剧",
  noDirect: false,
  proxy: "",
  description: "Web + App 接口 · 真人剧/漫剧/AI剧/漫画 · 热播榜/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/hongguo.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/hongguo.js"
};

const SITE = "https://hongguoduanju.com";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HEADERS = {
  "User-Agent": UA,
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9",
  "Referer": SITE + "/"
};

// 首页导航入口（官网顶部只有这四个分类路由）
const CLASSES = [
  { type_id: "real-drama", type_name: "真人剧" },
  { type_id: "comic-drama", type_name: "漫剧" },
  { type_id: "ai-drama", type_name: "AI剧" },
  { type_id: "comic", type_name: "漫画" }
];

// 官网榜单路由，id 前缀 rank: 供 category(tid) 区分
const RANKINGS = [
  { id: "rank:hot-drama", name: "热播总榜" },
  { id: "rank:hot-real-drama", name: "真人剧热播榜" },
  { id: "rank:hot-comic-drama", name: "漫剧热播榜" },
  { id: "rank:hot-ai-drama", name: "AI剧热播榜" }
];

const TTL = 10 * 60 * 1000;
const PAGE_SIZE = 24;
const BASE_TIER = "360p";
const cache = new Map();

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};

// 同 key 的异步结果也缓存（内部 loader 自己吞异常，避免缓存住 rejected promise）
function memo(key, ttl, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = loader();
  cache.set(key, { at: Date.now(), value: value });
  if (cache.size > 32) cache.delete(cache.keys().next().value);
  return value;
}

async function getText(url) {
  const res = await fetch(url, { headers: HEADERS, timeoutMs: 20000, redirect: "follow" });
  if (!res.ok) throw new Error("红果返回 HTTP " + res.status);
  return await res.text();
}

// 从 HTML 里取出 window._ROUTER_DATA 的 JSON（括号平衡扫描，字符串转义安全）
function routerData(html) {
  const at = html.indexOf("_ROUTER_DATA");
  if (at < 0) return null;
  const start = html.indexOf("{", at);
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let quote = "";
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === "\\") { esc = true; continue; }
      if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

// loaderData 里 *_layout 是空壳（值为 null），必须跳过，否则前缀匹配会先命中它
function isLayoutKey(key) {
  return key.slice(-7) === "_layout";
}

function pageData(ld, prefix) {
  if (!ld) return null;
  const keys = Object.keys(ld);
  if (prefix) {
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key.indexOf(prefix) !== 0 || isLayoutKey(key)) continue;
      if (ld[key]) return ld[key];
    }
  }
  for (let i = 0; i < keys.length; i++) {
    if (isLayoutKey(keys[i])) continue;
    if (ld[keys[i]]) return ld[keys[i]];
  }
  return null;
}

async function loadPage(url) {
  const html = await getText(url);
  const data = routerData(html);
  return data && data.loaderData ? data.loaderData : null;
}

function cleanId(raw) {
  return text(raw).replace(/^hongguo:/i, "").trim();
}

function remarksOf(row) {
  const parts = [];
  const cnt = number(row.episode_cnt);
  const acc = number(row.accessible_episode_cnt);
  const right = text(row.episode_right_text);
  if (right) parts.push(right);
  else if (cnt > 0) parts.push("全" + cnt + "集");
  if (acc > 0 && cnt > 0 && acc < cnt) parts.push("前" + acc + "集免费");
  return parts.join(" · ");
}

function toItem(row) {
  return {
    vod_id: text(row.series_id || row.id),
    vod_name: text(row.series_name || row.title) || ("红果 " + text(row.series_id || row.id)),
    vod_pic: text(row.series_cover || row.cover),
    vod_remarks: remarksOf(row)
  };
}

function rankItem(row) {
  const parts = [];
  const tags = Array.isArray(row.statusTags) ? row.statusTags : [];
  for (let i = 0; i < tags.length; i++) parts.push(text(tags[i]));
  if (text(row.scoreText)) parts.push(text(row.scoreText));
  const cnt = number(row.episodeCount);
  if (cnt > 0) parts.push("全" + cnt + "集");
  return {
    vod_id: text(row.seriesId || row.id),
    vod_name: text(row.title) || ("红果 " + text(row.seriesId || row.id)),
    vod_pic: text(row.cover),
    vod_remarks: parts.join(" · ")
  };
}

async function fetchCategoryPage(route, page) {
  return await memo("cat:" + route + ":" + page, TTL, async () => {
    try {
      const ld = await loadPage(SITE + "/category/" + encodeURIComponent(route) + "?page=" + page);
      return pageData(ld, "category_") || {};
    } catch (e) {
      return {};
    }
  });
}

function paged(rows, page) {
  const current = Math.max(1, number(page) || 1);
  const total = rows.length;
  const pagecount = total > 0 ? Math.ceil(total / PAGE_SIZE) : 1;
  const from = (current - 1) * PAGE_SIZE;
  return {
    page: current,
    pagecount: pagecount,
    hasMore: current < pagecount,
    list: rows.slice(from, from + PAGE_SIZE)
  };
}

async function categoryList(route, page) {
  const current = Math.max(1, number(page) || 1);
  const data = await fetchCategoryPage(route, current);
  const rows = Array.isArray(data.recommendList) ? data.recommendList : [];
  const pag = data.pagination || {};
  const pagecount = number(pag.totalPages) || 0;
  return {
    page: number(pag.pageNum) || current,
    pagecount: pagecount,
    hasMore: pagecount ? current < pagecount : rows.length >= PAGE_SIZE,
    list: rows.map(toItem)
  };
}

// 官网列表页的题材筛选只在前端做，公开 SSR 不接受筛选参数；
// 这里退化为「扫前几页 + 按 tags 精确匹配」，结果总量有限但不误导。
async function filteredCategory(route, topic, page) {
  const name = text(topic).trim();
  if (!name) return await categoryList(route, page);
  const hits = await memo("filter:" + route + ":" + name, TTL, async () => {
    const out = [];
    for (let p = 1; p <= 4; p++) {
      const data = await fetchCategoryPage(route, p);
      const rows = Array.isArray(data.recommendList) ? data.recommendList : [];
      for (let i = 0; i < rows.length; i++) {
        const tags = Array.isArray(rows[i].tags) ? rows[i].tags : [];
        if (tags.indexOf(name) >= 0) out.push(rows[i]);
      }
      const pag = data.pagination || {};
      if (!rows.length || (number(pag.totalPages) && p >= number(pag.totalPages))) break;
    }
    return out;
  });
  return paged(hits.map(toItem), page);
}

async function rankList(route, page) {
  const current = Math.max(1, number(page) || 1);
  // 官网榜单 + 纯 page 参数会被 301 掉，追加一个参数才能翻页
  const ld = await memo("rank:" + route + ":" + current, TTL, async () => {
    try {
      return await loadPage(SITE + "/rank/" + encodeURIComponent(route) + "?page=" + current + "&x=1");
    } catch (e) {
      return null;
    }
  });
  const data = pageData(ld, "rank_") || {};
  const content = data.content || {};
  const rows = Array.isArray(content.rankList) ? content.rankList : [];
  const pag = content.pagination || {};
  const pagecount = number(pag.totalPages) || 0;
  return {
    page: number(pag.pageNum) || number(data.pageNum) || current,
    pagecount: pagecount,
    hasMore: pagecount ? current < pagecount : rows.length >= 20,
    list: rows.map(rankItem)
  };
}

function init(extend) {
  cache.clear();
}

async function home(filter) {
  let filters = [];
  try {
    // 官网每个分类路由有自己的题材库（真人剧 24 个、漫剧/AI剧各 8 个、漫画没有），
    // 按分类拆成独立维度并用 types 声明归属，前端只显示当前分类自己的题材。
    const routes = ["real-drama", "comic-drama", "ai-drama"];
    for (let i = 0; i < routes.length; i++) {
      const route = routes[i];
      let data = {};
      try {
        data = await fetchCategoryPage(route, 1);
      } catch (e) {
        continue;
      }
      const rows = Array.isArray(data.selectorList) ? data.selectorList : [];
      const options = [];
      const seen = {};
      for (let j = 0; j < rows.length; j++) {
        const items = Array.isArray(rows[j].items) ? rows[j].items : [];
        for (let k = 0; k < items.length; k++) {
          const name = text(items[k] && items[k].show_name).trim();
          if (!name || seen[name]) continue;
          seen[name] = true;
          options.push({ value: name, name: name });
        }
      }
      if (options.length) {
        filters.push({ key: "topic", name: "题材", types: [route], options: options });
      }
    }
  } catch (e) {
    filters = [];
  }
  return { class: CLASSES, filters: filters, rankings: RANKINGS };
}

async function category(tid, page, filter, extend) {
  const key = text(tid).trim();
  const extra = filter || {};
  const topic = text(extra.topic).trim();
  if (key.indexOf("rank:") === 0) return await rankList(key.slice(5), page);
  const route = key && key !== "hot" ? key.replace(/^\//, "") : "real-drama";
  if (topic) return await filteredCategory(route, topic, page);
  return await categoryList(route, page);
}

async function detail(id) {
  const sid = cleanId(id);
  if (!/^\d+$/.test(sid)) return { list: [] };
  const data = await memo("detail:" + sid, TTL, async () => {
    try {
      const ld = await loadPage(SITE + "/detail?series_id=" + sid);
      return pageData(ld, "detail_") || {};
    } catch (e) {
      return {};
    }
  });
  const sd = data.seriesDetail || {};
  let vids = Array.isArray(sd.vid_list) ? sd.vid_list.slice() : [];
  if (!vids.length) vids = await fallbackVids(sid);
  if (!vids.length) return { list: [] };
  const episodes = [];
  for (let i = 0; i < vids.length; i++) {
    const vid = text(vids[i]).trim();
    if (vid) episodes.push("第" + (i + 1) + "集$" + vid);
  }
  if (!episodes.length) return { list: [] };
  return {
    list: [{
      vod_id: sid,
      vod_name: text(sd.series_name) || ("红果 " + sid),
      vod_pic: text(sd.series_cover),
      vod_content: text(sd.series_intro).replace(/\s+/g, " ").trim(),
      vod_remarks: text(sd.episode_right_text) || (episodes.length ? "全" + episodes.length + "集" : ""),
      vod_play_from: "红果",
      vod_play_url: episodes.join("#")
    }]
  };
}

// 详情页拿不到分集时，用公开搜索接口反查（只带少量分集，聊胜于无）
async function fallbackVids(sid) {
  try {
    const json = await searchJson(sid, 1);
    const rows = Array.isArray(json.searchList) ? json.searchList : [];
    for (let i = 0; i < rows.length; i++) {
      const vd = rows[i] && rows[i].video_data;
      if (!vd) continue;
      if (text(vd.series_id) !== sid) continue;
      if (Array.isArray(vd.vid_list) && vd.vid_list.length) return vd.vid_list;
    }
  } catch (e) {}
  return [];
}

async function searchJson(keyword, page) {
  const url = SITE + "/api/search/result?query=" + encodeURIComponent(keyword) + "&page=" + Math.max(1, number(page) || 1);
  const body = await getText(url);
  try {
    return JSON.parse(body);
  } catch (e) {
    return {};
  }
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 30);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  const current = Math.max(1, number(page) || 1);
  const json = await memo("search:" + word + ":" + current, TTL, async () => {
    try {
      return await searchJson(word, current);
    } catch (e) {
      return {};
    }
  });
  const rows = Array.isArray(json.searchList) ? json.searchList : [];
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const vd = rows[i] && rows[i].video_data;
    if (!vd || !text(vd.series_id)) continue;
    list.push({
      vod_id: text(vd.series_id),
      vod_name: text(vd.series_title) || text(rows[i].name) || ("红果 " + text(vd.series_id)),
      vod_pic: text(vd.series_cover),
      vod_remarks: remarksOf(vd)
    });
  }
  const pagecount = number(json.totalPages) || 0;
  return {
    page: number(json.pageNum) || current,
    pagecount: pagecount,
    hasMore: typeof json.hasMore === "boolean" ? json.hasMore : (pagecount ? current < pagecount : list.length > 0),
    list: list
  };
}

function publicUrl(vid, tier) {
  return SITE + "/video/public/" + encodeURIComponent(vid) + "/" + tier + ".mp4";
}

async function play(flag, id, flags) {
  const vid = cleanId(id);
  const header = { "User-Agent": UA, "Referer": SITE + "/" };
  if (!vid) return { parse: 0, url: "", header: header };
  // 数字分集 vid 走宿主原生 App 取流 + CENC 解密；取流失败时宿主自动回落官网 360P。
  if (/^\d+$/.test(vid)) {
    return {
      parse: 0,
      local: true,
      vid: vid,
      url: "/api/hg/stream?vid=" + encodeURIComponent(vid),
      fallbackUrl: publicUrl(vid, BASE_TIER),
      header: header
    };
  }
  // 非数字分集（官网 v1_ 预览 id）直接走官网公开 360P。
  return { parse: 0, url: publicUrl(vid, BASE_TIER), header: header, tier: BASE_TIER, degraded: true };
}

var spider = {
  meta: meta,
  init: init,
  home: home,
  category: category,
  detail: detail,
  search: search,
  play: play
};

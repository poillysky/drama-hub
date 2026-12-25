/**
 * 黄果 AI（huangguoai）Spider v2
 *
 * 官网直连接口（不再经过已停用的 /api/edge/request）：
 *   列表   GET /api/videos?page=&size=&sort=hot|new
 *   频道   GET /api/videos/category/{slug}?page=&size=&sort=
 *   榜单   GET /api/ranks/hot
 *   搜索   GET /api/search?q=&page=&size=
 *   详情   GET /api/videos/{id} → episodes[{ep_num,title}]
 *   播放   POST /api/videos/{id}/episodes/{ep}/playback → streams.main (m3u8) + cdn 鉴权头
 *
 * 主域名 huangguoai.io 可直连；备用线路取自地址发布页（随机前缀线路 / CloudFront 高速线路 / pages.dev），
 * 按镜像并行探活后钉住。
 * 封面在 pic.bnghgs.cn（旧域名 pic.hfdqcn.cn，均为 AES-128-CBC 加密），改写为插件 /plugin/cover-hgai/cover 解密后输出（随 plugins/ 挂载生效，不依赖镜像内白名单）。
 * 播放地址带短时签名且校验 Referer / x-cdn-auth / x-cdn-app，meta.noDirect = true。
 */
const meta = {
  id: "huangguoai",
  name: "黄果 AI",
  version: "2.0.2",
  tier: "private",
  content: "AI 短剧",
  noDirect: true,
  proxy: "",
  description: "Web 接口 · AI 短剧/漫剧/换脸/魔改 · 榜单/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/huangguoai.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/huangguoai.js"
};

// 官方现行线路：主域名 huangguoai.io 优先；其余为地址发布页公布的备用线路 / 永久高速线路。
// 旧主域名 huangguoai.com 证书已过期，移出列表避免探活空等。
const MIRRORS = [
  "https://huangguoai.io",
  "https://d15c5e.sugkkcrg.cc",
  "https://d2f1636icqru0f.cloudfront.net",
  "https://d2prlw64zv3q3a.cloudfront.net",
  "https://huang-guo.pages.dev"
];

const AI_CATEGORIES = [
  { id: "ai-duanju", name: "AI短剧" },
  { id: "ai-manju", name: "成人漫剧" },
  { id: "ai-huanlian", name: "AI换脸" },
  { id: "ai-mogai", name: "AI魔改" }
];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;
const DETAIL_TTL = 5 * 60 * 1000;

const state = { base: "", probing: null };
const detailCache = new Map();

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const failure = (message, code) => Object.assign(new Error(message), { code: code });

function baseHeaders(base, json) {
  const headers = {
    Accept: "application/json, text/plain, */*",
    "User-Agent": UA,
    Origin: base,
    Referer: base + "/"
  };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

async function apiAt(base, path, timeoutMs) {
  const res = await fetch(base + path, {
    headers: baseHeaders(base, false),
    timeoutMs: timeoutMs || 20000
  });
  if (res.status < 200 || res.status >= 300) throw failure("黄果返回 HTTP " + res.status, "HTTP_" + res.status);
  const body = await res.text();
  let envelope;
  try {
    envelope = JSON.parse(body);
  } catch (error) {
    throw failure("黄果返回格式异常", "INVALID_RESPONSE");
  }
  if (String(envelope.status) !== "1") {
    throw failure(text(envelope.msg || envelope.error || "接口没有返回数据").slice(0, 120), "REJECTED");
  }
  return envelope.data;
}

// 镜像探活：并行发一轮，取最快回话的那条钉住。
function ensureBase() {
  if (state.base) return Promise.resolve(state.base);
  if (state.probing) return state.probing;
  state.probing = Promise.any(
    MIRRORS.map((base) => apiAt(base, "/api/videos?page=1&size=1", 8000).then(() => base))
  )
    .then((base) => {
      state.base = base;
      return base;
    })
    .catch(() => {
      throw failure("全部镜像无响应", "NO_MIRROR");
    })
    .finally(() => {
      state.probing = null;
    });
  return state.probing;
}

async function api(path, timeoutMs) {
  let lastError = null;
  for (let round = 0; round < 2; round++) {
    const base = await ensureBase();
    try {
      return await apiAt(base, path, timeoutMs);
    } catch (error) {
      lastError = error;
      state.base = "";
    }
  }
  throw failure("黄果 AI 线路暂不可用（" + (lastError ? lastError.message : "镜像无响应") + "）", "LINES_DOWN");
}

function absolute(value) {
  const raw = text(value).trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return state.base ? state.base + (raw.charAt(0) === "/" ? "" : "/") + raw : raw;
}

// 现行封面 CDN 不在宿主 /api/cover 白名单里，交给随 plugins/ 挂载的解密插件处理。
const COVER_PROXY = "/plugin/cover-hgai/cover";

function coverOf(value) {
  const url = absolute(value);
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && parsed.hostname.endsWith(".bnghgs.cn")) {
      return COVER_PROXY + "?u=" + encodeURIComponent(url);
    }
  } catch (error) {}
  return url;
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  return Array.isArray(data && data.items) ? data.items : Array.isArray(data && data.list) ? data.list : [];
}

function toItem(row) {
  const raw = row || {};
  const total = number(raw.total_episodes || raw.episode_count);
  const finished = raw.is_finished === true || String(raw.is_finished) === "true" || String(raw.is_finished) === "1";
  const remarks = [];
  if (finished) remarks.push(total ? "全 " + total + " 集" : "已完结");
  else if (total > 0) remarks.push("更新至 " + total + " 集");
  const score = Number(raw.score);
  if (score > 0 && score <= 10) remarks.push("评分 " + score.toFixed(1));
  const hot = number(raw.hot || raw.metric_value);
  if (hot >= 10000) remarks.push((hot / 10000).toFixed(1) + "万热度");
  return {
    vod_id: text(raw.id || raw.video_id),
    vod_name: text(raw.title).slice(0, 200) || ("黄果 AI " + text(raw.id || raw.video_id)),
    vod_pic: coverOf(raw.cover),
    vod_remarks: remarks.join(" · ")
  };
}

function packPage(data, page, size, list) {
  const pages = number(data && data.pagination && data.pagination.pages);
  const total = number(data && data.pagination && (data.pagination.total || data.pagination.count));
  const hasMore = pages ? page < pages : list.length >= size;
  return {
    page: page,
    pagecount: pages || (total ? Math.ceil(total / size) : 0),
    hasMore: hasMore,
    list: list
  };
}

function listFromData(data, page, size) {
  const rows = rowsOf(data);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i] || {});
    if (item.vod_id && item.vod_name) list.push(item);
  }
  return packPage(data, page, size, list);
}

function init(extend) {
  detailCache.clear();
}

async function home(filter) {
  return {
    // 顶层只留「最新」导航入口，分类全部下沉到筛选面板，避免与筛选重复。
    class: [{ type_id: "new", type_name: "最新" }],
    filters: [{
      key: "cate_id",
      name: "分类",
      options: AI_CATEGORIES.map((row) => ({ value: row.id, name: row.name }))
    }],
    // /api/ranks/hot 是真实独立热门榜（单屏），与分类列表互不相同。
    rankings: [{ id: "hot", name: "热门榜" }]
  };
}

async function category(tid, page, filter, extend) {
  const extra = filter || {};
  const key = text(extra.cate_id) || text(tid) || "new";
  const current = Math.max(1, number(page) || 1);
  if (key === "hot") {
    const data = await api("/api/ranks/hot");
    const rows = rowsOf(data);
    const list = [];
    for (let i = 0; i < rows.length; i++) {
      const item = toItem(rows[i] || {});
      if (item.vod_id && item.vod_name) list.push(item);
    }
    // 热门榜只有一屏，后续页直接收口
    return { page: current, pagecount: current, hasMore: false, list: current === 1 ? list : [] };
  }
  if (key === "new") {
    const data = await api("/api/videos?page=" + current + "&size=" + PAGE_SIZE + "&sort=new");
    return listFromData(data, current, PAGE_SIZE);
  }
  if (AI_CATEGORIES.some((row) => row.id === key)) {
    const data = await api(
      "/api/videos/category/" + encodeURIComponent(key) + "?page=" + current + "&size=" + PAGE_SIZE + "&sort=new"
    );
    return listFromData(data, current, PAGE_SIZE);
  }
  return { page: current, pagecount: 0, hasMore: false, list: [] };
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  const data = await api(
    "/api/search?q=" + encodeURIComponent(word) + "&page=" + current + "&size=20"
  );
  return listFromData(data, current, 20);
}

async function getDetail(key) {
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < DETAIL_TTL) return hit.data;
  const data = await api("/api/videos/" + encodeURIComponent(key));
  detailCache.set(key, { at: Date.now(), data: data });
  if (detailCache.size > 64) detailCache.delete(detailCache.keys().next().value);
  return data;
}

async function detail(id) {
  const raw = text(id).replace(/^huangguoai:/, "").replace(/^\/+|\/+$/g, "").replace(/^detail\//, "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) throw failure("无效的剧集 ID", "INVALID_ID");
  const data = await getDetail(raw);
  if (!data || !data.id) throw failure("黄果 AI 没有返回这部剧", "NOT_FOUND");

  const base = toItem(data);
  const rows = Array.isArray(data.episodes) ? data.episodes : [];
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const no = number(rows[i] && rows[i].ep_num) || i + 1;
    episodes.push({ no: no, title: text(rows[i] && rows[i].title).replace(/[#$]/g, "") || ("第 " + no + " 集") });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) {
    const total = number(data.total_episodes || data.episode_count);
    for (let n = 1; n <= total; n++) episodes.push({ no: n, title: "第 " + n + " 集" });
  }
  if (!episodes.length) episodes.push({ no: 1, title: base.vod_name });

  const playUrls = [];
  for (let i = 0; i < episodes.length; i++) {
    playUrls.push(episodes[i].title + "$" + raw + ":" + episodes[i].no);
  }

  return {
    list: [{
      vod_id: raw,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(data.description).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      vod_remarks: base.vod_remarks || ("共 " + episodes.length + " 集"),
      vod_play_from: "黄果 AI",
      vod_play_url: playUrls.join("#")
    }]
  };
}

async function play(flag, id, flags) {
  const raw = text(id).replace(/^huangguoai:/, "").trim();
  const parts = raw.split(":");
  const videoId = parts[0];
  const ep = number(parts[1]) || 1;
  if (!videoId) throw failure("缺少剧集 ID", "MISSING_ID");

  const base = await ensureBase();
  const res = await fetch(
    base + "/api/videos/" + encodeURIComponent(videoId) + "/episodes/" + ep + "/playback",
    {
      method: "POST",
      headers: baseHeaders(base, true),
      body: "{}",
      timeoutMs: 20000
    }
  );
  if (res.status < 200 || res.status >= 300) throw failure("播放接口返回 HTTP " + res.status, "PLAYBACK_FAILED");
  let envelope;
  try {
    envelope = JSON.parse(await res.text());
  } catch (error) {
    throw failure("播放接口返回格式异常", "PLAYBACK_FAILED");
  }
  if (String(envelope.status) !== "1" || !envelope.data) {
    throw failure(text(envelope.msg || "播放接口没有返回数据"), "NO_URL");
  }
  const data = envelope.data;
  const streams = data.streams || {};
  const cdn = data.cdn || {};
  const url = absolute(data.video_url || streams.main || streams.hevc || streams.preview);
  if (!/^https?:\/\//i.test(url)) throw failure("黄果 AI 没有给出播放地址", "NO_URL");

  return {
    parse: 0,
    url: url,
    header: {
      "User-Agent": UA,
      Referer: base + "/video/" + videoId + "/",
      "x-cdn-auth": text(data.cdn_auth || cdn.authValue),
      "x-cdn-app": text(data.cdn_app || cdn.app)
    }
  };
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

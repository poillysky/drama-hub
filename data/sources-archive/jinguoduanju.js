/**
 * 禁果短剧（jinguoduanju.app）CatPawOpen Spider
 *
 * 原生 App / H5 接口：
 *   POST /auth/device                 设备号换免登录 token
 *   GET  /dramas                      整库/分类/搜索（支持 q、displayArea、navigationId、tags、sort）
 *   GET  /dramas/:id                  详情 + 分集
 *   GET  /episodes/:id/play           分集播放地址（普通 m3u8）
 *   GET  /top-navigation              分类导航
 *   GET  /filter-config               标签筛选
 */
const meta = {
  id: "jinguoduanju",
  name: "禁果短剧",
  version: "1.0.0",
  tier: "private",
  content: "成人短剧",
  noDirect: false,
  proxy: "",
  description: "禁果短剧 App 接口，分类 / 搜索 / 完整分集 / m3u8 直链",
  author: "drama-hub",
  type: "video",
  icon: "",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/jinguoduanju.js"
};

const BASES = [
  "https://jinguoduanju.app/api/v1",
  "https://jgdj.app/api/v1",
  "https://play.jinguoduanju.app/api/v1"
];
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const PAGE_SIZE = 20;
const TTL = 10 * 60 * 1000;

const state = {
  base: "",
  site: "",
  token: "",
  device: "",
  nav: null,
  navAt: 0,
  filters: null,
  filtersAt: 0
};

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const failure = (message, code) => Object.assign(new Error(message), { code: code || "UPSTREAM" });

function deviceId() {
  if (state.device) return state.device;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  state.device = hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
  return state.device;
}

function originOf(base) {
  return text(base).replace(/\/api\/v1\/?$/, "");
}

function headers(extra) {
  const out = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "User-Agent": UA,
    Referer: (state.site || originOf(BASES[0])) + "/",
    Origin: state.site || originOf(BASES[0])
  };
  if (state.token) out.Authorization = "Bearer " + state.token;
  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = extra[keys[i]];
  }
  return out;
}

async function login(base) {
  const site = originOf(base);
  const res = await fetch(base + "/auth/device", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": UA,
      Origin: site,
      Referer: site + "/"
    },
    body: JSON.stringify({ deviceId: "h5:" + deviceId(), channelCode: "", attributionToken: "" }),
    timeoutMs: 20000
  });
  if (res.status < 200 || res.status >= 300) throw failure("禁果短剧授权失败 " + res.status, "HTTP_" + res.status);
  let payload;
  try {
    payload = JSON.parse(await res.text());
  } catch {
    throw failure("禁果短剧授权返回格式已变化", "INVALID_RESPONSE");
  }
  const data = payload.data || {};
  const token = text(data.token || data.accessToken || payload.token);
  if (!token || !/^[\x21-\x7e]+$/.test(token) || token.length > 8192) {
    throw failure("禁果短剧没有下发有效授权", "AUTH_FAILED");
  }
  return { token: token, site: site };
}

async function api(path, retried) {
  const bases = state.base ? [state.base].concat(BASES.filter((item) => item !== state.base)) : BASES.slice();
  let lastError = null;
  for (let i = 0; i < bases.length; i++) {
    const base = bases[i];
    try {
      if (!state.token) {
        const session = await login(base);
        state.token = session.token;
        state.site = session.site;
      } else if (!state.site) {
        state.site = originOf(base);
      }
      const res = await fetch(base + path, { method: "GET", headers: headers(), timeoutMs: 20000 });
      if (res.status === 401 && !retried) {
        state.token = "";
        return await api(path, true);
      }
      if (res.status < 200 || res.status >= 300) throw failure("禁果短剧源站返回 " + res.status, "HTTP_" + res.status);
      let payload;
      try {
        payload = JSON.parse(await res.text());
      } catch {
        throw failure("禁果短剧返回的不是 JSON", "INVALID_RESPONSE");
      }
      state.base = base;
      state.site = originOf(base);
      return payload;
    } catch (error) {
      lastError = error;
    }
  }
  throw failure("禁果短剧线路暂不可用（" + (lastError ? lastError.message : "全部线路无响应") + "）", "REQUEST_FAILED");
}

const unwrap = (payload) => (payload && payload.data !== undefined ? payload.data : payload);

function coverUrl(value) {
  const raw = text(value).trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return (state.site || originOf(BASES[0])) + (raw.charAt(0) === "/" ? "" : "/") + raw;
}

function toItem(row) {
  const episodes = number(row && row.episodeCount);
  const tags = [];
  const rawTags = Array.isArray(row && row.tags) ? row.tags : [];
  for (let i = 0; i < rawTags.length && tags.length < 3; i++) {
    const tag = rawTags[i];
    const name = typeof tag === "string" ? tag : text(tag && tag.name);
    if (name && name.trim()) tags.push(name.trim());
  }
  const heat = number(row && row.heat);
  if (heat >= 10000) tags.push((heat / 10000).toFixed(1) + "万热度");
  const remarks = [];
  if (episodes) remarks.push("共 " + episodes + " 集");
  for (let i = 0; i < tags.length && remarks.length < 1; i++) remarks.push(tags[i]);
  return {
    vod_id: text(row && row.id),
    vod_name: text(row && row.title).slice(0, 200) || ("禁果短剧 " + text(row && row.id)),
    vod_pic: coverUrl(row && row.coverUrl),
    vod_remarks: remarks.join(" · ")
  };
}

async function list(query, page) {
  const current = Math.max(1, number(page) || 1);
  const merged = { sort: "latest" };
  const extra = query || {};
  const extraKeys = Object.keys(extra);
  for (let i = 0; i < extraKeys.length; i++) {
    const value = extra[extraKeys[i]];
    if (value !== undefined && value !== null && value !== "") merged[extraKeys[i]] = value;
  }
  const params = [];
  const keys = Object.keys(merged);
  for (let i = 0; i < keys.length; i++) {
    params.push(encodeURIComponent(keys[i]) + "=" + encodeURIComponent(String(merged[keys[i]])));
  }
  const data = unwrap(await api("/dramas?" + params.join("&")));
  const rows = Array.isArray(data) ? data : (data && (data.dramas || data.list || data.items || data.records)) || [];
  if (!Array.isArray(rows)) throw failure("禁果短剧目录格式已变化", "INVALID_RESPONSE");
  const valid = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i] && rows[i].id && rows[i].title) valid.push(rows[i]);
  }
  const start = (current - 1) * PAGE_SIZE;
  const slice = valid.slice(start, start + PAGE_SIZE);
  const listItems = [];
  for (let i = 0; i < slice.length; i++) listItems.push(toItem(slice[i]));
  return {
    page: current,
    pagecount: valid.length ? Math.ceil(valid.length / PAGE_SIZE) : 0,
    hasMore: start + PAGE_SIZE < valid.length,
    list: listItems
  };
}

async function navRows() {
  if (state.nav && Date.now() - state.navAt < TTL) return state.nav;
  const data = unwrap(await api("/top-navigation"));
  const rows = Array.isArray(data) ? data : [];
  state.nav = rows;
  state.navAt = Date.now();
  return rows;
}

async function filterRows() {
  if (state.filters && Date.now() - state.filtersAt < TTL) return state.filters;
  const data = unwrap(await api("/filter-config"));
  const rows = Array.isArray(data) ? data : [];
  state.filters = rows;
  state.filtersAt = Date.now();
  return rows;
}

async function home(filter) {
  const classes = [];
  const seen = {};
  const add = (id, name) => {
    const label = text(name).trim().slice(0, 24);
    if (!id || !label || seen[id]) return;
    seen[id] = true;
    classes.push({ type_id: id, type_name: label });
  };
  try {
    const nav = await navRows();
    for (let i = 0; i < nav.length; i++) {
      const row = nav[i];
      if (!row || row.active === false || row.valid === false) continue;
      if (text(row.targetType).toUpperCase() === "SYSTEM") continue;
      add("nav:" + text(row.id), row.frontendName);
    }
  } catch {
    /* 导航拿不到不影响榜单入口 */
  }
  const filters = [];
  try {
    const groups = await filterRows();
    for (let i = 0; i < groups.length && filters.length < 6; i++) {
      const group = groups[i];
      if (!group || group.active === false || group.frontendVisible === false) continue;
      const options = [];
      const list = Array.isArray(group.tags) ? group.tags : [];
      for (let j = 0; j < list.length; j++) {
        const tag = list[j];
        if (!tag || tag.active === false || tag.frontendVisible === false) continue;
        const id = text(tag.id).trim();
        const name = text(tag.name).trim();
        if (id && name) options.push({ value: "tag:" + id, name: name.slice(0, 24) });
      }
      if (options.length) {
        filters.push({ key: "g" + i, name: text(group.name || ("标签" + (i + 1))).slice(0, 24), options: options });
      }
    }
  } catch {
    /* 标签拿不到就只显示导航分类 */
  }
  if (!classes.length) classes.push({ type_id: "", type_name: "全部" });
  return {
    class: classes,
    filters: filters,
    rankings: [
      { id: "rank:latest", name: "最新短剧" },
      { id: "rank:heat", name: "最热短剧" }
    ]
  };
}

async function category(tid, page, filter, extend) {
  const key = text(tid).trim();
  const extra = filter || {};
  const query = {};
  if (key === "rank:heat" || key === "heat") query.sort = "heat";
  else if (key === "rank:latest" || key === "new" || key === "latest") query.sort = "latest";
  else if (key.indexOf("nav:") === 0) query.navigationId = key.slice(4);
  else if (key.indexOf("tag:") === 0) query.tags = key.slice(4);
  else query.displayArea = "HOME_FEED";
  const extraKeys = Object.keys(extra);
  for (let i = 0; i < extraKeys.length; i++) {
    const value = text(extra[extraKeys[i]]).trim();
    if (value.indexOf("tag:") === 0) query.tags = value.slice(4);
  }
  return await list(query, page);
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  if (!word) return { page: 1, pagecount: 0, hasMore: false, list: [] };
  return await list({ q: word }, page);
}

async function detail(id) {
  const rid = text(id).replace(/^jinguoduanju:/, "").trim();
  if (!/^\d+$/.test(rid)) throw failure("无效的禁果短剧 ID", "INVALID_ID");
  const data = unwrap(await api("/dramas/" + encodeURIComponent(rid)));
  const row = data && (data.drama || data);
  if (!row || !row.id) throw failure("禁果短剧没有返回这部剧", "NOT_FOUND");
  const base = toItem(row);
  const episodes = [];
  const rows = Array.isArray(data && data.episodes) ? data.episodes : [];
  for (let i = 0; i < rows.length; i++) {
    const ep = rows[i];
    const no = number(ep && ep.number);
    if (!ep || !ep.id || !no) continue;
    episodes.push({
      no: no,
      title: (text(ep.title).trim() || ("第 " + no + " 集")).replace(/[#$]/g, ""),
      episodeId: text(ep.id)
    });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) throw failure("禁果短剧没有可播放的分集", "MISSING_EPISODE");
  return {
    list: [{
      vod_id: rid,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(row.description || row.descriptionText).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      vod_remarks: "共 " + episodes.length + " 集",
      vod_play_from: "禁果短剧",
      vod_play_url: episodes.map((ep) => ep.title + "$" + ep.episodeId).join("#")
    }]
  };
}

async function play(flag, id, flags) {
  const eid = text(id).trim();
  if (!eid) throw failure("禁果短剧缺少分集 ID", "MISSING_EPISODE");
  const data = unwrap(await api("/episodes/" + encodeURIComponent(eid) + "/play"));
  if (data && data.allowance && data.allowance.allowed === false) {
    throw failure("这一集暂时无法观看", "FORBIDDEN");
  }
  const url = text(data && data.videoUrl);
  if (!/^https?:\/\//i.test(url)) throw failure("禁果短剧没有给出播放地址", "NO_URL");
  return {
    parse: 0,
    url: url,
    header: { "User-Agent": UA, Referer: (state.site || originOf(BASES[0])) + "/" }
  };
}

function init(extend) {
  state.token = "";
  state.nav = null;
  state.navAt = 0;
  state.filters = null;
  state.filtersAt = 0;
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

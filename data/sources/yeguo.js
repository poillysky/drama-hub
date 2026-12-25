/**
 * 野果短剧（yeguo）Spider
 *
 * 数据来源：api.php 加密接口（AES-128-CBC + Base64 信封）。
 *   分类/筛选 GET  /api/home/contentOptions
 *   目录列表 POST /api/theater/exploreList   {page, limit, theme, setting, background, time, recommend}
 *   搜索     POST /api/search/result         {keyword, tab:"video", page, limit}
 *   详情     POST /api/playlet/detail        {video_id, id, episode_id:"0", related_limit:"0"}
 *   播放     POST /api/playlet/play          {playlet_id, video_id, episode_id}
 *
 * 线路按 API_LINES 顺序尝试，成功一条后钉住并置顶；响应 data 字段是
 * Base64(AES-128-CBC(PKCS7))，解密后取 payload.data。
 * 封面是 pic.biacea.cn 的 AES 加密封面，由宿主 /api/cover 解密后输出。
 */
const meta = {
  id: "yeguo",
  name: "野果",
  version: "1.0.1",
  tier: "private",
  content: "成人短剧",
  noDirect: false,
  proxy: "",
  description: "Web 接口 · 成人短剧 · 主题筛选/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/yeguo.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/yeguo.js"
};

// 现行可用线路（ygdj39.com 直连即可；其余两条为备用，需代理或海外网络）。
// 旧的 www.yeguodj.com / yeguodj.com 证书已过期，analyze.buxefaex.cc 已解析到 0.0.0.0，均移除。
const API_LINES = [
  "https://ygdj39.com/api.php",
  "https://api1.ldlmkzcq.cc/api.php",
  "https://adviser.tjecfkte.cc/api.php"
];
const SITE = "https://ygdj39.com";
const API_KEY_HEX = "2acf7e91e9864673";
const API_IV_HEX = "1c29882d3ddfcfd6";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const PAGE_SIZE = 20;
const FILTER_DIMS = [
  ["setting", "设定"],
  ["background", "背景"],
  ["time", "时间"]
];

const state = {
  line: API_LINES[0],
  oauth: randomHex(16),
  options: null
};

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};

function randomHex(size) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function asciiBytes(value) {
  const raw = text(value);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
  return out;
}

function base64ToBytes(value) {
  const raw = atob(text(value).replace(/ /g, "+").trim());
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function decryptPayload(blob) {
  const key = await crypto.subtle.importKey(
    "raw",
    asciiBytes(API_KEY_HEX),
    { name: "AES-CBC" },
    false,
    ["decrypt"]
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: asciiBytes(API_IV_HEX) },
    key,
    base64ToBytes(blob)
  );
  return new TextDecoder().decode(new Uint8Array(plain));
}

function encodeForm(values) {
  const parts = [];
  const keys = Object.keys(values || {});
  for (let i = 0; i < keys.length; i++) {
    const value = values[keys[i]];
    if (value === undefined || value === null) continue;
    parts.push(encodeURIComponent(keys[i]) + "=" + encodeURIComponent(String(value)));
  }
  return parts.join("&");
}

async function call(route, params, method) {
  const verb = String(method || "POST").toUpperCase();
  const values = Object.assign(
    {
      bundleId: "com.pwa.mater",
      version: "1.3.2",
      oauth_type: "web",
      language: "zh",
      via: "pwa",
      oauth_id: state.oauth,
      trace_id: state.oauth,
      token: ""
    },
    params || {}
  );
  const qs = encodeForm(values);
  const lines = [state.line].concat(API_LINES.filter((item) => item !== state.line));
  let lastError = null;
  for (let i = 0; i < lines.length; i++) {
    const api = lines[i].replace(/\/+$/, "");
    try {
      const headers = {
        "User-Agent": UA,
        Accept: "application/json, text/plain, */*",
        Referer: SITE + "/",
        Origin: SITE
      };
      if (verb !== "GET") headers["Content-Type"] = "application/x-www-form-urlencoded";
      const res = await fetch(api + route + (verb === "GET" ? "?" + qs : ""), {
        method: verb,
        headers: headers,
        body: verb === "GET" ? undefined : qs,
        timeoutMs: 20000
      });
      if (!res.ok) throw new Error("野果返回 HTTP " + res.status);
      const envelope = JSON.parse(await res.text());
      if (number(envelope.errcode) !== 0) {
        throw new Error(text(envelope.msg) || ("野果接口失败 " + text(envelope.errcode)));
      }
      const payload = JSON.parse(await decryptPayload(envelope.data));
      state.line = api;
      if (payload && typeof payload === "object" && "data" in payload) {
        const data = payload.data;
        return data && typeof data === "object" ? data : { value: data };
      }
      return payload && typeof payload === "object" ? payload : { value: payload };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("野果请求失败: " + (lastError && lastError.message ? lastError.message : "线路不可用"));
}

async function contentOptions() {
  if (state.options) return state.options;
  try {
    const data = await call("/api/home/contentOptions", {}, "GET");
    if (data && typeof data === "object" && Object.keys(data).length) {
      state.options = data;
      return state.options;
    }
  } catch (error) {
    // 失败不写缓存：下次请求重试，避免一次瞬时失败导致分类/筛选永久为空
  }
  return {};
}

function optionRows(block) {
  const list = block && Array.isArray(block.list) ? block.list : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const row = list[i];
    if (!row || typeof row !== "object") continue;
    const value = row.value === undefined || row.value === null ? "" : String(row.value).trim();
    const name = text(row.name).trim();
    if (!value || !name) continue;
    out.push({ value: value, name: name });
  }
  return out;
}

function tagNames(tags) {
  const out = [];
  const list = Array.isArray(tags) ? tags : [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else if (item && typeof item === "object") {
      const name = text(item.name || item.title).trim();
      if (name) out.push(name);
    }
  }
  return out;
}

function toItem(row) {
  const raw = row || {};
  const rid = text(raw.video_id || raw.id).trim();
  if (!rid) return null;
  const remarks = [];
  const status = text(raw.serialize_status_text).trim();
  if (status) remarks.push(status);
  const hot = text(raw.play_count_text).trim();
  if (hot) remarks.push(hot);
  const tags = tagNames(raw.tags).slice(0, 3);
  if (tags.length) remarks.push(tags.join("·"));
  return {
    vod_id: rid,
    vod_name: text(raw.title).trim() || ("野果 " + rid),
    vod_pic: text(raw.cover).trim(),
    vod_remarks: remarks.join(" · ")
  };
}

async function home(filter) {
  const options = await contentOptions();
  const vf = options.video_filter || {};
  const classes = [];
  const themes = optionRows(vf.theme);
  for (let i = 0; i < themes.length; i++) {
    classes.push({ type_id: "theme:" + themes[i].value, type_name: themes[i].name });
  }
  const filters = [];
  for (let i = 0; i < FILTER_DIMS.length; i++) {
    const key = FILTER_DIMS[i][0];
    const rows = optionRows(vf[key]).filter((row) => row.value !== "0" && row.name !== "全部");
    if (!rows.length) continue;
    filters.push({
      key: key,
      name: FILTER_DIMS[i][1],
      options: rows.map((row) => ({ value: row.value, name: row.name }))
    });
  }
  return {
    class: classes,
    filters: filters,
    // 没有独立榜单接口：用 exploreList 的 recommend=1/2 做真实排序映射（热播 / 最新）。
    rankings: [
      { id: "hot", name: "热播榜" },
      { id: "new", name: "最新榜" }
    ]
  };
}

async function category(tid, page, filter, extend) {
  const current = Math.max(1, number(page) || 1);
  const key = text(tid).trim();
  const params = { page: current, limit: PAGE_SIZE };
  if (key.indexOf("theme:") === 0) {
    params.theme = key.slice(6);
    params.recommend = 1;
  } else if (key === "new") {
    params.recommend = 2;
  } else {
    params.recommend = 1;
  }
  const extra = filter || {};
  for (let i = 0; i < FILTER_DIMS.length; i++) {
    const dim = FILTER_DIMS[i][0];
    const value = text(extra[dim]).trim();
    if (value && value !== "all" && value !== "0") params[dim] = value;
  }
  const data = await call("/api/theater/exploreList", params);
  const rows = Array.isArray(data.list) ? data.list : [];
  const total = number(data.total);
  const limit = number(data.limit) || PAGE_SIZE;
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return {
    page: current,
    pagecount: total > 0 ? Math.ceil(total / limit) : 0,
    hasMore: total > 0 ? current * limit < total : rows.length >= limit,
    list: list
  };
}

async function search(keyword, quick, page) {
  const word = text(keyword).trim();
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 0, hasMore: false, list: [] };
  const data = await call("/api/search/result", {
    keyword: word,
    tab: "video",
    page: current,
    limit: PAGE_SIZE
  });
  const rows = Array.isArray(data.list) ? data.list : [];
  const total = number(data.total);
  const limit = number(data.limit) || PAGE_SIZE;
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return {
    page: current,
    pagecount: total > 0 ? Math.ceil(total / limit) : 0,
    hasMore: data.has_more === true || (total > 0 ? current * limit < total : rows.length >= limit),
    list: list
  };
}

async function detail(id) {
  const rid = text(id).replace(/^yeguo:/, "").trim();
  if (!rid) throw new Error("缺少野果剧集 ID");
  const data = await call("/api/playlet/detail", {
    video_id: rid,
    id: rid,
    episode_id: "0",
    related_limit: "0"
  });
  const rows = Array.isArray(data.episodes) ? data.episodes : [];
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    if (row.is_adv === true || row.is_adv === 1 || row.is_adv === "1") continue;
    const eid = text(row.id).trim();
    const no = number(row.sort) || (i + 1);
    if (!eid || no < 1) continue;
    episodes.push({
      no: no,
      title: (text(row.title).trim() || ("第" + no + "集")).replace(/[#$]/g, ""),
      eid: eid
    });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) throw new Error("野果没有返回可播放剧集");

  const base = toItem({
    video_id: data.video_id || rid,
    title: data.title,
    cover: data.cover,
    serialize_status_text: data.serialize_status_text,
    play_count_text: data.play_count_text,
    tags: data.tags
  }) || { vod_name: "野果 " + rid, vod_pic: "", vod_remarks: "" };
  const playUrls = [];
  for (let i = 0; i < episodes.length; i++) {
    playUrls.push(episodes[i].title + "$" + rid + ":" + episodes[i].eid);
  }
  return {
    list: [{
      vod_id: rid,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(data.description).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      vod_remarks: base.vod_remarks || ("共 " + episodes.length + " 集"),
      vod_play_from: "野果",
      vod_play_url: playUrls.join("#")
    }]
  };
}

async function play(flag, id, flags) {
  const raw = text(id).replace(/^yeguo:/, "").trim();
  const cut = raw.indexOf(":");
  const rid = cut >= 0 ? raw.slice(0, cut) : raw;
  const eid = cut >= 0 ? raw.slice(cut + 1) : "";
  if (!rid || !eid) throw new Error("野果缺少播放参数");
  const data = await call("/api/playlet/play", {
    playlet_id: rid,
    video_id: rid,
    episode_id: eid
  });
  let url = text(data.video_url).trim() || text(data.video_url_h265).trim();
  if (url.indexOf("//") === 0) url = "https:" + url;
  if (!/^https?:\/\//i.test(url)) throw new Error("野果没有返回播放地址");
  return {
    parse: 0,
    url: url,
    header: { "User-Agent": UA, Referer: SITE + "/" }
  };
}

function init(extend) {
  state.options = null;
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

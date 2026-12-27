/**
 * 黄果旧版（新版 App 接口）CatPawOpen Spider
 *
 * 黄果旧 App 的 /api/app/playlet-* 接口已下线/访客登录被限流，封面旧域名也已失效；
 * 现改用同一平台新版 H5 接口（与 d2pypzndaqisk 前端一致）：
 *   模块   /api/app/modules/list/v2 → dramaPage/homePage 中 DRAMA 模块
 *   首页   /api/app/media/drama/home {moduleId,pageNumber,pageSize}
 *   榜单   /api/app/media/drama/list {sortType:1热播/2最新/4收藏,pageNumber,pageSize}
 *   标签   /api/app/tag/conf/list / /api/app/media/library/search
 *   搜索   /api/app/media/search {keyword,kind:4,pageNumber,pageSize}
 *   详情   /api/app/media/info {id} + /api/app/media_content/list
 *   播放   /api/app/vid/h5/m3u8/{videoUrl}?token=&c=CDN
 *
 * 请求参数仍走 AES-128-CBC（parameterKey/parameterIv），响应密文按 interfaceKey 解密。
 */
const meta = {
  id: "huangguo-legacy",
  name: "黄果旧版",
  version: "2.0.0",
  tier: "private",
  content: "成人短剧",
  noDirect: false,
  proxy: "",
  description: "黄果短剧新版接口 · 成人短剧 · 频道/标签筛选/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/huangguo-legacy.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/huangguo-legacy.js"
};

const BASES = [
  "https://d31pgsjbfnn8fq.cloudfront.net",
  "https://d3g495gr5mf1dy.cloudfront.net",
  "https://adjasdhk.rlkfus.cn"
];
const FRONT = "https://d2pypzndaqisk.cloudfront.net";
const CDN = "https://sjljsla.lkkwip.cn";
const COVER_CDN = "https://zzzznnn.lkkwip.cn/";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1";
const INTERFACE_KEY_HEX = "65dc07d1b7915c6b2937432b091837a7";
const PARAM_KEY = "BxJand%xf5h3sycH";
const PARAM_IV = "BxJand%xf5h3sycH";
const PAGE_SIZE = 20;

const state = { token: "", device: "", base: "", modules: null, modulesAt: 0, tags: null, tagsAt: 0 };
const TTL = 30 * 60 * 1000;

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const failure = (message, code) => Object.assign(new Error(message), { code: code || "UPSTREAM" });

function asciiBytes(value) {
  const raw = text(value);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 0xff;
  return out;
}
function bytesFromBase64(value) {
  const raw = atob(text(value).trim());
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function base64FromBytes(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return btoa(raw);
}
function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
function utf8Bytes(value) {
  return new TextEncoder().encode(text(value));
}
function utf8Text(bytes) {
  return new TextDecoder().decode(bytes);
}
async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}
async function aesEncrypt(plain, key, iv) {
  const k = await crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["encrypt"]);
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv }, k, plain));
}
async function aesDecrypt(cipher, key, iv) {
  const k = await crypto.subtle.importKey("raw", key, { name: "AES-CBC" }, false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv }, k, cipher));
}

async function encryptParam(value) {
  const out = await aesEncrypt(utf8Bytes(JSON.stringify(value)), asciiBytes(PARAM_KEY), asciiBytes(PARAM_IV));
  return base64FromBytes(out);
}

async function decryptResponse(dataString) {
  const payload = bytesFromBase64(dataString);
  if (payload.length < 12) throw failure("响应密文过短", "INVALID_RESPONSE");
  const prefix = payload.slice(0, 12);
  const mixed = concatBytes(asciiBytes(INTERFACE_KEY_HEX), prefix);
  const half = mixed.length >> 1;
  const seed = (await sha256(mixed)).slice(8, 24);
  const left = concatBytes(seed, mixed.slice(0, half));
  const right = concatBytes(mixed.slice(half), seed);
  const h1 = await sha256(left);
  const h2 = await sha256(right);
  const key = concatBytes(concatBytes(h1.slice(0, 8), h2.slice(8, 24)), h1.slice(24));
  const iv = concatBytes(concatBytes(h2.slice(0, 4), h1.slice(12, 20)), h2.slice(28));
  const body = payload.slice(12);
  if (body.length % 16) throw failure("响应密文未对齐", "INVALID_RESPONSE");
  return utf8Text(await aesDecrypt(body, key, iv));
}

function newDevice() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex.toUpperCase() + Date.now();
}

function userAgent() {
  if (!state.device) state.device = newDevice();
  return "BuildID=com.abc.Butterfly;SysType=ios;DevID=" + state.device +
    ";Ver=1.0.0;DevType=iPhone;DeviceBrand=APPLE;DeviceModel=iPhone;SystemName=iOS;SystemVersion=18.7;Terminal=1;IsH5=1;Sid=00000000000000000000000000000000";
}

function apiHeaders() {
  return {
    Accept: "application/json",
    temp: "test",
    "X-User-Agent": userAgent(),
    "User-Agent": UA,
    Origin: FRONT,
    Referer: FRONT + "/"
  };
}

function bases() {
  const out = BASES.slice();
  if (state.base) {
    const i = out.indexOf(state.base);
    if (i > 0) out.splice(i, 1);
    if (i !== 0) out.unshift(state.base);
  }
  return out;
}

async function login(force, retried) {
  if (state.token && !force) return state.token;
  if (!state.device) state.device = newDevice();
  const dataParam = await encryptParam({ devID: state.device, sysType: "ios", isAppStore: false });
  const list = bases();
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    const base = list[i];
    try {
      const res = await fetch(base + "/api/app/mine/login/h5", {
        method: "POST",
        headers: Object.assign({}, apiHeaders(), { "Content-Type": "application/json" }),
        body: JSON.stringify({ data: dataParam }),
        timeoutMs: 10000
      });
      const envelope = JSON.parse(await res.text());
      let data = envelope && envelope.data;
      if (typeof data === "string") data = JSON.parse(await decryptResponse(data));
      const token = data && (data.token || data.accessToken);
      if (!token) throw failure("黄果旧版访客登录失败（" + text(envelope && (envelope.msg || envelope.code || "no token")).slice(0, 60) + "）", "AUTH_FAILED");
      state.token = String(token);
      state.base = base;
      return state.token;
    } catch (error) {
      lastError = error;
    }
  }
  if (!retried && !/frequently|频繁/i.test(String(lastError && lastError.message))) {
    state.device = newDevice();
    return await login(true, true);
  }
  throw lastError || failure("黄果旧版访客登录失败", "AUTH_FAILED");
}

async function callApi(method, path, params, retried) {
  const token = await login(false, false);
  const list = bases();
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    const base = list[i];
    try {
      let url = base + path;
      const headers = Object.assign({}, apiHeaders(), { Authorization: token });
      let body;
      if (method === "POST") {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify({ data: await encryptParam(params || {}) });
      } else if (params) {
        url += (url.indexOf("?") >= 0 ? "&" : "?") + "data=" + encodeURIComponent(await encryptParam(params));
      }
      const res = await fetch(url, { method: method, headers: headers, body: body, timeoutMs: 15000 });
      let envelope;
      try {
        envelope = JSON.parse(await res.text());
      } catch {
        throw failure("黄果旧版返回 " + res.status, "HTTP_" + res.status);
      }
      const code = text(envelope.code).replace(/"/g, "");
      if (code && code !== "200" && code !== "0" && code !== "null") {
        if ((code === "5005" || code === "5009") && !retried) {
          state.token = "";
          return await callApi(method, path, params, true);
        }
        throw failure("黄果旧版：" + text(envelope.msg || code).slice(0, 100), "UPSTREAM");
      }
      let data = envelope.data;
      if (typeof data === "string" && envelope.hash) {
        try {
          data = JSON.parse(await decryptResponse(data));
        } catch {
          if (!retried) {
            state.token = "";
            return await callApi(method, path, params, true);
          }
          throw failure("黄果旧版响应解密失败", "INVALID_RESPONSE");
        }
      }
      if (data === null || data === undefined) throw failure("黄果旧版没有返回数据", "EMPTY");
      if (state.base !== base) state.base = base;
      return data;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || failure("黄果旧版请求失败", "REQUEST_FAILED");
}

function api(path, params, retried) {
  return callApi("GET", path, params, retried);
}
function apiPost(path, params, retried) {
  return callApi("POST", path, params, retried);
}

function coverUrl(value) {
  const raw = text(value).trim();
  if (!raw) return "";
  if (raw.indexOf("//") === 0) return "https:" + raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  return COVER_CDN + raw.replace(/^\/+/, "");
}

function cleanName(value) {
  return text(value).replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D\u20E3]/gu, "").replace(/\s+/g, " ").trim();
}

function toItem(row) {
  const raw = row || {};
  const id = text(raw.id).trim();
  if (!id) return null;
  const cover = coverUrl(raw.verticalCover || raw.horizontalCover || raw.cover || raw.img || raw.pic);
  const parts = [];
  const total = number(raw.totalEpisode || raw.currentEpisode);
  if (total > 0) parts.push("共 " + total + " 集");
  const tags = Array.isArray(raw.tagDetails) ? raw.tagDetails : [];
  const names = [];
  for (let i = 0; i < tags.length && names.length < 3; i++) {
    const name = cleanName(tags[i] && tags[i].name);
    if (name) names.push(name);
  }
  if (names.length) parts.push(names.join("·"));
  return {
    vod_id: id,
    vod_name: cleanName(raw.title || raw.name).slice(0, 200) || ("黄果旧版 " + id),
    vod_pic: cover,
    vod_remarks: parts.join(" · ")
  };
}

function countOf(data) {
  return Array.isArray(data) ? data : data && Array.isArray(data.list) ? data.list : [];
}

async function dramaModules() {
  if (state.modules && Date.now() - state.modulesAt < TTL) return state.modules;
  const out = await api("/api/app/modules/list/v2");
  const rows = [];
  const seen = {};
  const home = Array.isArray(out && out.homePage) ? out.homePage : [];
  for (let i = 0; i < home.length; i++) {
    const row = home[i];
    if (!row || !row.id) continue;
    if (text(row.homeContentType).toUpperCase() !== "DRAMA") continue;
    const id = text(row.id);
    if (seen[id]) continue;
    seen[id] = true;
    rows.push({ id: id, name: cleanName(row.moduleName || row.name || id) || id });
  }
  if (!rows.length) {
    const page = Array.isArray(out && out.dramaPage) ? out.dramaPage : [];
    for (let i = 0; i < page.length; i++) {
      const row = page[i];
      const id = text(row && row.id);
      if (!id || seen[id]) continue;
      seen[id] = true;
      rows.push({ id: id, name: cleanName(row.moduleName || row.name || id) || id });
    }
  }
  state.modules = rows;
  state.modulesAt = Date.now();
  return rows;
}

async function tagOptions() {
  if (state.tags && Date.now() - state.tagsAt < TTL) return state.tags;
  try {
    const out = await api("/api/app/media_tag/list", { pageNumber: 1, pageSize: 60 });
    const rows = Array.isArray(out && out.list) ? out.list : [];
    const list = [];
    const seen = {};
    for (let i = 0; i < rows.length && list.length < 30; i++) {
      const row = rows[i] || {};
      if (row.isDelete === true) continue;
      if (row.kind != null && Number(row.kind) !== 8) continue;
      if (row.dimension && text(row.dimension) !== "剧场") continue;
      const id = text(row.id).trim();
      const name = cleanName(row.name).slice(0, 12);
      if (!id || !name || seen[id] || seen["n:" + name]) continue;
      seen[id] = true;
      seen["n:" + name] = true;
      list.push({ id: id, name: name });
    }
    if (list.length) {
      state.tags = list;
      state.tagsAt = Date.now();
    }
    return list;
  } catch (error) {
    return [];
  }
}

function sortOfKey(key) {
  if (key === "latest") return 2;
  if (key === "collect") return 4;
  return 1;
}

async function pageFromDramaList(params, current) {
  const data = await api("/api/app/media/drama/list", params);
  const rows = countOf(data);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return { page: current, pagecount: current + 1, hasMore: Boolean(data && data.hasNext), list: list };
}

async function pageFromModule(moduleId, current) {
  const data = await api("/api/app/media/drama/home", { moduleId: moduleId, pageNumber: current, pageSize: PAGE_SIZE });
  const rows = countOf(data && data.grid);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  const hasMore = Boolean(data && data.grid && data.grid.hasNext);
  return { page: current, pagecount: current + 1, hasMore: hasMore, list: list };
}

async function pageFromTag(tagId, sortType, current) {
  const data = await apiPost("/api/app/media/library/search", {
    tagIds: [String(tagId)],
    sortType: sortType,
    pageNumber: current,
    pageSize: PAGE_SIZE,
    mediaType: "drama"
  });
  const rows = countOf(data);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return { page: current, pagecount: current + 1, hasMore: Boolean(data && data.hasNext), list: list };
}

async function home(filter) {
  const modules = await dramaModules();
  const tags = await tagOptions();
  const classes = modules.map((row) => ({ type_id: "mod:" + row.id, type_name: row.name }));
  const filters = [];
  if (tags.length) {
    filters.push({
      key: "tag_id",
      name: "标签",
      types: [],
      options: tags.map((row) => ({ value: row.id, name: row.name }))
    });
  }
  return {
    class: classes,
    filters: filters,
    rankings: [
      { id: "rank:hot", name: "热播榜" },
      { id: "rank:latest", name: "最新上架" },
      { id: "rank:collect", name: "最多收藏" }
    ]
  };
}

async function category(tid, page, filter, extend) {
  const current = Math.max(1, number(page) || 1);
  const key = text(tid).trim();
  const pickedTag = filter && filter.tag_id ? text(filter.tag_id).trim() : "";
  let sortType = 1;
  if (key === "rank:latest" || key === "latest") sortType = 2;
  else if (key === "rank:collect" || key === "collect") sortType = 4;
  else if (key === "rank:hot" || key === "hot") sortType = 1;

  if (pickedTag) return await pageFromTag(pickedTag, sortType, current);
  if (key.indexOf("mod:") === 0) return await pageFromModule(key.slice(4), current);
  if (key === "rank:hot" || key === "rank:latest" || key === "rank:collect" || key === "hot" || key === "latest" || key === "collect") {
    return await pageFromDramaList({ sortType: sortType, pageNumber: current, pageSize: PAGE_SIZE }, current);
  }
  const modules = await dramaModules();
  if (modules.length) {
    let target = null;
    for (let i = 0; i < modules.length; i++) {
      if (modules[i].id === key) {
        target = modules[i];
        break;
      }
    }
    if (target) return await pageFromModule(target.id, current);
  }
  return await pageFromDramaList({ sortType: 1, pageNumber: current, pageSize: PAGE_SIZE }, current);
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 0, hasMore: false, list: [] };
  const data = await api("/api/app/media/search", { keyword: word, kind: 4, pageNumber: current, pageSize: PAGE_SIZE, sortType: 1 });
  const rows = countOf(data);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return { page: current, pagecount: current + 1, hasMore: Boolean(data && data.hasNext), list: list };
}

async function allEpisodes(rid) {
  const rows = [];
  for (let page = 1; page <= 50; page++) {
    const data = await api("/api/app/media_content/list", {
      mediaId: rid,
      sortType: 0,
      pageNumber: page,
      pageSize: 100
    });
    const part = countOf(data);
    for (let i = 0; i < part.length; i++) rows.push(part[i]);
    if (!data || !data.hasNext || part.length === 0) break;
  }
  return rows;
}

async function detail(id) {
  const rid = text(id).replace(/^huangguo-legacy:/, "").trim();
  if (!/^[0-9a-f]{16,32}$/i.test(rid)) throw failure("无效的黄果旧版剧集 ID", "INVALID_ID");
  const data = await api("/api/app/media/info", { id: rid });
  const info = toItem(data);
  if (!info) throw failure("黄果旧版没有返回这部剧", "NOT_FOUND");
  const rows = await allEpisodes(rid);
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const no = number(row.episodeNumber) || i + 1;
    episodes.push({
      no: no,
      title: (cleanName(row.name || row.title) || ("第 " + no + " 集")).replace(/[#$]/g, "")
    });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) throw failure("黄果旧版没有返回可播放分集", "MISSING_EPISODE");
  return {
    list: [{
      vod_id: rid,
      vod_name: info.vod_name,
      vod_pic: info.vod_pic,
      vod_content: text(data && data.summary).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      vod_remarks: "共 " + episodes.length + " 集",
      vod_play_from: "黄果旧版",
      vod_play_url: episodes.map((ep) => ep.title + "$" + rid + ":" + ep.no).join("#")
    }]
  };
}

async function play(flag, id, flags) {
  const raw = text(id).replace(/^huangguo-legacy:/, "").trim();
  const cut = raw.lastIndexOf(":");
  const rid = cut >= 0 ? raw.slice(0, cut) : raw;
  const epNo = cut >= 0 ? number(raw.slice(cut + 1)) : 0;
  if (!rid || !epNo) throw failure("黄果旧版缺少播放参数", "MISSING_EPISODE");
  const rows = await allEpisodes(rid);
  let hit = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const no = number(row.episodeNumber) || i + 1;
    if (no === epNo) {
      hit = row;
      break;
    }
  }
  const videoUrl = text(hit && (hit.videoUrl || hit.h265Url)).trim();
  if (!hit || !videoUrl) throw failure("这一集没有可用的播放地址", "NO_URL");
  const token = await login(false, false);
  const base = state.base || BASES[0];
  const url = base + "/api/app/vid/h5/m3u8/" + encodeURIComponent(videoUrl) + "?token=" + encodeURIComponent(token) + "&c=" + encodeURIComponent(CDN);
  return {
    parse: 0,
    url: url,
    header: { "User-Agent": UA, Referer: FRONT + "/" }
  };
}

function init(extend) {
  state.token = "";
  state.modules = null;
  state.modulesAt = 0;
  state.tags = null;
  state.tagsAt = 0;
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

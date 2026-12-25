/**
 * 黄果旧版（旧 App 协议）CatPawOpen Spider
 *
 * 与禁果旧版共用同一套 App 协议：
 *   请求参数 JSON → AES-128-CBC（parameterKey / parameterIV）→ data 查询参数
 *   响应信封 data 密文 → 前 12 字节随机前缀 + interfaceKey 派生 AES-256 key/iv
 *   设备号 POST /api/app/mine/login/h5 换访客 token
 */
const meta = {
  id: "huangguo-legacy",
  name: "黄果旧版",
  version: "1.0.0",
  tier: "private",
  content: "成人短剧",
  noDirect: false,
  proxy: "",
  description: "旧版 App 接口 · 成人短剧 · 旧剧库/分类/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/huangguo-legacy.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/huangguo-legacy.js"
};

const BASES = ["https://dr6skssi3nxbk.cloudfront.net"];
const FRONT = "https://d2pypzndaqisk.cloudfront.net";
const CDN = "https://sjljsla.lkkwip.cn";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6 Mobile/15E148 Safari/604.1";
const INTERFACE_KEY_HEX = "65dc07d1b7915c6b2937432b091837a7";
const PARAM_KEY = "BxJand%xf5h3sycH";
const PARAM_IV = "BxJand%xf5h3sycH";
const PAGE_SIZE = 20;
const TTL = 30 * 60 * 1000;

const state = { token: "", device: "", base: "", tabs: null, tabsAt: 0 };
const tabCache = new Map();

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

async function api(path, params, retried) {
  const token = await login(false, false);
  const list = bases();
  let lastError = null;
  for (let i = 0; i < list.length; i++) {
    const base = list[i];
    try {
      let url = base + path;
      if (params) url += (url.indexOf("?") >= 0 ? "&" : "?") + "data=" + encodeURIComponent(await encryptParam(params));
      const res = await fetch(url, {
        method: "GET",
        headers: Object.assign({}, apiHeaders(), { Authorization: token }),
        timeoutMs: 15000
      });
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
          return await api(path, params, true);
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
            return await api(path, params, true);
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

function coverUrl(value) {
  const raw = text(value).trim();
  if (!raw) return "";
  if (raw.indexOf("//") === 0) return "https:" + raw;
  if (/^https?:\/\//i.test(raw)) return raw;
  const path = raw.replace(/^\/+/, "");
  return (path.indexOf("upload") === 0 ? "https://pic.zdmhyg.cn/" : "https://zzzznnn.lkkwip.cn/") + path;
}

function toItem(row, tabName) {
  const episodeCount = number(row && (row.totalEpisode || row.updateEpisode));
  const tags = [];
  if (row && row.anchor) tags.push(text(row.anchor).slice(0, 12));
  const rawTags = Array.isArray(row && row.tagNames) ? row.tagNames : [];
  for (let i = 0; i < rawTags.length && tags.length < 3; i++) {
    if (rawTags[i]) tags.push(String(rawTags[i]).slice(0, 12));
  }
  const remarks = [];
  if (episodeCount) remarks.push("共 " + episodeCount + " 集");
  if (tags.length) remarks.push(tags.join("·"));
  return {
    vod_id: text(row && row.id),
    vod_name: text(row && row.title).slice(0, 200),
    vod_pic: coverUrl(row && (row.cover || row.horizontalCover)),
    vod_remarks: remarks.join(" · ")
  };
}

async function tabs() {
  if (state.tabs && Date.now() - state.tabsAt < TTL) return state.tabs;
  const data = await api("/api/app/playlet-tab/all");
  const rows = Array.isArray(data) ? data : (data && data.list) || [];
  const items = [];
  for (let i = 0; i < rows.length; i++) {
    const tab = rows[i];
    if (tab && tab.id && tab.name) items.push({ id: String(tab.id), name: String(tab.name).slice(0, 24) });
  }
  if (!items.length) throw failure("黄果旧版没有返回可用分类", "EMPTY");
  state.tabs = items;
  state.tabsAt = Date.now();
  return items;
}

async function tabPage(tabId, page) {
  const current = Math.max(1, number(page) || 1);
  const key = "tab:" + tabId + ":" + current;
  const hit = tabCache.get(key);
  if (hit && Date.now() - hit.at < 3 * 60 * 1000) return hit.value;
  const data = await api("/api/app/playlet/home/tab/" + encodeURIComponent(tabId), {
    pageNumber: current,
    pageSize: PAGE_SIZE,
    tabSortType: "1"
  });
  const rows = Array.isArray(data && data.list) ? data.list : [];
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item.vod_id && item.vod_name) list.push(item);
  }
  const result = {
    page: current,
    pagecount: rows.length >= PAGE_SIZE ? current + 1 : current,
    hasMore: rows.length >= PAGE_SIZE,
    list: list
  };
  tabCache.set(key, { at: Date.now(), value: result });
  if (tabCache.size > 48) tabCache.delete(tabCache.keys().next().value);
  return result;
}

async function home(filter) {
  const list = await tabs();
  return {
    class: list.map((tab) => ({ type_id: tab.id, type_name: tab.name })),
    filters: [],
    rankings: []
  };
}

async function category(tid, page, filter, extend) {
  let key = text(tid).trim();
  if (!key || key === "new" || key === "latest" || key === "rank:hot") {
    const list = await tabs();
    key = list[0].id;
  }
  return await tabPage(key, page);
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 0, hasMore: false, list: [] };
  const data = await api("/api/app/playlet/keyword/search", {
    keyword: word,
    pageNumber: current,
    pageSize: PAGE_SIZE
  });
  const rows = Array.isArray(data && data.list) ? data.list : [];
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item.vod_id && item.vod_name) list.push(item);
  }
  return {
    page: current,
    pagecount: rows.length >= PAGE_SIZE ? current + 1 : current,
    hasMore: rows.length >= PAGE_SIZE,
    list: list
  };
}

async function detail(id) {
  const rid = text(id).replace(/^huangguo-legacy:/, "").trim();
  if (!/^[0-9a-f]{16,32}$/i.test(rid)) throw failure("无效的黄果旧版剧集 ID", "INVALID_ID");
  const data = await api("/api/app/playlet/detail/" + encodeURIComponent(rid));
  const info = toItem(data);
  if (!info.vod_name) throw failure("黄果旧版没有返回这部剧", "NOT_FOUND");
  let rows = Array.isArray(data && data.chapters) ? data.chapters : [];
  if (!rows.length) {
    const extra = await api("/api/app/playlet-chapter/list/" + encodeURIComponent(rid));
    rows = Array.isArray(extra) ? extra : (extra && extra.list) || [];
  }
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const no = number(row.currentEpisode) || i + 1;
    episodes.push({
      no: no,
      title: (text(row.title).trim() || ("第 " + no + " 集")).replace(/[#$]/g, ""),
      videoUrl: text(row.videoUrl)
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
  const data = await api("/api/app/playlet/detail/" + encodeURIComponent(rid));
  let rows = Array.isArray(data && data.chapters) ? data.chapters : [];
  if (!rows.length) {
    const extra = await api("/api/app/playlet-chapter/list/" + encodeURIComponent(rid));
    rows = Array.isArray(extra) ? extra : (extra && extra.list) || [];
  }
  let hit = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const no = number(row.currentEpisode) || i + 1;
    if (no === epNo) {
      hit = row;
      break;
    }
  }
  if (!hit || !hit.videoUrl) throw failure("这一集没有可用的播放地址", "NO_URL");
  const token = await login(false, false);
  const base = state.base || BASES[0];
  const url = base + "/api/app/vid/h5/m3u8/" + encodeURIComponent(hit.videoUrl) + "?token=" + encodeURIComponent(token) + "&c=" + encodeURIComponent(CDN);
  return {
    parse: 0,
    url: url,
    header: { "User-Agent": UA, Referer: FRONT + "/" }
  };
}

function init(extend) {
  state.token = "";
  state.tabs = null;
  state.tabsAt = 0;
  tabCache.clear();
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

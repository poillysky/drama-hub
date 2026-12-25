/**
 * 围观短剧（小米系 / com.fenxiang.storyline）Spider (weiguan.js)
 *
 * 数据来源：围观短剧 App 开放接口（api.drama.9ddm.com/drama）。
 *   首页     POST drama/home/tab           {deviceId,page,pageSize,tab}
 *   首页聚合 POST drama/home/communityV2   {page,pageSize,requestType}
 *   榜单索引 GET  drama/rank/index         → 1热播/2飙升/3新剧/4好剧/5好看
 *   榜单列表 GET  drama/rank/list          rankType,page,pageSize
 *   推荐分类 POST drama/home/recommend/category  categoryType,page,pageSize
 *   搜索     POST drama/home/searchV2       {keyword,pageNo,pageSize}
 *   详情/取流GET  drama/play/h5/detail       oneId,playOrder,os_type=2
 *
 * 请求要点：query 必须带 deviceId + os_type=2 + clientInfo(=deviceId)，
 *   否则服务端返回 403/1002。详情与播放同用 play/h5/detail：
 *   返回 h5PlayUrl(Base64) + h5PlayKey(Base64)，AES-CBC 解密后得到
 *   { super, normal, high } 三档 MP4 直链（tv-video.cdn.drama.9ddm.com，无 Referer 依赖）。
 */
const meta = {
  id: "weiguan",
  name: "围观",
  version: "1.1.0",
  tier: "serious",
  content: "短剧",
  noDirect: false,
  proxy: "",
  description: "App 接口 · 短剧 · 榜单/分类/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/weiguan.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/weiguan.js"
};

const API = "https://api.drama.9ddm.com/drama/";
const DEVICE_ID = "wg-dev-" + "9ddm1234abcd5678";
const UA = "okhttp/4.12.0";

const TTL = 10 * 60 * 1000;
const PAGE_SIZE = 10;
const RANK_PAGE_SIZE = 30;
const cache = new Map();

// 榜单接口 rank/list 需要会话签名：POST session/create 协商 ECDH(RSA 加密客户端公钥)，
// 之后每个请求按参数排序 + timestamp + nonce 做 HMAC-SHA256，并在请求头带 X-Session-Id 等。
const SESSION_TTL = 5 * 60 * 1000;
const RSA_N_HEX = "af3810706f2a13c8b322720ac759626b6426c75b73cec740078f683ed6abd835e0f0c1cefea0bcbf2c76e894200474c4636152d456c039dfb2669a34aaad8216ac44e55aac8f6caaffa8a8b83c6798cb85a1a8999327b2a1b7979fc9c2572a8c9f3b52a2d176e3c9441e0689874ab61076483f11c1a75b825c4a0b7bba934ece1e529243ecad33e3dd92373423b0d76864e94290a7eeb117f78973f5b67d323fc8f77e42ddf218c8d99794037dff320c88e2a0dca548a5fb8ab6694c5c65611cc66d7a492f40e435a6a7a5e8722a911e29020c1685e39ce97c3cf7af2d7fea4ee7b581d132add8996c6c2286add07c56d12f3d2402584ae05c0a8348eee22447";
const RSA_E = 65537n;
const RSA_N = BigInt("0x" + RSA_N_HEX);
const SIGN_DEVICE_NAME = "2201123C";
let sessionInfo = null;
let sessionAt = 0;
let sessionTask = null;

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};

function memo(key, ttl, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = loader();
  cache.set(key, { at: Date.now(), value: value });
  if (cache.size > 96) cache.delete(cache.keys().next().value);
  return value;
}

function base64ToBytes(value) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16);
    out += h.length < 2 ? "0" + h : h;
  }
  return out;
}

function bytesToBase64(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i]);
  return btoa(raw);
}

function utf8Bytes(value) {
  return new TextEncoder().encode(String(value));
}

function queryString(params) {
  return Object.keys(params || {})
    .map((key) => encodeURIComponent(key) + "=" + encodeURIComponent(text(params[key])))
    .join("&");
}

function randomBytes(size) {
  const out = new Uint8Array(size);
  crypto.getRandomValues(out);
  return out;
}

function localBytes(value) {
  const view = value instanceof Uint8Array ? value : new Uint8Array(value);
  const bytes = new Uint8Array(view.byteLength);
  bytes.set(view);
  return bytes;
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

// RSA/ECB/PKCS1Padding 加密（公钥固定为 App 内置的非 staging 公钥）
function rsaEncrypt(text) {
  const msg = utf8Bytes(text);
  const k = 256;
  const psLen = k - 3 - msg.length;
  if (psLen < 8) throw new Error("RSA 明文过长");
  const em = new Uint8Array(k);
  em[0] = 0;
  em[1] = 2;
  let pos = 2;
  let filled = 0;
  while (filled < psLen) {
    const chunk = randomBytes(psLen - filled + 8);
    for (let i = 0; i < chunk.length && filled < psLen; i++) {
      if (chunk[i] !== 0) {
        em[pos++] = chunk[i];
        filled++;
      }
    }
  }
  em[pos++] = 0;
  for (let i = 0; i < msg.length; i++) em[pos++] = msg[i];
  let m = 0n;
  for (let i = 0; i < em.length; i++) m = (m << 8n) | BigInt(em[i]);
  let c = modPow(m, RSA_E, RSA_N);
  const out = new Uint8Array(k);
  for (let i = k - 1; i >= 0; i--) {
    out[i] = Number(c & 255n);
    c >>= 8n;
  }
  return bytesToBase64(out);
}

// App 的 CommonParams：参与签名，同时服务端也要求这些字段齐全
function signedCommon() {
  return {
    version_code: "3120",
    version_name: "3.1.2",
    device_name: SIGN_DEVICE_NAME,
    device_type: "phone",
    is_first_day: "false",
    is_first_24h: "false",
    app_launch_way: "icon",
    default_homepage: "recommend",
    device_owning_firm: "Xiaomi",
    font_scale: "default",
    os_type: "1",
    clientInfo: DEVICE_ID,
    channel: "xiaomi",
    screen_width: "1080",
    screen_height: "2400",
    density: "3.0",
    is_home: "false",
    s1: "unknow",
    av: "v1",
    is_personalized: "true",
    deviceId: DEVICE_ID
  };
}

async function createSession() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const pubDer = localBytes(await crypto.subtle.exportKey("spki", pair.publicKey));
  const pubB64 = bytesToBase64(pubDer);
  const encrypted = rsaEncrypt(pubB64);
  const nonce = bytesToHex(randomBytes(16));
  const timestamp = String(Date.now());
  const params = Object.assign(signedCommon(), {
    encryptedClientPublicKey: encrypted,
    nonce: nonce,
    timestamp: timestamp,
    deviceId: DEVICE_ID,
    deviceName: SIGN_DEVICE_NAME,
    osType: "1"
  });
  const url = API + "session/create?" + queryString(params);
  const res = await fetch(url, {
    method: "POST",
    headers: { "User-Agent": UA, "Accept": "application/json" },
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("围观 session 返回 HTTP " + res.status);
  const json = JSON.parse(await res.text());
  if (!json || json.code !== 200 || !json.data) {
    throw new Error(text(json && json.msg) || "围观 session 创建失败");
  }
  const data = json.data;
  if (!data.sessionId || !data.serverEphemeralPublicKey) {
    throw new Error("围观 session 缺少会话信息");
  }
  const serverDer = base64ToBytes(text(data.serverEphemeralPublicKey));
  const serverKey = await crypto.subtle.importKey(
    "spki",
    serverDer,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const secret = localBytes(await crypto.subtle.deriveBits(
    { name: "ECDH", public: serverKey },
    pair.privateKey,
    256,
  ));
  return {
    id: text(data.sessionId),
    key: utf8Bytes(bytesToBase64(secret))
  };
}

async function getSession(force) {
  if (!force && sessionInfo && Date.now() - sessionAt < SESSION_TTL) return sessionInfo;
  if (sessionTask) return sessionTask;
  sessionTask = createSession()
    .then((session) => {
      sessionInfo = session;
      sessionAt = Date.now();
      return session;
    })
    .finally(() => {
      sessionTask = null;
    });
  return sessionTask;
}

async function hmacHex(keyBytes, textValue) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = localBytes(await crypto.subtle.sign("HMAC", key, utf8Bytes(textValue)));
  return bytesToHex(sig);
}

// 带签名的 GET：rank/list 等受保护接口必须走这里。
async function signedGet(path, extra) {
  let session = await getSession(false);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const params = Object.assign(signedCommon(), extra || {});
      const keys = Object.keys(params).sort();
      let signText = "";
      for (const key of keys) signText += key + text(params[key]);
      const timestamp = String(Date.now());
      const nonce = bytesToHex(randomBytes(16));
      signText += timestamp + nonce;
      const sign = await hmacHex(session.key, signText);
      const url = API + path + "?" + queryString(params);
      const res = await fetch(url, {
        headers: {
          "User-Agent": UA,
          "Accept": "application/json",
          "X-Session-Id": session.id,
          "X-Sign": sign,
          "X-Timestamp": timestamp,
          "X-Nonce": nonce
        },
        timeoutMs: 20000,
        redirect: "follow"
      });
      if (!res.ok) throw new Error("围观返回 HTTP " + res.status);
      const json = JSON.parse(await res.text());
      if (json && json.code === 200) return json;
      if (attempt === 0) {
        session = await getSession(true);
        continue;
      }
      throw new Error(text(json && json.msg) || "围观签名接口失败 " + path);
    } catch (error) {
      if (attempt === 0) {
        session = await getSession(true);
        continue;
      }
      throw error;
    }
  }
  throw new Error("围观签名接口失败 " + path);
}

// 所有请求统一补齐 deviceId/os_type/clientInfo
function withCommon(qs) {
  const base = "deviceId=" + encodeURIComponent(DEVICE_ID) +
    "&os_type=2&clientInfo=" + encodeURIComponent(DEVICE_ID);
  return qs ? base + "&" + qs : base;
}

async function apiGet(path, qs) {
  const url = API + path + "?" + withCommon(qs);
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept": "application/json" },
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("围观返回 HTTP " + res.status);
  const json = JSON.parse(await res.text());
  if (json && json.code !== 200) throw new Error(text(json.msg) || "围观接口失败 " + path);
  return json;
}

async function apiPost(path, body) {
  const url = API + path + "?" + withCommon("");
  const res = await fetch(url, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify(body || {}),
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("围观返回 HTTP " + res.status);
  const json = JSON.parse(await res.text());
  if (json && json.code !== 200) throw new Error(text(json.msg) || "围观接口失败 " + path);
  return json;
}

// AES-CBC 解密 h5PlayUrl（iv=前16字节，key=base64(h5PlayKey)）
async function decryptPlay(h5PlayUrl, h5PlayKey) {
  const raw = base64ToBytes(h5PlayUrl);
  const iv = raw.subarray(0, 16);
  const ct = raw.subarray(16);
  const keyBytes = base64ToBytes(h5PlayKey);
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv }, key, ct);
  // 沙箱 TextDecoder 只认本地 realm 的 ArrayBuffer/View，subtle.decrypt 返回的是宿主 realm，
  // 统一重新包一层 Uint8Array 再解码。
  const bytes = new Uint8Array(plain.byteLength || plain.length);
  bytes.set(new Uint8Array(plain));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function remarksOf(row) {
  const parts = [];
  const tags = Array.isArray(row.shortPlayTag) ? row.shortPlayTag.filter(Boolean) : [];
  if (tags.length) parts.push(tags.slice(0, 3).join("·"));
  const cnt = number(row.episodeCount);
  if (cnt > 0) parts.push("全" + cnt + "集");
  const vc = number(row.viewCount);
  if (vc > 0) parts.push(vc >= 10000 ? Math.round(vc / 1000) / 10 + "万热度" : vc + "热度");
  return parts.join(" · ");
}

function toItem(row) {
  return {
    vod_id: text(row.oneId),
    vod_name: text(row.title) || ("围观 " + text(row.oneId)),
    vod_pic: text(row.vertPoster || row.horzPoster),
    vod_remarks: remarksOf(row)
  };
}

// 短剧库筛选维度（GET home/shortVideoTags 返回）：
//   tags(题材 30 项，实测唯一在纯浏览下生效的维度)、audiences(男频/女频)、orders(排序)。
// shortPlayTypes(真人/AI/漫剧)、episodeCounts 后端在纯浏览时忽略，故不列为维度。
const RANK_NAMES = { 1: "热播榜", 2: "飙升榜", 3: "新剧榜", 4: "好剧榜", 5: "好看榜" };

// 全局取一次筛选标签（题材/受众/排序），供 home() 构建筛选项
function tagsMeta() {
  return memo("tags", 30 * 60 * 1000, async () => {
    try {
      const json = await apiGet("home/shortVideoTags", "");
      return {
        tags: Array.isArray(json.tags) ? json.tags : [],
        audiences: Array.isArray(json.audiences) ? json.audiences : [],
        orders: Array.isArray(json.orders) ? json.orders : []
      };
    } catch (e) {
      return { tags: [], audiences: [], orders: [] };
    }
  });
}

async function home(filter) {
  const meta = await tagsMeta();
  // class：短剧库（浏览/筛选）为主入口，榜单也进 class 供前端 tab 切换
  const classes = [{ type_id: "browse", type_name: "短剧库/题材" }];
  const filters = [];
  if (meta.tags.length) {
    filters.push({ key: "subject", name: "题材", options: meta.tags.map((s) => ({ value: s, name: s })) });
  }
  if (meta.audiences.length) {
    filters.push({ key: "audience", name: "受众", options: meta.audiences.map((s) => ({ value: s, name: s })) });
  }
  if (meta.orders.length) {
    filters.push({ key: "order", name: "排序", options: meta.orders.map((s) => ({ value: s, name: s })) });
  }
  const rankings = [1, 2, 3, 4, 5].map((n) => ({ id: "rank:" + n, name: RANK_NAMES[n] }));
  return { class: classes, filters: filters, rankings: rankings };
}

async function rankPage(rankType, page) {
  const current = Math.max(1, number(page) || 1);
  const type = text(rankType);
  const data = await memo("rank:" + type + ":" + current, TTL, async () => {
    try {
      // rank/list 必须带会话签名；1~5 榜服务端固定返回前 30 条（page 无效），6 榜可按页翻。
      const json = await signedGet("rank/list", {
        rankType: type,
        page: String(current),
        pageSize: String(RANK_PAGE_SIZE)
      });
      return Array.isArray(json.data) ? json.data : [];
    } catch (e) {
      return [];
    }
  });
  const more = type === "6" && data.length >= RANK_PAGE_SIZE;
  return {
    page: current,
    pagecount: more ? current + 1 : current,
    hasMore: more,
    list: data.map(toItem)
  };
}

// 短剧库浏览/筛选：POST home/searchV2，subject/audience/order 真实生效（searchWord 空表示浏览）。
async function browsePage(filter, page) {
  const extra = filter || {};
  const current = Math.max(1, number(page) || 1);
  const subject = text(extra.subject).trim();
  const audience = text(extra.audience).trim();
  const order = text(extra.order).trim() || "最热";
  const key = "browse:" + subject + "|" + audience + "|" + order + ":" + current;
  const data = await memo(key, TTL, async () => {
    try {
      const json = await apiPost("home/searchV2", {
        userId: "", uid: "", searchWord: "", sugWord: "", sugWordType: "",
        subject: subject, audience: audience, order: order,
        shortPlayType: "", episodeCount: "",
        page: current, pageSize: PAGE_SIZE, sessionHistory: []
      });
      return Array.isArray(json.data) ? json.data : [];
    } catch (e) {
      return [];
    }
  });
  return {
    page: current,
    pagecount: data.length >= PAGE_SIZE ? current + 1 : current,
    hasMore: data.length >= PAGE_SIZE,
    list: data.map(toItem)
  };
}

async function category(tid, page, filter, extend) {
  const key = text(tid).trim();
  const extra = filter || {};
  // 榜单：rank:1..5
  if (key.indexOf("rank:") === 0) return await rankPage(key.slice(5), page);
  // 其余（browse / 空 / 任意 class）都走短剧库题材筛选
  return await browsePage(extra, page);
}

async function detail(id) {
  const oneId = text(id).replace(/^weiguan:/i, "").trim();
  if (!/^\d+$/.test(oneId)) return { list: [] };
  const data = await memo("detail:" + oneId, TTL, async () => {
    const json = await apiGet("play/h5/detail", "oneId=" + oneId + "&playOrder=1&os_type=2");
    return json.data || {};
  });
  const count = number(data.episodeCount);
  if (!count) return { list: [] };
  const episodes = [];
  for (let i = 1; i <= count; i++) episodes.push("第" + i + "集$" + oneId + ":" + i);
  const desc = text(data.description).replace(/\s+/g, " ").trim();
  const tags = Array.isArray(data.contentTags) ? data.contentTags.filter(Boolean) : [];
  const remarks = [tags[0], "全" + count + "集", text(data.cpName)].filter(Boolean).join(" · ");
  return {
    list: [{
      vod_id: oneId,
      vod_name: text(data.title) || ("围观 " + oneId),
      vod_pic: text(data.vertPoster),
      vod_content: desc,
      vod_remarks: remarks,
      vod_play_from: "围观H5",
      vod_play_url: episodes.join("#")
    }]
  };
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 30);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  const current = Math.max(1, number(page) || 1);
  const data = await memo("search:" + word + ":" + current, TTL, async () => {
    try {
      // searchV2 的搜索字段是 searchWord（keyword 会被忽略、退化为固定浏览列表），分页用 page。
      const json = await apiPost("home/searchV2", {
        userId: "", uid: "", searchWord: word, sugWord: "", sugWordType: "",
        subject: "", audience: "", order: "最热",
        shortPlayType: "", episodeCount: "",
        page: current, pageSize: PAGE_SIZE, sessionHistory: []
      });
      return Array.isArray(json.data) ? json.data : [];
    } catch (e) {
      return [];
    }
  });
  return {
    page: current,
    pagecount: data.length >= PAGE_SIZE ? current + 1 : current,
    hasMore: data.length >= PAGE_SIZE,
    list: data.map(toItem)
  };
}

// 播放：play/h5/detail 取加密地址 → AES 解密 → 三档直链，优先 high，其次 normal，super 兜底
async function play(flag, id, flags) {
  const header = { "User-Agent": UA };
  const parts = text(id).replace(/^weiguan:/i, "").trim().split(":");
  const oneId = parts[0];
  const order = number(parts[1]) || 1;
  if (!/^\d+$/.test(oneId)) return { parse: 0, url: "", header: header };
  const json = await apiGet("play/h5/detail", "oneId=" + oneId + "&playOrder=" + order + "&os_type=2");
  const data = json.data || {};
  if (!data.h5PlayUrl || !data.h5PlayKey) return { parse: 0, url: "", header: header };
  const urls = await decryptPlay(data.h5PlayUrl, data.h5PlayKey);
  const url = text(urls.high) || text(urls.normal) || text(urls.super);
  return { parse: 0, url: url, header: header };
}

function init(extend) {
  cache.clear();
  sessionInfo = null;
  sessionAt = 0;
  sessionTask = null;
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

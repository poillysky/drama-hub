/**
 * 黄豆短剧（huangdou）Spider
 *
 * 协议（Forward Widget v3 加密请求）：
 *   POST {host}/api{path}
 *   body = IV(16) + AES-256-CBC(gzip(JSON{token, deviceId, data}), key, iv)
 *   key  = HMAC-SHA256(platform_key, hex(requestId))
 *   sign = MD5("Dart|{sessionId}|{rid}|{ts}|{host}/api{path}") + "-" + ts
 *   响应同样按 requestId 派生的 key 解密，gzip 解压后取 data。
 *
 * 接口：
 *   登录   /login/device  {line_code:"china_1", device_info} → data.token / data.user_id
 *   频道   /drama/navList → data.list [{code, name}]
 *   列表   /drama/list    {page, page_size, order:"hot"|"new", keywords?}
 *   分类   /drama/navFilter {code} + /drama/navBlock {code, tab, page} 或 /drama/list {cat_id}
 *   详情   /drama/detail  {id} → data.episodes [{seq, name, type}]
 *   播放   /drama/play    {id, seq} → data.lines [{name, url}]（m3u8）
 *
 * 多线路按 HOSTS 顺序尝试并记住可用线路；会话过期（errorCode 2002）自动重登。
 */
const meta = {
  id: "huangdou",
  name: "黄豆",
  version: "1.1.0",
  tier: "private",
  content: "成人短剧",
  noDirect: false,
  proxy: "",
  description: "App 接口 · 成人短剧 · 频道分类/细分筛选/搜索",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/huangdou.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/huangdou.js"
};

const HOSTS = [
  "https://lzlukvca.cc",
  "https://psfxhhox.top",
  "https://sxqirtho.top",
  "https://qicuknlj.top",
  "https://hddj05.com",
  "https://hddj06.com",
  "https://hddj07.com",
  "https://hvthtcpa.top"
];
const PLATFORM_KEY = "7961beb44246e3012ce228d6b5ced05a";
const API_VERSION = "1.0.0";
const DEVICE_TYPE = "web";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";
const PAGE_SIZE = 18;
const FALLBACK_CATEGORIES = [
  { code: "yuandou", name: "黄豆原创" },
  { code: "mod", name: "魔改短剧" },
  { code: "caibian", name: "擦边短剧" },
  { code: "zhenren", name: "真人短剧" },
  { code: "erciyuan", name: "动漫" },
  { code: "aiman", name: "影院" },
  { code: "zongyi", name: "贤者" },
  { code: "heiliao", name: "黑料" }
];

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const state = {
  host: HOSTS[0],
  sessionId: "",
  deviceId: "",
  token: "",
  userId: "",
  nav: null,
  navFilters: {},
  loginPending: null
};

function randomBytes(size) {
  const out = new Uint8Array(size);
  crypto.getRandomValues(out);
  return out;
}

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function uuid() {
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(bytes);
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

function hexToBytes(hex) {
  const raw = text(hex).replace(/[^0-9a-f]/gi, "");
  const out = new Uint8Array(Math.floor(raw.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/* ---------------- MD5（登录签名用，沙箱没有 Node crypto） ---------------- */

function md5Hex(input) {
  const bytes = encoder.encode(String(input));
  const len = bytes.length;
  const total = (((len + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const bits = len * 8;
  buf[total - 8] = bits & 0xff;
  buf[total - 7] = (bits >>> 8) & 0xff;
  buf[total - 6] = (bits >>> 16) & 0xff;
  buf[total - 5] = (bits >>> 24) & 0xff;

  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  const table = [];
  for (let i = 0; i < 64; i++) table[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const words = new Uint32Array(16);
  for (let offset = 0; offset < total; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      words[i] = (buf[j] | (buf[j + 1] << 8) | (buf[j + 2] << 16) | (buf[j + 3] << 24)) >>> 0;
    }
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + table[i] + words[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + ((f << shifts[i]) | (f >>> (32 - shifts[i])))) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const finals = [a0, b0, c0, d0];
  for (let i = 0; i < 4; i++) {
    out[i * 4] = finals[i] & 0xff;
    out[i * 4 + 1] = (finals[i] >>> 8) & 0xff;
    out[i * 4 + 2] = (finals[i] >>> 16) & 0xff;
    out[i * 4 + 3] = (finals[i] >>> 24) & 0xff;
  }
  return bytesToHex(out);
}

/* ---------------- WebCrypto：HMAC-SHA256 / AES-256-CBC / gzip ---------------- */

async function requestKey(rid) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(PLATFORM_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, hexToBytes(rid.replace(/-/g, "")));
  return new Uint8Array(signature);
}

async function aesEncrypt(keyBytes, iv, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["encrypt"]);
  const out = await crypto.subtle.encrypt({ name: "AES-CBC", iv: iv }, key, data);
  return new Uint8Array(out);
}

async function aesDecrypt(keyBytes, iv, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, ["decrypt"]);
  const out = await crypto.subtle.decrypt({ name: "AES-CBC", iv: iv }, key, data);
  return new Uint8Array(out);
}

async function readStreamBytes(stream) {
  const reader = stream.readable.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    if (step.value && step.value.length) {
      parts.push(step.value);
      total += step.value.length;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], offset);
    offset += parts[i].length;
  }
  return out;
}

async function gzipBytes(bytes) {
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  return readStreamBytes(stream);
}

async function gunzipBytes(bytes) {
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  return readStreamBytes(stream);
}

/* ---------------- 请求与解密 ---------------- */

async function encodeRequest(host, path, data) {
  const rid = uuid();
  const keyBytes = await requestKey(rid);
  const iv = randomBytes(16);
  const tokenValue = state.token && state.userId ? state.token + "_" + state.userId : state.token;
  const payload = encoder.encode(JSON.stringify({ token: tokenValue, deviceId: state.deviceId, data: data || {} }));
  const zipped = await gzipBytes(payload);
  const cipher = await aesEncrypt(keyBytes, iv, zipped);
  const body = concatBytes(iv, cipher);
  const ts = Math.floor(Date.now() / 1000);
  const urlClean = host.replace(/^https?:\/\//, "").replace(/\/+$/, "") + "/api" + path;
  const sign = md5Hex("Dart|" + state.sessionId + "|" + rid + "|" + ts + "|" + urlClean) + "-" + ts;
  return {
    rid: rid,
    keyBytes: keyBytes,
    body: body,
    headers: {
      "User-Agent": UA,
      Accept: "*/*",
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept-Language": "zh-CN,zh;q=0.9",
      Origin: host,
      Referer: host + "/home",
      version: API_VERSION,
      deviceType: DEVICE_TYPE,
      time: String(ts),
      sign: sign,
      requestId: rid,
      sessionId: state.sessionId,
      deviceBrand: "",
      deviceModel: "",
      systemName: "",
      systemVersion: ""
    }
  };
}

async function decodeResponse(bytes, rid) {
  if (!bytes || bytes.length < 32) return null;
  try {
    const iv = bytes.subarray(0, 16);
    const cipher = bytes.subarray(16);
    const keyBytes = await requestKey(rid);
    let plain = await aesDecrypt(keyBytes, iv, cipher);
    if (plain.length > 2 && plain[0] === 0x1f && plain[1] === 0x8b) plain = await gunzipBytes(plain);
    return JSON.parse(decoder.decode(plain));
  } catch (error) {
    return null;
  }
}

async function requestOnce(host, path, data) {
  const encoded = await encodeRequest(host, path, data);
  const res = await fetch(host + "/api" + path, {
    method: "POST",
    headers: encoded.headers,
    body: encoded.body,
    timeoutMs: 20000
  });
  if (!res.ok) return null;
  const raw = new Uint8Array(await res.arrayBuffer());
  return decodeResponse(raw, encoded.rid);
}

async function callApi(path, data, silent) {
  const hosts = [state.host].concat(HOSTS.filter((item) => item !== state.host));
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < hosts.length; i++) {
      const host = hosts[i];
      try {
        const out = await requestOnce(host, path, data);
        if (!out) continue;
        if (out.status === "n" && String(out.errorCode || out.error || "") === "2002") {
          state.token = "";
          state.userId = "";
          // 会话过期：交给 api() 重新登录后重试，避免本次请求直接失败
          return null;
        }
        state.host = host;
        return out;
      } catch (error) {
        // 当前线路失败，换下一条
      }
    }
  }
  if (silent) return {};
  throw new Error("黄豆请求失败: " + path);
}

function ensureLogin() {
  if (state.token && state.userId) return Promise.resolve();
  if (state.loginPending) return state.loginPending;
  state.loginPending = callApi(
    "/login/device",
    {
      line_code: "china_1",
      channel_code: "",
      share_code: "",
      clipboard_text: "",
      device_info: {
        browserName: "BrowserName.safari",
        language: "zh-CN",
        userAgent: UA,
        platform: "iPhone"
      }
    },
    true
  )
    .then((out) => {
      const info = out && out.data ? out.data : {};
      if (info.token) {
        state.token = text(info.token);
        state.userId = text(info.user_id);
      }
    })
    .finally(() => {
      state.loginPending = null;
    });
  return state.loginPending;
}

async function api(path, data, silent) {
  await ensureLogin();
  const hadSession = Boolean(state.token && state.userId);
  const out = await callApi(path, data, silent);
  if (out === null) {
    if (hadSession) {
      // 上游判定会话过期：重新登录后再试一次
      await ensureLogin();
      if (state.token && state.userId) return callApi(path, data, silent);
    }
    if (!silent) throw new Error("黄豆请求失败: " + path);
    return {};
  }
  return out;
}

/* ---------------- 数据映射 ---------------- */

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  const keys = ["list", "items", "records"];
  for (let i = 0; i < keys.length; i++) {
    const value = data[keys[i]];
    if (Array.isArray(value)) return value.filter((row) => row && typeof row === "object");
  }
  if (data.data && typeof data.data === "object") return rowsOf(data.data);
  return [];
}

function stripId(value) {
  return text(value).trim().replace(/^rp_/, "");
}

function toItem(row) {
  const raw = row || {};
  const rid = stripId(raw.id || raw.drama_id);
  if (!rid) return null;
  const cover = text(raw.img_y || raw.img_x || raw.img || raw.cover || raw.pic).trim();
  const parts = [];
  const category = text(raw.category || raw.type).trim();
  if (category) parts.push(category);
  const label = text(raw.update_label).trim();
  if (label) parts.push(label);
  else {
    const total = number(raw.episode_count);
    if (total > 0) parts.push("共 " + total + " 集");
  }
  const corner = text(raw.corner).trim();
  if (corner && corner !== "免费") parts.push(corner);
  return {
    vod_id: rid,
    vod_name: text(raw.name || raw.title || raw.t).trim() || ("黄豆 " + rid),
    vod_pic: cover,
    vod_remarks: parts.join(" · ")
  };
}

function listFromResponse(out, page, pageSize) {
  const data = out && out.data ? out.data : out;
  const rows = rowsOf(data);
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    const item = toItem(rows[i]);
    if (item) list.push(item);
  }
  return {
    page: page,
    pagecount: list.length >= pageSize ? page + 1 : page,
    hasMore: list.length >= pageSize,
    list: list
  };
}

async function navList() {
  if (state.nav) return state.nav;
  // with_filters=1 一次带回每个频道下的子分类/筛选，省掉逐频道再请求 navFilter。
  const out = await api("/drama/navList", { with_filters: "1" }, true);
  const data = out && out.data ? out.data : out;
  const rows = rowsOf(data);
  const nav = [];
  const seen = {};
  for (let i = 0; i < rows.length; i++) {
    const code = text(rows[i].code).trim();
    const name = text(rows[i].name).trim();
    if (!code || !name || seen[code] || code === "hot" || code === "new") continue;
    seen[code] = true;
    const filters = Array.isArray(rows[i].filters) ? rows[i].filters : [];
    if (filters.length) state.navFilters[code] = filters;
    nav.push({ code: code, name: name });
  }
  state.nav = nav.length ? nav : FALLBACK_CATEGORIES.slice();
  return state.nav;
}

async function navFilter(code) {
  const cached = state.navFilters[code];
  if (cached && cached.length) return cached;
  const out = await api("/drama/navFilter", { code: code }, true);
  const data = out && out.data ? out.data : out;
  const rows = rowsOf(data);
  // 失败/空包不写缓存：下次请求重试，避免一次瞬时失败让该频道永久没有子 Tab。
  if (rows.length) state.navFilters[code] = rows;
  return rows;
}

function subOptions(tabs) {
  const options = [];
  const seen = {};
  for (let i = 0; i < tabs.length; i++) {
    const row = tabs[i] || {};
    const name = text(row.name || row.title).trim();
    if (!name || seen[name]) continue;
    seen[name] = true;
    // value 用 navFilter 原始下标，category() 按同一份 tabs 直接取对应项。
    options.push({ value: String(i), name: name });
  }
  return options;
}

async function home(filter) {
  const nav = await navList();
  const groups = [];
  const rows = await Promise.all(
    nav.map(async (row) => {
      try {
        const tabs = await navFilter(row.code);
        return { row: row, options: subOptions(tabs) };
      } catch (error) {
        return { row: row, options: [] };
      }
    })
  );
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].options.length > 1) {
      groups.push({
        key: "sub_" + rows[i].row.code,
        name: rows[i].row.name + "分类",
        types: [rows[i].row.code],
        options: rows[i].options
      });
    }
  }
  return {
    class: nav.map((row) => ({ type_id: row.code, type_name: row.name })),
    filters: groups,
    // 无独立榜单接口：/drama/list 的 order=hot/new 做真实排序映射。
    rankings: [
      { id: "hot", name: "热播榜" },
      { id: "new", name: "最新榜" }
    ]
  };
}

async function category(tid, page, filter, extend) {
  const current = Math.max(1, number(page) || 1);
  const key = text(tid).trim() || "hot";
  if (key === "hot" || key === "new") {
    const out = await api("/drama/list", {
      page: String(current),
      page_size: String(PAGE_SIZE),
      order: key
    });
    return listFromResponse(out, current, PAGE_SIZE);
  }

  const code = key;
  const tabs = await navFilter(code);
  const subIndex = filter && filter["sub_" + code] != null ? number(filter["sub_" + code]) : 0;
  const picked = tabs.length ? tabs[subIndex] || tabs[0] : null;
  const tabId = picked ? text(picked.tab).trim() : "";
  const filterSpec = picked && picked.filter && typeof picked.filter === "object" ? picked.filter : null;

  if (picked && tabId) {
    const out = await api("/drama/navBlock", { code: code, tab: tabId, page: String(current) }, true);
    const data = out && out.data ? out.data : out;
    const blocks = rowsOf(data);
    const items = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const nested = Array.isArray(block.items) ? block.items : Array.isArray(block.dramas) ? block.dramas : null;
      if (nested) {
        for (let j = 0; j < nested.length; j++) items.push(nested[j]);
      } else if (block.id || block.drama_id) {
        items.push(block);
      }
    }
    const list = [];
    for (let i = 0; i < items.length; i++) {
      const item = toItem(items[i]);
      if (item) list.push(item);
    }
    // navBlock 单页返回该频道全部内容（page=2 为空），不再翻页。
    return { page: current, pagecount: current, hasMore: false, list: current === 1 ? list : [] };
  }

  if (filterSpec) {
    const params = { page: String(current), page_size: String(PAGE_SIZE) };
    if (filterSpec.cat_id) params.cat_id = String(filterSpec.cat_id);
    if (filterSpec.tag_id) params.tag_id = String(filterSpec.tag_id);
    if (filterSpec.source) params.source = String(filterSpec.source);
    if (filterSpec.pay_type) params.pay_type = String(filterSpec.pay_type);
    if (filterSpec.canvas) params.canvas = String(filterSpec.canvas);
    params.order = text(filterSpec.order).trim() || "new:top";
    // 旧 /drama/list 对 cat_id 无效，当前 App 已统一走 /v2/drama/list。
    const out = await api("/v2/drama/list", params, true);
    return listFromResponse(out, current, PAGE_SIZE);
  }

  const nav = await navList();
  let label = code;
  for (let i = 0; i < nav.length; i++) {
    if (nav[i].code === code) {
      label = nav[i].name;
      break;
    }
  }
  const out = await api(
    "/drama/list",
    { page: String(current), page_size: String(PAGE_SIZE), keywords: label },
    true
  );
  return listFromResponse(out, current, PAGE_SIZE);
}

async function search(keyword, quick, page) {
  const word = text(keyword).trim();
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 0, hasMore: false, list: [] };
  const out = await api("/drama/list", {
    page: String(current),
    page_size: "30",
    keywords: word
  });
  return listFromResponse(out, current, 30);
}

async function detail(id) {
  const rid = stripId(id);
  if (!rid) throw new Error("缺少黄豆剧集 ID");
  const out = await api("/drama/detail", { id: rid });
  const data = out && out.data ? out.data : out;
  if (!data || typeof data !== "object") throw new Error("黄豆没有返回详情");

  const rows = Array.isArray(data.episodes) ? data.episodes : [];
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    const seq = number(row.seq || row.episode || row.ep || (i + 1)) || (i + 1);
    const name = text(row.name || row.title).trim() || ("第" + seq + "集");
    episodes.push({ seq: seq, title: name.replace(/[#$]/g, "") });
  }
  episodes.sort((a, b) => a.seq - b.seq);
  if (!episodes.length) {
    const total = number(data.episode_count || data.free_episodes);
    for (let n = 1; n <= total; n++) episodes.push({ seq: n, title: "第" + n + "集" });
  }
  if (!episodes.length) throw new Error("黄豆没有返回可播放剧集");

  const base = toItem({
    id: rid,
    name: data.name || data.title,
    img_y: data.img_y,
    img_x: data.img_x,
    img: data.img,
    category: data.category,
    update_label: data.update_label,
    episode_count: data.episode_count || episodes.length,
    corner: data.corner
  }) || { vod_name: "黄豆 " + rid, vod_pic: "", vod_remarks: "" };
  const playUrls = [];
  for (let i = 0; i < episodes.length; i++) {
    playUrls.push(episodes[i].title + "$" + rid + ":" + episodes[i].seq);
  }
  return {
    list: [{
      vod_id: rid,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(data.description).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      vod_remarks: base.vod_remarks || ("共 " + episodes.length + " 集"),
      vod_play_from: "黄豆",
      vod_play_url: playUrls.join("#")
    }]
  };
}

async function play(flag, id, flags) {
  const raw = stripId(text(id).replace(/^huangdou:/, "").trim());
  const cut = raw.indexOf(":");
  const rid = cut >= 0 ? raw.slice(0, cut) : raw;
  const seq = cut >= 0 ? number(raw.slice(cut + 1)) || 1 : 1;
  if (!rid) throw new Error("黄豆缺少剧集 ID");

  let url = "";
  try {
    const out = await api("/drama/play", { id: rid, seq: String(seq) }, true);
    const data = out && out.data ? out.data : out;
    const lines = data && Array.isArray(data.lines) ? data.lines : [];
    let picked = null;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] && text(lines[i].name) === "free" && /^https?:\/\//i.test(text(lines[i].url))) {
        picked = lines[i];
        break;
      }
    }
    if (!picked) {
      for (let i = 0; i < lines.length; i++) {
        if (lines[i] && /^https?:\/\//i.test(text(lines[i].url))) {
          picked = lines[i];
          break;
        }
      }
    }
    if (picked) url = text(picked.url).trim();
  } catch (error) {
    url = "";
  }
  if (!url) {
    // Forward 免费线不校验登录：签名接口失败时退回固定地址
    url = state.host + "/api/drama/hls/" + encodeURIComponent(rid) + "/" + seq + "/play.m3u8?line=free";
  }
  return {
    parse: 0,
    url: url,
    header: { "User-Agent": UA, Referer: state.host + "/" }
  };
}

function init(extend) {
  if (!state.sessionId) state.sessionId = uuid().replace(/-/g, "");
  if (!state.deviceId) state.deviceId = uuid().toLowerCase();
  state.nav = null;
  state.navFilters = {};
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

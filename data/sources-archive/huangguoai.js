/**
 * 黄果 AI CatPawOpen Spider (huangguoai.js)
 * 站点把接口收敛到一个边缘入口：POST /api/edge/request，body 里写要代理的 method/path，
 * 真正的请求由它自己发出，所以这里只要拼 path，不用处理各种签名。
 * 主域名常年被墙，按镜像列表并行探活，成功的记住。
 * 播放地址带短时签名且校验 Referer，meta.noDirect = true，统一走后端 /api/stream 代取。
 */
const meta = {
  id: "huangguoai",
  name: "黄果 AI",
  version: "1.0.0",
  tier: "private",
  content: "AI 短剧",
  noDirect: true,
  description: "黄果 AI 短剧 / 漫剧 / 换脸 / 魔改，镜像并行探活，播放走签名代取",
  author: "THL adapter",
  type: "video",
  icon: "",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-aggregator/main/sources/builtin/huangguoai.js"
};

const MIRRORS = [
  "https://huangguoai.io",
  "https://0624.gitiecgad.cc"
];

const AI_CATEGORIES = [
  { id: "ai-duanju", name: "AI 短剧" },
  { id: "ai-manju", name: "AI 漫剧" },
  { id: "ai-huanlian", name: "AI 换脸" },
  { id: "ai-mogai", name: "AI 魔改" }
];

// 站点把分类接口从 /api/videos/category/{route} 换成了 /api/videos?cate_id={id}
const CATEGORY_IDS = {
  "ai-duanju": 24,
  "ai-manju": 25,
  "ai-huanlian": 26,
  "ai-mogai": 27
};

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const PAGE_SIZE = 24;
const DETAIL_TTL = 5 * 60 * 1000;

const state = { base: "", probing: null, session: null, sessionPending: null };
const detailCache = new Map();

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const failure = (message, code) => Object.assign(new Error(message), { code: code });

async function edgeAt(base, path, timeoutMs, tolerant) {
  const res = await fetch(base + "/api/edge/request", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": UA,
      Origin: base,
      Referer: base + "/"
    },
    body: JSON.stringify({ method: "GET", path: path, body: "", content_type: "" }),
    timeoutMs: timeoutMs || 20000
  });
  if (res.status < 200 || res.status >= 300) throw failure("镜像返回 HTTP " + res.status, "HTTP_" + res.status);
  const body = await res.text();
  let envelope;
  try {
    envelope = JSON.parse(body);
  } catch (e) {
    throw failure("镜像返回格式异常", "INVALID_RESPONSE");
  }
  if (String(envelope.status) !== "1") {
    // 已下线的分类（AI 换脸 / 魔改）会返回 status 0，这是内容层面的空结果，不是线路故障，
    // 不能抛错——否则会被健康度记账误判成源挂了。
    if (tolerant) return { items: [], pagination: { page: 1, pages: 0, total: 0 } };
    throw failure(text(envelope.msg || "接口没有返回数据").slice(0, 120), "REJECTED");
  }
  return envelope.data;
}

// 镜像探活：并行发一轮，取最快回话的那条钉住。串行试会把首屏拖到十几秒。
function ensureBase() {
  if (state.base) return Promise.resolve(state.base);
  if (state.probing) return state.probing;
  state.probing = Promise.any(
    MIRRORS.map((base) => edgeAt(base, "/api/videos?page=1&size=1", 8000).then(() => base))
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

// 请求一次；镜像中途挂掉就重新探活再来一遍。
async function edge(path, tolerant) {
  let lastError = null;
  for (let round = 0; round < 2; round++) {
    const base = await ensureBase();
    try {
      return await edgeAt(base, path, 20000, tolerant);
    } catch (err) {
      lastError = err;
      state.base = "";
    }
  }
  throw failure("黄果 AI 线路暂不可用（" + (lastError ? lastError.message : "镜像无响应") + "）", "LINES_DOWN");
}

function bytesToBase64(bytes, urlSafe) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  let out = btoa(binary);
  if (urlSafe) out = out.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return out;
}

function base64ToBytes(value, urlSafe) {
  let raw = text(value);
  if (urlSafe) {
    raw = raw.replace(/-/g, "+").replace(/_/g, "/");
    while (raw.length % 4) raw += "=";
  }
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// 官网自 2026-11 起不再从 /play 直接放地址，而是 ECDH 握手后用 AES-GCM
// 包一层内部 HTTP 请求。密钥仅存活 180 秒，所以会话按 expires 现取现换。
async function openPlaybackSession(base) {
  const subtle = crypto.subtle;
  const encoder = new TextEncoder();
  const ecdh = { name: "ECDH", namedCurve: "P-256" };
  const pair = await subtle.generateKey(ecdh, false, ["deriveBits"]);
  const clientPub = await subtle.exportKey("raw", pair.publicKey);
  const res = await fetch(base + "/api/playback/request", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": UA, Origin: base, Referer: base + "/" },
    body: JSON.stringify({ v: 1, type: "hello", client_pub: bytesToBase64(new Uint8Array(clientPub), true) }),
    timeoutMs: 15000
  });
  if (res.status < 200 || res.status >= 300) throw failure("播放握手返回 HTTP " + res.status, "HANDSHAKE_FAILED");
  const hello = JSON.parse(await res.text());
  if (!hello || hello.v !== 1 || !hello.server_pub) throw failure("播放握手格式异常", "HANDSHAKE_FAILED");

  const serverPub = await subtle.importKey("raw", base64ToBytes(hello.server_pub, true), ecdh, false, []);
  const shared = await subtle.deriveBits({ name: "ECDH", public: serverPub }, pair.privateKey, 256);
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const salt = base64ToBytes(hello.salt, true);
  const info = ["dx150-edge-v1", "playback", hello.site, hello.kid, hello.sid].join("\n");
  async function derive(direction, usage) {
    return subtle.deriveKey({
      name: "HKDF", hash: "SHA-256", salt: salt,
      info: encoder.encode(info + "\n" + direction)
    }, hkdf, { name: "AES-GCM", length: 256 }, false, [usage]);
  }
  return {
    base: base, kid: hello.kid, sid: hello.sid, info: info,
    requestKey: await derive("req", "encrypt"),
    responseKey: await derive("res", "decrypt"),
    sequence: 0, serverTime: number(hello.server_time), issuedAt: Date.now(),
    expiresAt: number(hello.expires) * 1000
  };
}

function playbackSession(base) {
  if (state.session && state.session.base === base && Date.now() < state.session.expiresAt - 15000) {
    return Promise.resolve(state.session);
  }
  if (state.sessionPending) return state.sessionPending;
  state.sessionPending = openPlaybackSession(base)
    .then((session) => { state.session = session; return session; })
    .finally(() => { state.sessionPending = null; });
  return state.sessionPending;
}

async function playbackAt(base, path) {
  const session = await playbackSession(base);
  const subtle = crypto.subtle;
  const encoder = new TextEncoder();
  const sequence = ++session.sequence;
  const timestamp = session.serverTime + Math.floor((Date.now() - session.issuedAt) / 1000);
  const iv = new Uint8Array(12);
  new DataView(iv.buffer).setUint32(8, sequence, false);
  function params(direction) {
    return {
      name: "AES-GCM", iv: iv,
      additionalData: encoder.encode([session.info, direction, sequence, timestamp].join("\n"))
    };
  }

  const packet = { request: { method: "POST", path: path, body: bytesToBase64(encoder.encode("{}"), false), content_type: "application/json" } };
  const encrypted = await subtle.encrypt(params("req"), session.requestKey, encoder.encode(JSON.stringify(packet)));
  const res = await fetch(base + "/api/playback/request", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": UA, Origin: base, Referer: base + "/" },
    body: JSON.stringify({
      v: 1, type: "call", kid: session.kid, sid: session.sid, seq: sequence, ts: timestamp,
      ciphertext: bytesToBase64(new Uint8Array(encrypted), true)
    }),
    timeoutMs: 15000
  });
  if (res.status < 200 || res.status >= 300) throw failure("加密播放请求返回 HTTP " + res.status, "PLAYBACK_FAILED");
  const result = JSON.parse(await res.text());
  if (!result.ciphertext) throw failure(text(result.error && result.error.message || "播放会话已失效"), "PLAYBACK_FAILED");
  const plaintext = await subtle.decrypt(params("res"), session.responseKey, base64ToBytes(result.ciphertext, true));
  const inner = JSON.parse(new TextDecoder().decode(new Uint8Array(plaintext)));
  const payload = JSON.parse(new TextDecoder().decode(base64ToBytes(inner.body, false)));
  if (inner.status < 200 || inner.status >= 300 || Number(payload.status) !== 1 || !payload.data) {
    throw failure(text(payload.msg || "播放接口没有返回数据"), "NO_URL");
  }
  return payload.data;
}

function absolute(value) {
  const raw = text(value).trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return state.base ? state.base + (raw.charAt(0) === "/" ? "" : "/") + raw : raw;
}

function rowsOf(data) {
  if (Array.isArray(data)) return data;
  return Array.isArray(data && data.items) ? data.items : Array.isArray(data && data.list) ? data.list : [];
}

function toItem(row) {
  const total = number(row.total_episodes || row.episode_count);
  const finished = row.is_finished === true || String(row.is_finished) === "true" || String(row.is_finished) === "1";
  const remarks = [];
  if (finished) remarks.push(total ? "全 " + total + " 集" : "已完结");
  else if (total > 0) remarks.push("更新至 " + total + " 集");
  const score = Number(row.score);
  if (score > 0 && score <= 10) remarks.push("评分 " + score.toFixed(1));
  const hot = number(row.hot || row.metric_value);
  if (hot >= 10000) remarks.push((hot / 10000).toFixed(1) + "万热度");
  return {
    // 榜单接口用 video_id，列表接口用 id
    vod_id: text(row.id || row.video_id),
    vod_name: text(row.title).slice(0, 200) || ("黄果 AI " + text(row.id || row.video_id)),
    vod_pic: absolute(row.cover),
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

async function listAt(path, page, size, tolerant) {
  const data = await edge(path, tolerant);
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
  const options = [];
  for (let i = 0; i < AI_CATEGORIES.length; i++) {
    options.push({ value: AI_CATEGORIES[i].id, name: AI_CATEGORIES[i].name });
  }
  return {
    // 顶层只留「最新」导航入口，分类全部下沉到筛选面板，避免与筛选重复。
    class: [{ type_id: "new", type_name: "最新" }],
    filters: options.length ? [{ key: "cate_id", name: "分类", options: options }] : [],
    // /api/ranks/hot 是真实独立热门榜（单屏），与分类列表互不相同。
    rankings: [{ id: "hot", name: "热门榜" }]
  };
}

async function category(tid, page, filter, extend) {
  const extra = filter || {};
  const key = text(extra.cate_id) || text(tid) || "new";
  const current = Math.max(1, number(page) || 1);
  if (key === "hot") {
    const data = await edge("/api/ranks/hot");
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
    return listAt("/api/videos?page=" + current + "&size=" + PAGE_SIZE, current, PAGE_SIZE);
  }
  const cateId = CATEGORY_IDS[key];
  if (!cateId) return { page: current, pagecount: 0, hasMore: false, list: [] };
  return listAt(
    "/api/videos?cate_id=" + cateId + "&page=" + current + "&size=" + PAGE_SIZE,
    current,
    PAGE_SIZE,
    true
  );
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  const current = Math.max(1, number(page) || 1);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  return listAt("/api/search?q=" + encodeURIComponent(word) + "&page=" + current + "&size=20", current, 20);
}

async function getDetail(key) {
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < DETAIL_TTL) return hit.data;
  const data = await edge("/api/videos/" + encodeURIComponent(key));
  detailCache.set(key, { at: Date.now(), data: data });
  if (detailCache.size > 64) detailCache.delete(detailCache.keys().next().value);
  return data;
}

async function detail(id) {
  const raw = text(id).replace(/^huangguoai:/, "").replace(/^\/+|\/+$/g, "").replace(/^detail\//, "").trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(raw)) throw failure("无效的剧集 ID", "INVALID_ID");
  const data = await getDetail(raw);
  if (!data || !data.id) throw failure("黄果 AI 没有返回这部剧", "NOT_FOUND");

  const breadcrumb = Array.isArray(data.breadcrumb) && data.breadcrumb[0] ? text(data.breadcrumb[0].name) : "";
  const base = toItem(data);
  const episodes = [];
  const rows = Array.isArray(data.episodes) ? data.episodes : [];
  for (let i = 0; i < rows.length; i++) {
    const no = number(rows[i] && rows[i].ep_num) || i + 1;
    episodes.push({ no: no, title: text(rows[i] && rows[i].title) || ("第 " + no + " 集") });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) episodes.push({ no: 1, title: base.vod_name });

  const playUrls = [];
  for (let i = 0; i < episodes.length; i++) {
    playUrls.push("第" + episodes[i].no + "集$" + raw + ":" + episodes[i].no);
  }

  return {
    list: [{
      vod_id: raw,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(data.description).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      vod_remarks: (breadcrumb ? breadcrumb + " · " : "") + "共 " + episodes.length + " 集",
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
  const data = await playbackAt(base, "/api/videos/" + encodeURIComponent(videoId) + "/episodes/" + ep + "/playback");
  const streams = data && data.streams || {};
  const cdn = data && data.cdn || {};
  const url = absolute(data && (data.video_url || data.video_url_hevc || streams.main || streams.hevc || streams.backup));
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

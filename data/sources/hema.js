/**
 * 河马剧场（kuaikaw.cn）Spider (hema.js)
 *
 * 数据来源：官网 Next.js SSR（首页/分类/搜索）+ 河马 App 开放协议（详情/播放）。
 *   官网首页 /                      → 推荐、最新、精选与题材库
 *   官网分类 /browse/<tid>/<page>   → 分页列表；搜索 POST /seo/video/6007
 *   App 1103                       → 匿名用户初始化（凭证失效时自动重注册）
 *   App 1131                       → 完整剧集详情与全部章节
 *   App 1144                       → 按 bookId_chapterId 获取指定集播放地址
 *
 * App 协议：业务 JSON 作为 body，公共参数 JSON 放在 datas，sign 为
 * HMAC-SHA256(timestamp + "\n" + nonce + "\n" + body)。响应 data 可能是
 * 明文 JSON，也可能是 AES-CBC + Base64；两种都处理。全集使用 720P CDN 直链。
 */
const meta = {
  id: "hema",
  name: "河马",
  version: "2.0.0",
  tier: "serious",
  content: "短剧",
  noDirect: false,
  proxy: "",
  description: "Web + App 接口 · 分类/榜单/搜索 · 720P",
  author: "drama-hub",
  type: "video",
  icon: "https://raw.githubusercontent.com/poillysky/drama-hub/main/web/brand/drama/hema.png",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/hema.js"
};

const SITE = "https://kuaikaw.cn";
const SEARCH_API = "https://www.kuaikaw.cn/seo/video/6007";
const APP_API = "https://freevideo.zqqds.cn/free-video-portal/portal/";
const SIGN_KEY = "1pQ86jdDNQR584CmGICPnfdzydOLfU/EebtAKkZ5jkE=";
const AES_KEY = "dzkjgfyxgshylgzm";
const AES_IV = "apiupdownedcrypt";
const DEVICE_ID = "d3f8a9b2c1e0a3f8a9b2c1e0a3f8a9b2";
const account = { userId: "2913678800" };
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const HEADERS = {
  "User-Agent": UA,
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9",
  "Referer": SITE + "/"
};

const TTL = 10 * 60 * 1000;
const PAGE_SIZE = 10;
const cache = new Map();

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
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  return value;
}

async function getText(url) {
  const res = await fetch(url, { headers: HEADERS, timeoutMs: 20000, redirect: "follow" });
  if (!res.ok) throw new Error("河马返回 HTTP " + res.status);
  return await res.text();
}

function randomHex() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function bytesToBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 8192)));
  }
  return btoa(out);
}

function base64ToBytes(value) {
  const raw = atob(value);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function hmacSign(timestamp, nonce, body) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(SIGN_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode(timestamp + "\n" + nonce + "\n" + body)
  );
  return bytesToBase64(new Uint8Array(signature));
}

async function decodeAppData(data) {
  if (!data || typeof data !== "string") return data || {};
  const value = data.trim();
  if (value.charAt(0) === "{" || value.charAt(0) === "[") return JSON.parse(value);
  const encrypted = base64ToBytes(value);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(AES_KEY), { name: "AES-CBC" }, false, ["decrypt"]
  );
  const plain = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: encoder.encode(AES_IV) }, key, encrypted
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

function appCommon(timestamp, nonce) {
  const installed = Date.now() - 86400000;
  return {
    freeflow: 0,
    version: "3.14.0",
    pname: "com.dz.hmjc",
    channelCode: "1001",
    utdidTmp: DEVICE_ID,
    token: "",
    utdid: DEVICE_ID,
    os: "android",
    osv: 33,
    brand: "Xiaomi",
    model: "2211133C",
    manu: "Xiaomi",
    userId: account.userId,
    launch: "",
    mchid: "",
    nchid: "",
    session1: "",
    session2: "",
    startScene: "",
    recSwitch: true,
    ds: 1,
    installTime: installed,
    coverInstallTime: installed,
    p: 67,
    nonce: nonce,
    timeZone: "Asia/Shanghai",
    timestamp: timestamp
  };
}

async function appOnce(port, params) {
  const timestamp = String(Date.now());
  const nonce = randomHex();
  const body = JSON.stringify(params || {});
  const datas = JSON.stringify(appCommon(timestamp, nonce));
  const res = await fetch(APP_API + port, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "alg": "HG45LKBS",
      "sign": await hmacSign(timestamp, nonce, body),
      "datas": datas,
      "wetruwtty": "mhdfiheowjfcslkjfwojo636",
      "X-Request-ID": nonce
    },
    body: body,
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("河马 App 接口 HTTP " + res.status);
  const json = JSON.parse(await res.text());
  if (json && json.data !== undefined) json.data = await decodeAppData(json.data);
  return json;
}

async function registerAnonymous() {
  const previous = account.userId;
  account.userId = "";
  try {
    const json = await appOnce(1103, {
      oaid: "", requestType: 0, activeType: 1, isFirstLaunch: true,
      showPreference: 0, todayLaunchNums: 1, launchTime: Date.now(),
      scDistinctId: "", deviceType: "android", systemVersion: "13"
    });
    const data = json.data || {};
    const uid = text(data.userId || json.userId || (data.userInfoVo && data.userInfoVo.userId));
    if (json.code !== 0 || !uid) throw new Error(text(json.msg) || "匿名初始化失败");
    account.userId = uid;
  } catch (e) {
    account.userId = previous;
    throw e;
  }
}

async function appRequest(port, params, canRegister) {
  let json = await appOnce(port, params);
  if (json.code === 9 && canRegister !== false && port !== 1103) {
    await registerAnonymous();
    json = await appOnce(port, params);
  }
  if (!json || json.code !== 0) throw new Error(text(json && json.msg) || ("河马接口 " + port + " 失败"));
  return json.data || {};
}

// 从 HTML 里取出 __NEXT_DATA__ 的 JSON（括号平衡扫描，字符串转义安全）
function nextData(html) {
  const at = html.indexOf('id="__NEXT_DATA__"');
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

async function loadPage(url) {
  const html = await getText(url);
  const data = nextData(html);
  return data && data.props ? data.props.pageProps || {} : {};
}

function cleanId(raw) {
  return text(raw).replace(/^hema:/i, "").trim();
}

function remarksOf(row) {
  const parts = [];
  if (text(row.statusDesc)) parts.push(text(row.statusDesc));
  const cnt = number(row.totalChapterNum);
  if (cnt > 0) parts.push("全" + cnt + "集");
  if (text(row.followCount)) parts.push(text(row.followCount) + "热度");
  return parts.join(" · ");
}

function toItem(row) {
  return {
    vod_id: text(row.bookId),
    vod_name: text(row.bookName) || ("河马 " + text(row.bookId)),
    vod_pic: text(row.coverWap),
    vod_remarks: remarksOf(row)
  };
}

// 把分类的 typeThreeIds 数组合并成 browse 路径用的 id（如 [589,1175] → "589-1175"）
function tidOf(entry) {
  const ids = Array.isArray(entry.typeThreeIds) ? entry.typeThreeIds : [];
  return ids.map((x) => text(x)).filter(Boolean).join("-") || "0";
}

// 分类页：/browse/<tid>/<page>，第 1 页时可省略页码
function browseUrl(tid, page) {
  const p = Math.max(1, number(page) || 1);
  const base = SITE + "/browse/" + encodeURIComponent(tid);
  return p > 1 ? base + "/" + p : base;
}

async function browsePage(tid, page) {
  return await memo("browse:" + tid + ":" + page, TTL, async () => {
    try {
      return await loadPage(browseUrl(tid, page));
    } catch (e) {
      return {};
    }
  });
}

// 全局取一次题材库/榜单（首页 SSR），供 home() 与分类映射使用
function homeMeta() {
  return memo("home", TTL, async () => {
    try {
      const pp = await loadPage(SITE + "/");
      return { columns: pp.seoColumnVos || [], types: pp.typeThreeList || [] };
    } catch (e) {
      return { columns: [], types: [] };
    }
  });
}

// class 分类：取题材库前 30 个（挑「短剧」主力题材，避免 125 个把导航塞爆）
function buildClasses(types) {
  const out = [];
  for (let i = 0; i < types.length && out.length < 30; i++) {
    const entry = types[i];
    const name = text(entry && entry.name).trim();
    const tid = tidOf(entry || {});
    if (!name || !tid || tid === "0") continue;
    out.push({ type_id: tid, type_name: name });
  }
  return out;
}

function buildFilers(types) {
  const options = [];
  const seen = {};
  for (let i = 0; i < types.length; i++) {
    const name = text(types[i] && types[i].name).trim();
    const tid = tidOf(types[i] || {});
    if (!name || !tid || tid === "0" || seen[tid]) continue;
    seen[tid] = true;
    options.push({ value: tid, name: name });
  }
  if (!options.length) return [];
  return [{ key: "tid", name: "题材", options: options }];
}

async function home(filter) {
  const { types } = await homeMeta();
  const classes = buildClasses(types);
  const filters = buildFilers(types);
  // 榜单：首页三列（短剧推荐/最新短剧/短剧精选），id 前缀 rank: 供 category(tid) 区分
  const rankings = [
    { id: "rank:reco", name: "短剧推荐" },
    { id: "rank:new", name: "最新短剧" },
    { id: "rank:pick", name: "短剧精选" }
  ];
  return { class: classes, filters: filters, rankings: rankings };
}

// 把首页某列 name 映射到 seoColumnVos 的列 id
function columnIdByName(columns, want) {
  for (let i = 0; i < columns.length; i++) {
    if (text(columns[i] && columns[i].name) === want) return columns[i].id;
  }
  return -1;
}

async function rankList(rankKey) {
  const { columns } = await homeMeta();
  const wantMap = { reco: "短剧推荐", new: "最新短剧", pick: "短剧精选" };
  const want = wantMap[rankKey] || "短剧推荐";
  let col = null;
  for (let i = 0; i < columns.length; i++) {
    if (text(columns[i] && columns[i].name) === want) { col = columns[i]; break; }
  }
  const rows = col && Array.isArray(col.bookInfos) ? col.bookInfos : [];
  // 榜单是首页固定条数（一页给完），不再伪造翻页
  return {
    page: 1,
    pagecount: 1,
    hasMore: false,
    list: rows.map(toItem)
  };
}

async function category(tid, page, filter, extend) {
  const key = text(tid).trim();
  const extra = filter || {};
  // 榜单：rank:<key>
  if (key.indexOf("rank:") === 0) return await rankList(key.slice(5));
  // 筛选项本身就是分类 tid（f_tid=<tid>），优先采用
  const picked = text(extra.tid).trim();
  const realTid = picked || key || "0";
  const current = Math.max(1, number(page) || 1);
  const pp = await browsePage(realTid, current);
  const rows = Array.isArray(pp.bookList) ? pp.bookList : [];
  const pagecount = number(pp.pages) || 0;
  return {
    page: number(pp.page) || current,
    pagecount: pagecount,
    hasMore: pagecount ? current < pagecount : rows.length >= PAGE_SIZE,
    list: rows.map(toItem)
  };
}

async function detail(id) {
  const bid = cleanId(id);
  if (!/^\d+$/.test(bid)) return { list: [] };
  const data = await memo("appdetail:" + bid, TTL, async () => {
    return await appRequest(1131, {
      bookId: bid,
      resolutionRate: "720P",
      preview: 1,
      commentType: 2,
      topComments: 0,
      excludeInfo: 0,
      drawType: 1,
      showOriginNovel: 0,
      iaaCoin: 1
    });
  });
  const bi = data.videoInfo || {};
  const chapters = Array.isArray(data.chapterList) ? data.chapterList : [];
  if (!chapters.length) return { list: [] };
  const episodes = [];
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const cid = text(ch && ch.chapterId).trim();
    if (!cid) continue;
    // 保留三段 ID 兼容旧缓存；第三段已不参与免费/付费判断。
    episodes.push((text(ch.chapterName) || "第" + (i + 1) + "集") + "$" + bid + ":" + cid + ":0");
  }
  if (!episodes.length) return { list: [] };
  const performer = bi.performerInfo || {};
  const actors = [text(bi.actor || performer.actor), text(bi.actress || performer.actress)].filter(Boolean).join(" / ");
  const desc = text(bi.introduction).replace(/\s+/g, " ").trim();
  const remarks = [text(bi.finishStatusCn || bi.statusDesc), number(bi.updateNum) ? "全" + number(bi.updateNum) + "集" : "", text(bi.videoStarsNum) ? text(bi.videoStarsNum) + "热度" : ""].filter(Boolean).join(" · ");
  return {
    list: [{
      vod_id: bid,
      vod_name: text(bi.bookName) || ("河马 " + bid),
      vod_pic: text(bi.coverWap),
      vod_content: desc + (actors ? "\n主演：" + actors : ""),
      vod_remarks: remarks || remarksOf(bi),
      vod_play_from: "河马App",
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
      const res = await fetch(SEARCH_API, {
        method: "POST",
        headers: {
          "User-Agent": UA,
          "Content-Type": "application/json",
          "pname": "www.kuaikaw.cn",
          "Referer": SITE + "/search?searchValue=" + encodeURIComponent(word)
        },
        timeoutMs: 20000,
        body: JSON.stringify({ sourceType: 1, keyword: word, index: current })
      });
      if (!res.ok) return {};
      const json = await res.json();
      return json && json.retCode === 0 ? json.data || {} : {};
    } catch (e) {
      return {};
    }
  });
  const rows = Array.isArray(data.bookList) ? data.bookList : [];
  const total = number(data.totalSize) || 0;
  const pagecount = total > 0 ? Math.ceil(total / PAGE_SIZE) : (rows.length >= PAGE_SIZE ? current + 1 : current);
  return {
    page: current,
    pagecount: pagecount,
    hasMore: total > 0 ? current < pagecount : Boolean(data.isMore),
    list: rows.map(toItem)
  };
}

// App 1144 按 bookId_chapterId 取指定集；优先 narrowv3（浏览器兼容性更好）。
async function play(flag, id, flags) {
  const header = { "User-Agent": UA };
  const parts = cleanId(id).split(":");
  const bid = parts[0];
  const cid = parts[1];
  if (!/^\d+$/.test(bid) || !/^\d+$/.test(cid)) return { parse: 0, url: "", header: header };
  const data = await appRequest(1144, {
    bookChapterIds: [bid + "_" + cid],
    preview: 1
  });
  const rows = Array.isArray(data.videoInfoList) ? data.videoInfoList : [];
  let video = null;
  for (let i = 0; i < rows.length; i++) {
    if (text(rows[i] && rows[i].chapterId) === cid) { video = rows[i]; break; }
  }
  video = video || rows[0] || {};
  const content = video.content || {};
  const alternatives = Array.isArray(content.mp4SwitchUrl) ? content.mp4SwitchUrl : [];
  let url = "";
  for (let i = 0; i < alternatives.length; i++) {
    if (text(alternatives[i]).indexOf("narrowv3") >= 0) { url = text(alternatives[i]); break; }
  }
  url = url || text(content.mp4Url) || text(content.url) || text(alternatives[0]);
  return {
    parse: 0,
    url: url,
    header: header,
    tier: text(content.mp4UrlRate) || "720P"
  };
}

function init(extend) {
  cache.clear();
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

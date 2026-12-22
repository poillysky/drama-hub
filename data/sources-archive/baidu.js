/**
 * 百度短剧（好看免费短剧 / com.baidu.hkvideo）Spider (baidu.js)
 *
 * 数据来源：百度好看免费短剧 App 开放接口（sv.baidu.com）。
 *   推荐列表 POST /haokan/ui-interact/playlet/pageList   {pn,rn}          → 固定推荐位
 *   四榜单   POST /haokan/ui-interact/playlet/hotlist     {pn,rn,tab_name,source=playlet}
 *            tab_name = hot热播 / new新剧 / like点赞 / mustsee必看（pn 翻页有效）
 *   详情     POST /haokan/ui-video/getPlayletInfo          {playlet_id}     → 总集数 + 区间
 *   全集取流 GET  /appui/api?cmd=video/commonlist&id=<playlet_id>&vid=<游标>&direction=0
 *            &type=playlet&from=episode_recommend&pn=1&rn=10&ctime=0
 *            vid 传空串起步取前 11 集，再用每页最后一个 content.vid 当游标翻页直到 has_more=0。
 *
 * 请求要点：query 必须带完整公共参数（log/cuid/os/osbranch/ua/appv/version/apiv/
 *   network/oaid/young_mode/score/network5g/cp_isbg/is_playlet=1/from），
 *   UA=okhttp/4.12.0；业务参数放 POST 表单。CDN（vdN.bdstatic.com）无 Referer 依赖。
 *   播放取 clarityUrl 中 1080p（蓝光）→ 540p 兜底，video_src 兜底。
 */
const meta = {
  id: "baidu",
  name: "百度",
  version: "1.1.5",
  tier: "serious",
  content: "短剧",
  noDirect: false,
  proxy: "",
  description: "App 接口 · 免费短剧 · 推荐/四榜单/1080P",
  author: "drama-hub",
  type: "video",
  icon: "",
  features: ["categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-hub/main/data/sources/baidu.js"
};

const HOST = "https://sv.baidu.com/haokan/";
const NEW_API = "https://sv.baidu.com/appui/api";
const UA = "okhttp/4.12.0";

const COMMON = [
  "log=vhk",
  "cuid=0123456789abcdef0123456789abcdef",
  "os=android",
  "osbranch=a0",
  "ua=1080_2400_480",
  "appv=7.93.0.18",
  "version=793001",
  "apiv=1",
  "network=wifi",
  "oaid=",
  "honor_oaid=",
  "young_mode=0",
  "score=0",
  "network5g=0",
  "cp_isbg=0",
  "is_playlet=1",
  "from=1026138a"
].join("&");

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
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  return value;
}

function form(obj) {
  return Object.keys(obj || {})
    .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(obj[k] === null || obj[k] === undefined ? "" : obj[k]))
    .join("&");
}

async function postForm(path, body) {
  const url = HOST + path + "?" + COMMON;
  const res = await fetch(url, {
    method: "POST",
    headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
    body: form(body),
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("百度返回 HTTP " + res.status);
  return JSON.parse(await res.text());
}

async function getCommonList(playletId, vid, direction) {
  const qs = form({
    cmd: "video/commonlist",
    id: playletId,
    vid: vid || "",
    direction: direction === undefined ? 0 : direction,
    type: "playlet",
    from: "episode_recommend",
    pn: 1,
    rn: 10,
    ctime: 0
  });
  const url = NEW_API + "?" + qs + "&" + COMMON;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept": "application/json" },
    timeoutMs: 20000,
    redirect: "follow"
  });
  if (!res.ok) throw new Error("百度返回 HTTP " + res.status);
  const json = JSON.parse(await res.text());
  const node = json["video/commonlist"];
  if (!node || node.status !== 0) throw new Error(text(node && node.msg) || "百度 commonlist 失败");
  return node.data || {};
}

// 从 clarityUrl 选一个可播直链：优先 1080p，其次 540p，最后 video_src
function pickUrl(content) {
  const list = Array.isArray(content.clarityUrl) ? content.clarityUrl : [];
  const byKey = (k) => {
    const hit = list.find((x) => text(x.key) === k && text(x.url));
    return hit ? text(hit.url) : "";
  };
  return byKey("1080p") || byKey("720p") || byKey("540p") || text(content.video_src);
}

function toItem(row) {
  const parts = [];
  const tags = Array.isArray(row.tags) ? row.tags.filter(Boolean) : [];
  if (tags.length) parts.push(tags.slice(0, 3).join("·"));
  const cnt = number(row.episodes_num);
  if (cnt > 0) parts.push("全" + cnt + "集");
  if (row.hot_value) parts.push(text(row.hot_value));
  else if (row.hot_value_num) parts.push(Math.round(number(row.hot_value_num) / 1000) / 10 + "万热度");
  return {
    vod_id: text(row.playlet_id),
    vod_name: text(row.title || row.playlet_title) || ("百度 " + text(row.playlet_id)),
    vod_pic: text(row.poster || row.playlet_poster),
    vod_remarks: parts.join(" · ")
  };
}

const RANK_NAMES = { hot: "热播榜", new: "新剧榜", like: "点赞榜", mustsee: "必看榜" };
const RANK_ORDER = ["hot", "new", "like", "mustsee"];

// ---- 题材库（客户端筛选池） ----
// 百度 pageList/hotlist 均不支持服务端按题材过滤；唯一准确的题材信息是每部剧的 tags 数组。
// 因此聚合四榜多页 + 推荐位构造带 tags 的剧池，供 home 生成题材筛选项、category 做本地过滤。
const POOL_TTL = 15 * 60 * 1000;
const POOL_PAGES = 8; // 每榜抓取页数（约每榜 50-80 部，四榜去重后 300+）

async function buildPool() {
  return await memo("__pool__", POOL_TTL, async () => {
    const map = new Map(); // playlet_id -> {item, tags}
    const add = (row) => {
      const pid = text(row.playlet_id || row.id).replace(/^baidu:/i, "");
      if (!pid) return;
      const tags = Array.isArray(row.tags) ? row.tags.filter(Boolean).map(text) : [];
      const item = toItem(row);
      const record = { item: item, tags: tags, isEnd: row.is_end, episodes: number(row.episodes_num) };
      const prev = map.get(pid);
      if (!prev) map.set(pid, record);
      else {
        // 同一部剧可能出现在多个榜单，合并各来源的 tags，避免筛选与展示不一致。
        prev.tags = Array.from(new Set(prev.tags.concat(tags)));
        if (prev.isEnd === undefined || prev.isEnd === null || prev.isEnd === "") prev.isEnd = row.is_end;
        if (!prev.episodes) prev.episodes = number(row.episodes_num);
      }
    };
    // 四榜多页
    for (const tab of RANK_ORDER) {
      for (let pn = 1; pn <= POOL_PAGES; pn++) {
        try {
          const json = await postForm("ui-interact/playlet/hotlist", { pn: pn, rn: PAGE_SIZE, tab_name: tab, source: "playlet" });
          const list = (json.data && json.data.list) || [];
          if (!Array.isArray(list) || !list.length) break;
          list.forEach(add);
          if (list.length < PAGE_SIZE) break;
        } catch (e) {
          break;
        }
      }
    }
    // 推荐位：pageList 的 index 池大且带 tags/description，多扫几页扩充剧池
    for (let idx = 1; idx <= 10; idx++) {
      try {
        const json = await postForm("ui-interact/playlet/pageList", { index: idx, rn: PAGE_SIZE });
        const mc = (json.data && json.data.my_collection) || {};
        const list = (mc.recommend_for_u && mc.recommend_for_u.list) || [];
        if (!Array.isArray(list) || !list.length) break;
        list.forEach(add);
      } catch (e) {
        break;
      }
    }
    // shelfFeed 固定 9 条（每部带 description/tags，补充剧池与简介覆盖）
    try {
      const j = await postForm("ui-feed/playletShelfFeed", { from: "feed" });
      const d = (j && j.data) || {};
      const feedList = (d.playlet_feed_tags && d.playlet_feed_tags.list) || [];
      if (Array.isArray(feedList)) feedList.forEach(add);
    } catch (e) {
      // ignore
    }
    // 统计题材词表（按出现次数降序）
    const tagCount = new Map();
    for (const v of map.values()) {
      for (const t of v.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
    }
    const tags = Array.from(tagCount.entries())
      .sort((a, b) => b[1] - a[1])
      .map((e) => e[0]);
    return { entries: Array.from(map.values()), tags: tags };
  });
}

async function home() {
  const classes = [{ type_id: "browse", type_name: "题材" }, { type_id: "recommend", type_name: "推荐" }];
  const rankings = RANK_ORDER.map((k) => ({ id: "rank:" + k, name: RANK_NAMES[k] }));
  // 题材筛选项来自实际剧池（首次触发会抓取，带缓存）
  let tagValues = [];
  try {
    const pool = await buildPool();
    tagValues = pool.tags.map((t) => ({ value: t, name: t }));
  } catch (e) {
    tagValues = [];
  }
  const filters = [];
  if (tagValues.length) filters.push({ key: "tag", name: "题材", options: tagValues, types: ["browse"] });
  filters.push({
    key: "status",
    name: "状态",
    options: [{ value: "end", name: "已完结" }, { value: "serial", name: "连载中" }],
    types: ["browse"]
  });
  filters.push({
    key: "episodes",
    name: "集数",
    options: [
      { value: "1-30", name: "30集以内" },
      { value: "31-60", name: "31-60集" },
      { value: "61-90", name: "61-90集" },
      { value: "91+", name: "91集以上" }
    ],
    types: ["browse"]
  });
  return { class: classes, filters: filters, rankings: rankings };
}

// 推荐位（pageList，固定少量推荐，pn 翻页无效）
async function recommendPage(page) {
  const current = Math.max(1, number(page) || 1);
  if (current > 1) return { page: current, pagecount: current, hasMore: false, list: [] };
  const data = await memo("recommend:" + current, TTL, async () => {
    try {
      const json = await postForm("ui-interact/playlet/pageList", { pn: current, rn: PAGE_SIZE });
      const mc = (json.data && json.data.my_collection) || {};
      const list = (mc.recommend_for_u && mc.recommend_for_u.list) || [];
      return { list: Array.isArray(list) ? list : [], hasMore: !!mc.has_more };
    } catch (e) {
      return { list: [], hasMore: false };
    }
  });
  return {
    page: current,
    pagecount: data.hasMore ? current + 1 : current,
    hasMore: data.hasMore,
    list: data.list.map(toItem)
  };
}

async function rankPage(tab, page) {
  const current = Math.max(1, number(page) || 1);
  const data = await memo("rank:" + tab + ":" + current, TTL, async () => {
    try {
      const json = await postForm("ui-interact/playlet/hotlist", {
        pn: current,
        rn: PAGE_SIZE,
        tab_name: tab,
        source: "playlet"
      });
      const d = json.data || {};
      return Array.isArray(d.list) ? d.list : [];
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

// 题材库分页（本地过滤 tag）
async function browsePage(page, filter) {
  const current = Math.max(1, number(page) || 1);
  let pool;
  try {
    pool = await buildPool();
  } catch (e) {
    return { page: current, pagecount: current, hasMore: false, list: [] };
  }
  const tag = filterValue(filter, "tag");
  const status = filterValue(filter, "status");
  const episodes = filterValue(filter, "episodes");
  let entries = pool.entries;
  if (tag) entries = entries.filter((e) => e.tags.indexOf(tag) >= 0);
  if (status === "end") entries = entries.filter((e) => e.isEnd === true || text(e.isEnd) === "1");
  if (status === "serial") entries = entries.filter((e) => e.isEnd === false || text(e.isEnd) === "0");
  if (episodes) {
    entries = entries.filter((e) => {
      const n = e.episodes;
      if (!n) return false;
      if (episodes === "91+") return n >= 91;
      const range = episodes.split("-");
      return n >= number(range[0]) && n <= number(range[1]);
    });
  }
  const start = (current - 1) * PAGE_SIZE;
  const slice = entries.slice(start, start + PAGE_SIZE);
  const hasMore = start + PAGE_SIZE < entries.length;
  // 备注补上题材，便于前端展示
  const list = slice.map((e) => {
    const it = e.item;
    if (e.tags.length && it.vod_remarks.indexOf(e.tags[0]) < 0) {
      it.vod_remarks = e.tags.slice(0, 2).join("·") + (it.vod_remarks ? " · " + it.vod_remarks : "");
    }
    return it;
  });
  return { page: current, pagecount: hasMore ? current + 1 : current, hasMore: hasMore, list: list };
}

// 从各类列表里按 playlet_id 找某部剧的简介（description），找不到则空。
// 简介不在 getPlayletInfo 里，只在 pageList/hotlist 列表项（description 字段）。
async function fetchIntro(playletId) {
  return await memo("intro:" + playletId, POOL_TTL, async () => {
    const hitFromList = (list) => {
      for (const r of (Array.isArray(list) ? list : [])) {
        if (text(r.playlet_id || r.id).replace(/^baidu:/i, "") === playletId) {
          return text(r.description);
        }
      }
      return "";
    };
    // 先四榜各抓前几页找
    for (const tab of RANK_ORDER) {
      for (let pn = 1; pn <= POOL_PAGES; pn++) {
        try {
          const json = await postForm("ui-interact/playlet/hotlist", { pn: pn, rn: PAGE_SIZE, tab_name: tab, source: "playlet" });
          const list = (json.data && json.data.list) || [];
          const d = hitFromList(list);
          if (d) return d;
          if (!Array.isArray(list) || list.length < PAGE_SIZE) break;
        } catch (e) {
          break;
        }
      }
    }
    // 再推荐位（pageList 的 index 池较大且带 description，多扫几页提高命中）
    for (let idx = 1; idx <= 12; idx++) {
      try {
        const json = await postForm("ui-interact/playlet/pageList", { index: idx, rn: PAGE_SIZE });
        const mc = (json.data && json.data.my_collection) || {};
        const list = (mc.recommend_for_u && mc.recommend_for_u.list) || [];
        const d = hitFromList(list);
        if (d) return d;
        if (!Array.isArray(list) || !list.length) break;
      } catch (e) {
        break;
      }
    }
    // 再「找短剧」预取 feed（固定 9 条，每部都带 description）
    try {
      const data = await postForm("ui-feed/playletShelfFeed", { from: "feed" }).then((j) => j.data || {}).catch(() => ({}));
      const feedList = (data.playlet_feed_tags && data.playlet_feed_tags.list) || [];
      const d = hitFromList(feedList);
      if (d) return d;
    } catch (e) {
      // ignore
    }
    return "";
  });
}

// 从 filter 参数提取指定维度（兼容字符串与 f_<key>[@slot] 归并后的对象）。
function filterValue(filter, key) {
  if (!filter) return "";
  if (typeof filter === "string") return key === "tag" && filter !== "全部" ? text(filter) : "";
  const v = filter[key];
  if (Array.isArray(v)) return text(v[v.length - 1] || "");
  return text(v || "");
}

async function category(tid, page, filter, extend) {
  const key = text(tid).trim();
  if (key.indexOf("rank:") === 0) return await rankPage(key.slice(5), page);
  if (key === "recommend") return await recommendPage(page);
  // browse / 空 → 题材库（带 tag 本地过滤）
  return await browsePage(page, filter || extend);
}

// 详情：getPlayletInfo 取总集数 → commonlist 游标拉全每集 vid/title
async function detail(id) {
  const playletId = text(id).replace(/^baidu:/i, "").trim();
  if (!/^\d+$/.test(playletId)) return { list: [] };
  const info = await memo("info:" + playletId, TTL, async () => {
    try {
      const json = await postForm("ui-video/getPlayletInfo", { playlet_id: playletId });
      return json.data || {};
    } catch (e) {
      return {};
    }
  });
  const total = number(info.playlet_video_num);
  // 拉全部集（空 vid 起步 + vid 游标翻页）
  const episodes = await memo("eps:" + playletId, TTL, async () => {
    const out = [];
    let vid = "";
    for (let i = 0; i < 40; i++) {
      let d;
      try {
        d = await getCommonList(playletId, vid);
      } catch (e) {
        break;
      }
      const results = Array.isArray(d.results) ? d.results : [];
      if (!results.length) break;
      let added = 0;
      for (const r of results) {
        const c = r.content || {};
        const v = text(c.vid);
        if (!v) continue;
        if (out.some((e) => e.vid === v)) continue;
        out.push({ vid: v, title: text(c.title), cover: text(c.cover_src) });
        added++;
      }
      vid = text(results[results.length - 1].content && results[results.length - 1].content.vid);
      if (!d.has_more || added === 0) break;
    }
    return out;
  });

  const title = text(info.playlet_title) || ("百度短剧 " + playletId);
  const poster = text(info.playlet_poster);
  const count = episodes.length || total;
  if (!count) return { list: [] };
  // 简介：getPlayletInfo 无此字段，从榜单/推荐列表的 description 补（找不到为空）。
  let intro = text(info.video_title || info.description || "");
  if (!intro) {
    try {
      intro = await fetchIntro(playletId);
    } catch (e) {
      intro = "";
    }
  }
  const names = episodes.length
    ? episodes.map((e, i) => ("第" + (i + 1) + "集$" + playletId + ":" + e.vid))
    : Array.from({ length: count }, (_, i) => "第" + (i + 1) + "集$" + playletId + ":" + (i + 1));
  return {
    list: [{
      vod_id: playletId,
      vod_name: title,
      vod_pic: poster,
      vod_content: text(intro),
      vod_remarks: (info.is_free ? "免费" : "") + (count ? (info.is_free ? " · " : "") + "全" + count + "集" : ""),
      vod_play_from: "百度蓝光",
      vod_play_url: names.join("#")
    }]
  };
}

// 播放：id = "<playletId>:<vid>"; 直接查 commonlist 取该集直链（按 vid 精确定位）
async function play(flag, id, flags) {
  const header = { "User-Agent": UA };
  const cleaned = text(id).replace(/^baidu:/i, "").trim();
  const parts = cleaned.split(":");
  const playletId = parts[0];
  const vid = text(parts[1]);
  if (!/^\d+$/.test(playletId) || !/^\d+$/.test(vid)) return { parse: 0, url: "", header: header };
  // 以目标 vid 精确定位：先 direction=3（仅回目标集），再回退 direction=2（邻近窗口含目标集）。
  for (const dir of [3, 2, 0]) {
    try {
      const d = await getCommonList(playletId, vid, dir);
      const results = Array.isArray(d.results) ? d.results : [];
      const hit = results.find((r) => text(r.content && r.content.vid) === vid);
      if (hit && hit.content) {
        const url = pickUrl(hit.content);
        if (url) return { parse: 0, url: url, header: header };
      }
    } catch (e) {
      // 试下一个 direction
    }
  }
  return { parse: 0, url: "", header: header };
}

// 搜索：百度 App 搜索主结果(search/bigCard)走 BDTLS 加密通道，普通请求恒空；
// 真搜索走第三方明文接口（search 层），拿到 playlet_id 后详情/播放仍用官方接口。
// 第三方失败时回退「大剧池本地匹配」（剧名+题材 tags 命中）。
var SEARCH_API = "https://xiaoqi.icofun.cn/API/baidu_duanju.php";

async function searchApi(word) {
  // 调用第三方百度短剧搜索接口（name 层），返回 [{id,title,totalChapterNum,cover}]
  const url = SEARCH_API + "?name=" + encodeURIComponent(word);
  const r = await fetch(url, { headers: { "User-Agent": "okhttp/4.12.0" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  if (!j || j.code !== 200 || !Array.isArray(j.data)) throw new Error("bad resp");
  return j.data;
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 30);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  const current = Math.max(1, number(page) || 1);

  // 首选第三方明文搜索接口（真·全站搜索，能搜出剧池外的剧）
  try {
    const url = SEARCH_API + "?name=" + encodeURIComponent(word) + (current > 1 ? "&page=" + current : "");
    const r = await fetch(url, { headers: { "User-Agent": "okhttp/4.12.0" } });
    if (r.ok) {
      const j = await r.json();
      if (j && j.code === 200 && Array.isArray(j.data)) {
        const list = j.data.map((row) => ({
          vod_id: text(row.id),
          vod_name: text(row.title),
          vod_pic: text(row.cover),
          vod_remarks: row.totalChapterNum ? ("全" + number(row.totalChapterNum) + "集") : "",
          vod_content: ""
        })).filter((it) => it.vod_id !== "baidu:" && it.vod_name);
        // 第三方是否还有下一页：返回满页(约20)且未到尾，粗略判断；接口不返回总数，保守 hasMore
        const hasMore = list.length >= 20;
        return { page: current, pagecount: hasMore ? current + 1 : current, hasMore: hasMore, list: list };
      }
    }
  } catch (e) {
    // 第三方失败，回退本地池
  }

  // 回退：大剧池本地匹配
  if (current > 1) return { page: current, pagecount: current, hasMore: false, list: [] };
  let pool;
  try {
    pool = await buildPool();
  } catch (e) {
    return { page: 1, pagecount: 1, hasMore: false, list: [] };
  }
  const lower = word.toLowerCase();
  const scored = [];
  for (const e of pool.entries) {
    const name = text(e.item.vod_name);
    let score = 0;
    if (name.indexOf(word) >= 0) score += 10;
    else if (name.toLowerCase().indexOf(lower) >= 0) score += 8;
    let tagHit = false;
    for (const t of e.tags) {
      if (text(t).indexOf(word) >= 0) { tagHit = true; break; }
    }
    if (tagHit) score += 5;
    if (score > 0) {
      const it = Object.assign({}, e.item);
      if (e.tags.length) {
        const rem = it.vod_remarks || "";
        it.vod_remarks = e.tags.slice(0, 3).join("·") + (rem ? " · " + rem : "");
      }
      scored.push({ score: score, item: it });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return { page: 1, pagecount: 1, hasMore: false, list: scored.map((s) => s.item) };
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

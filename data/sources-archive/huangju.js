/**
 * 剧果（huangju.net）CatPawOpen Spider (huangju.js)
 * 接口：/categories、/dramas、/dramas/:slug-id、/play/:episodeId。
 * 播放麻烦：/play 会下发三个 CloudFront 签名 Cookie，分片缺了直接 403，
 * 因此 meta.noDirect = true，播放统一交由后端 /api/stream 持股代取。
 */
const meta = {
  id: "huangju",
  name: "剧果",
  version: "1.0.0",
  tier: "private",
  content: "短剧",
  noDirect: true,
  description: "剧果官方接口，热门 / 最新 / 分类，播放走 CloudFront 签名 Cookie",
  author: "THL adapter",
  type: "video",
  icon: "",
  features: ["search", "categories"],
  updateUrl: "https://raw.githubusercontent.com/poillysky/drama-aggregator/main/sources/builtin/huangju.js"
};

const API = "https://api.huangju.net";
const SITE = "https://huangju.net";
const UA = "Mozilla/5.0 (Linux; Android 11; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.91 Mobile Safari/537.36";

const HEADERS = {
  "User-Agent": UA,
  Referer: SITE + "/",
  Origin: SITE,
  "Accept-Language": "zh-CN,zh;q=0.9"
};

const TTL = 6 * 60 * 60 * 1000;
const cache = new Map();

const text = (v) => (v === null || v === undefined ? "" : String(v));
const number = (v) => {
  const n = parseInt(v, 10);
  return isNaN(n) ? 0 : n;
};
const failure = (message, code) => Object.assign(new Error(message), { code: code });

// 上游分类名里混着「赘婿,岳母,庶妹,...」这类逗号堆叠长句，取首个有意义片段。
function cleanCategoryName(raw) {
  const value = text(raw).replace(/\s+/g, " ").trim();
  if (!value) return "";
  const first = value.split(/[,，、/|]/)[0].trim();
  return first || value;
}

function memo(key, ttl, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = loader();
  cache.set(key, { at: Date.now(), value: value });
  if (cache.size > 48) cache.delete(cache.keys().next().value);
  return value;
}

async function api(path) {
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(API + path, { headers: HEADERS, timeoutMs: 15000 });
      const body = await res.text();
      if (!res.ok) throw failure("剧果接口返回 HTTP " + res.status, "HTTP_" + res.status);
      try {
        return JSON.parse(body);
      } catch (e) {
        throw failure("剧果接口返回非 JSON", "INVALID_RESPONSE");
      }
    } catch (err) {
      lastError = err;
      if (err && err.code === "INVALID_RESPONSE") break;
    }
  }
  throw lastError || failure("剧果接口请求失败", "REQUEST_FAILED");
}

function toItem(row) {
  const total = number(row.totalEpisodes);
  const remarks = [];
  if (row.status === "completed") remarks.push(total ? "全 " + total + " 集" : "已完结");
  else if (total > 0) remarks.push("更新至 " + total + " 集");
  const score = Number(row.score);
  if (score > 0 && score <= 10) remarks.push("评分 " + score.toFixed(1));
  return {
    vod_id: text(row.slug) + "-" + text(row.id),
    vod_name: text(row.title) || ("剧果 " + text(row.id)),
    vod_pic: text(row.coverUrl || row.coverHUrl),
    vod_remarks: remarks.join(" · ")
  };
}

async function list(query, page) {
  const params = ["page=" + Math.max(1, number(page) || 1)];
  Object.keys(query).forEach((key) => {
    if (query[key]) params.push(key + "=" + encodeURIComponent(query[key]));
  });
  const data = await api("/dramas?" + params.join("&"));
  const rows = Array.isArray(data.items) ? data.items : [];
  const pageSize = number(data.pageSize) || 20;
  const total = number(data.total);
  const current = Math.max(1, number(page) || 1);
  const hasMore = total
    ? current < Math.ceil(total / pageSize)
    : rows.length >= pageSize;
  return { page: current, pagecount: total ? Math.ceil(total / pageSize) : 0, hasMore: hasMore, list: rows.map(toItem) };
}

function init(extend) {
  cache.clear();
}

async function home(filter) {
  const classes = [];
  const options = [];
  try {
    const rows = await memo("huangju:categories", TTL, () => api("/categories"));
    const seen = {};
    const valid = [];
    for (let i = 0; i < (rows || []).length; i++) {
      const slug = text(rows[i] && rows[i].slug);
      if (!slug || seen[slug]) continue;
      // 上游有一批逗号堆叠的长句分类名（如「赘婿,岳母,庶妹,...」），且不少是 0 部剧。
      // 0 部的直接丢弃，脏名按首个分隔符截断成短名。
      if (number(rows[i] && rows[i].dramaCount) <= 0) continue;
      seen[slug] = true;
      valid.push({
        slug: slug,
        name: cleanCategoryName(rows[i] && rows[i].name) || slug,
        count: number(rows[i] && rows[i].dramaCount)
      });
    }
    valid.sort(function (a, b) { return b.count - a.count; });
    for (let i = 0; i < valid.length; i++) {
      options.push({ value: valid[i].slug, name: valid[i].name });
    }
    // 顶层只留剧量最高的几个做导航入口，其余全部走筛选面板。
    for (let i = 0; i < valid.length && classes.length < 5; i++) {
      classes.push({ type_id: valid[i].slug, type_name: valid[i].name });
    }
  } catch (err) {
    // 分类拉不到不影响首页，热门/最新仍可用
  }
  if (classes.length === 0) classes.push({ type_id: "hot", type_name: "热门" });
  return {
    class: classes,
    filters: options.length ? [{ key: "category", name: "分类", options: options }] : [],
    // 上游 /dramas?sort=hot|new 是真实排序位，直接当榜单。
    rankings: [
      { id: "hot", name: "热门榜" },
      { id: "new", name: "最新榜" }
    ]
  };
}

async function category(tid, page, filter, extend) {
  const extra = filter || {};
  const key = text(extra.category) || text(tid) || "hot";
  if (key === "new") return list({ sort: "new" }, page);
  if (key === "hot") return list({ sort: "hot" }, page);
  return list({ category: key }, page);
}

async function detail(id) {
  const raw = text(id).replace(/^huangju:/, "").trim();
  if (!/^[a-z0-9-]+-\d+$/i.test(raw)) throw failure("无效的剧集 ID", "INVALID_ID");
  const row = await memo("huangju:detail:" + raw, 10 * 60 * 1000, () => api("/dramas/" + encodeURIComponent(raw)));

  const rows = Array.isArray(row.episodes) ? row.episodes : [];
  const episodes = [];
  for (let i = 0; i < rows.length; i++) {
    const ep = rows[i];
    if (!ep || ep.playable === false || !ep.id) continue;
    const no = number(ep.epNo) || i + 1;
    episodes.push({ no: no, id: text(ep.id) });
  }
  episodes.sort((a, b) => a.no - b.no);
  if (!episodes.length) throw failure("这一部没有可播放的分集", "MISSING_EPISODE");

  const base = toItem(row);
  return {
    list: [{
      vod_id: raw,
      vod_name: base.vod_name,
      vod_pic: base.vod_pic,
      vod_content: text(row.description).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
      vod_remarks: "共 " + episodes.length + " 集",
      vod_play_from: "剧果",
      vod_play_url: episodes.map((ep) => "第" + ep.no + "集$" + ep.id).join("#")
    }]
  };
}

async function search(keyword, quick, page) {
  const word = text(keyword).replace(/\s+/g, " ").trim().slice(0, 60);
  if (!word) return { page: 1, pagecount: 1, hasMore: false, list: [] };
  return list({ q: word }, page);
}

async function play(flag, id, flags) {
  const target = text(id).replace(/^huangju:/, "").trim();
  if (!target) throw failure("缺少分集 ID", "MISSING_EPISODE");

  const res = await fetch(API + "/play/" + encodeURIComponent(target), { headers: HEADERS, timeoutMs: 15000 });
  const body = await res.text();
  if (!res.ok) throw failure("剧果播放接口返回 HTTP " + res.status, "HTTP_" + res.status);

  let payload;
  try {
    payload = JSON.parse(body);
  } catch (e) {
    throw failure("剧果播放接口返回非 JSON", "INVALID_RESPONSE");
  }
  const url = text(payload && payload.url);
  if (!/^https?:\/\//i.test(url)) throw failure("剧果没有给出播放地址", "NO_URL");

  // 三个 CloudFront 签名 Cookie 以多行形式由运行时拼好（见 sandbox/runtime.mjs）
  const rawCookie = text(res.headers && res.headers["set-cookie"]);
  const cookie = rawCookie
    .split("\n")
    .map((line) => line.split(";")[0].trim())
    .filter((pair) => /^CloudFront-/i.test(pair))
    .join("; ");

  return {
    parse: 0,
    url: url,
    header: {
      "User-Agent": UA,
      Referer: SITE + "/",
      Cookie: cookie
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

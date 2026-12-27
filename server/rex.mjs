import { baseUrlOf } from "./kernel/playlist.mjs";
import { getSettings } from "./kernel/settings.mjs";

/**
 * Rex（ForwardWidget）短剧模块生成（对齐 MorePlay /bridge/widget.js 与 VigilRec relay_api.rs）。
 *
 * 生成的是「元数据 + 薄客户端 JS」单文件：
 * - 每个已启用短剧源一个 module（source_<id>），分类与筛选项拍平成 Rex 的 enumeration 参数；
 * - 列表 / 搜索 / 详情 / 取流全部由 JS 端在运行时回调 drama-hub 既有 /api/* 接口，
 *   不把源数据内嵌进模块，源变化后重新导入或刷新即可生效；
 * - /api/rex/widget.js 在鉴权层外，因此不内嵌 PRIVATE_ACCESS_CODE，
 *   私密区访问码由 Rex 的全局参数 accessCode 手填；
 * - /api/rex/widgets.rex 是 Rex 合集清单（格式对齐 MorePlay /bridge/widgets.rex）。
 */

const CATALOG_TTL_MS = 5 * 60 * 1000;
const WIDGET_ID = "app.dramahub.shortdrama";
const REQUIRED_VERSION = "0.0.7";

export function createRex({ registry, appVersion, loadHome, normalizeHome }) {
  let cache = { at: 0, fingerprint: "", value: null, promise: null };
  // 源首页偶发失败（冷却/限流）时沿用上一次成功的目录，避免 Rex 里分类/筛选整块消失。
  const lastKnown = new Map();

  function sourceOrder() {
    const order = getSettings().sources && getSettings().sources.order;
    return Array.isArray(order) ? order : [];
  }

  // 源列表统一排序：正经源在上（红果第一），私密源在最下面；同分区按设置页配置顺序。
  function orderedRows(rows) {
    const order = sourceOrder();
    const rank = (id) => {
      const index = order.indexOf(id);
      return index < 0 ? order.length + 1 : index;
    };
    return rows.slice().sort((a, b) => {
      const tierA = a.tier === "private" ? 1 : 0;
      const tierB = b.tier === "private" ? 1 : 0;
      if (tierA !== tierB) return tierA - tierB;
      if (a.id === "hongguo" && b.id !== "hongguo") return -1;
      if (b.id === "hongguo" && a.id !== "hongguo") return 1;
      return rank(a.id) - rank(b.id);
    });
  }

  function fingerprintOf() {
    return (
      registry
        .list({ includeDisabled: false })
        .map((row) => `${row.id}@${row.version || ""}`)
        .join("|") +
      "#" +
      sourceOrder().join(",")
    );
  }

  async function buildCatalog() {
    const rows = orderedRows(registry.list({ includeDisabled: false }));
    const settled = await Promise.allSettled(
      rows.map(async (row) => {
        let home = null;
        let loaded = false;
        try {
          home = normalizeHome(await loadHome(row.id));
          loaded = true;
        } catch (error) {
          console.warn(`[rex] 源 ${row.id} 首页目录拉取失败: ${String(error && error.message)}`);
          const previous = lastKnown.get(row.id);
          if (previous) {
            return {
              ...previous,
              name: row.name || previous.name,
              tier: row.tier || previous.tier,
              description: row.description || previous.description,
            };
          }
        }
        const classes = home && Array.isArray(home.class) ? home.class : [];
        const filters = home && Array.isArray(home.filters) ? home.filters : [];
        const rankings = home && Array.isArray(home.rankings) ? home.rankings : [];
        const entry = {
          id: row.id,
          name: row.name || row.id,
          tier: row.tier || "",
          description: row.description || "",
          classes,
          filters,
          rankings,
        };
        if (loaded) lastKnown.set(row.id, entry);
        return entry;
      }),
    );
    return settled.filter((item) => item.status === "fulfilled").map((item) => item.value);
  }

  async function getCatalog() {
    const fingerprint = fingerprintOf();
    const now = Date.now();
    if (cache.value && cache.fingerprint === fingerprint && now - cache.at < CATALOG_TTL_MS) {
      return cache.value;
    }
    if (cache.promise && cache.pendingFingerprint === fingerprint) return cache.promise;
    cache.pendingFingerprint = fingerprint;
    cache.promise = buildCatalog()
      .then((value) => {
        cache = { at: Date.now(), fingerprint, value, promise: null, pendingFingerprint: "" };
        return value;
      })
      .catch((error) => {
        cache.promise = null;
        cache.pendingFingerprint = "";
        throw error;
      });
    return cache.promise;
  }

  // 对外根地址：PUBLIC_URL 显式固定优先；其次按反代头/Origin/Referer/Host 推断（对齐 VigilRec base_url_from_headers）。
  function baseOf(req) {
    return rexBaseOf(req);
  }

  function link(req) {
    const base = baseOf(req);
    const rows = orderedRows(registry.list({ includeDisabled: false }));
    return {
      url: `${base}/api/rex/widget.js`,
      collection_url: `${base}/api/rex/widgets.rex`,
      sources: rows.map((row) => ({ id: row.id, name: row.name, tier: row.tier })),
    };
  }

  async function widgetJs(req) {
    const base = baseOf(req);
    const catalog = await getCatalog();
    const meta = buildMetadata(catalog, base, appVersion);
    return renderWidget(meta, runtimeCatalog(catalog), base);
  }

  function widgetsRex(req) {
    const base = baseOf(req);
    return {
      title: "聚合短剧",
      description: "本地短剧平台列表、分类筛选与搜索",
      widgets: [
        {
          id: WIDGET_ID,
          title: "聚合短剧",
          version: appVersion,
          requiredVersion: REQUIRED_VERSION,
          description: "本地短剧平台列表、分类筛选与搜索",
          author: "drama-hub",
          url: `${base}/api/rex/widget.js`,
        },
      ],
    };
  }

  return { link, widgetJs, widgetsRex };
}

/** 对外根地址：PUBLIC_URL > 反代头 > Origin/Referer > Host 推断（对齐 VigilRec）。 */
function rexBaseOf(req) {
  const pinned = String(process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (/^https?:\/\/[^\s/]+$/i.test(pinned)) return pinned;
  const headers = req.headers || {};
  const origin = originBaseOf(headers);
  const proto = forwardedProtoOf(headers) || (origin && origin.proto) || (req.socket && req.socket.encrypted ? "https" : "http");
  const host = forwardedHostOf(headers) || (origin && origin.host) || firstCsv(headers.host);
  if (validHost(host)) return `${proto}://${host}`;
  return baseUrlOf(req).replace(/\/+$/, "");
}

function firstCsv(value) {
  return String(value || "").split(",")[0].trim();
}

function validHost(raw) {
  const host = String(raw || "").trim().replace(/^"|"$/g, "");
  if (!host) return "";
  if (/[\s\x00-\x1f]/.test(host)) return "";
  if (!/^[a-zA-Z0-9.\-:[\]]+$/.test(host)) return "";
  return host;
}

function forwardedPairsOf(headers) {
  const raw = firstCsv(headers.forwarded);
  if (!raw) return [];
  return raw
    .split(";")
    .map((part) => {
      const cut = part.indexOf("=");
      if (cut < 0) return null;
      return [part.slice(0, cut).trim().toLowerCase(), part.slice(cut + 1).trim().replace(/^"|"$/g, "")];
    })
    .filter(Boolean);
}

function forwardedProtoOf(headers) {
  const direct = firstCsv(headers["x-forwarded-proto"]).toLowerCase();
  if (direct === "http" || direct === "https") return direct;
  const found = forwardedPairsOf(headers).find(([key]) => key === "proto");
  if (found && (found[1].toLowerCase() === "http" || found[1].toLowerCase() === "https")) return found[1].toLowerCase();
  for (const name of ["x-forwarded-ssl", "front-end-https"]) {
    if (/^(on|1|true)$/i.test(String(headers[name] || "").trim())) return "https";
  }
  const scheme = firstCsv(headers["x-url-scheme"]).toLowerCase();
  return scheme === "http" || scheme === "https" ? scheme : "";
}

function forwardedHostOf(headers) {
  const direct = validHost(firstCsv(headers["x-forwarded-host"]));
  if (direct) return direct;
  const found = forwardedPairsOf(headers).find(([key]) => key === "host");
  if (found && validHost(found[1])) return validHost(found[1]);
  return validHost(firstCsv(headers["x-original-host"]));
}

function originBaseOf(headers) {
  for (const name of ["origin", "referer"]) {
    const raw = String(headers[name] || "").trim();
    const match = /^(https?):\/\/([^/?#]+)/i.exec(raw);
    if (!match) continue;
    const host = validHost(match[2]);
    if (host) return { proto: match[1].toLowerCase(), host };
  }
  return null;
}

/** 候选分类 = 源 home().class + home().rankings（榜单 tid 同样可直接调 /api/category）。 */
function categoryOptionsOf(src) {
  const options = [];
  const seen = new Set();
  for (const row of src.classes || []) {
    const value = String(row.type_id || "");
    if (!value || seen.has(value)) continue;
    seen.add(value);
    options.push({ title: String(row.type_name || value), value });
  }
  for (const row of src.rankings || []) {
    const value = String(row.id || "");
    if (!value || seen.has(value)) continue;
    seen.add(value);
    options.push({ title: String(row.name || value), value });
  }
  if (!options.length) options.push({ title: "全部", value: "__all__" });
  return options;
}

/** 模块元数据：每个已启用源一个 module，分类与筛选项拍平成 enumeration 参数。 */
function buildMetadata(catalog, base, appVersion) {
  const modules = catalog.map((src) => {
    const categoryOptions = categoryOptionsOf(src);
    const params = [
      { name: "sourceId", title: "源标识", type: "constant", value: src.id },
      {
        name: "categoryId",
        title: "分类",
        type: "enumeration",
        value: categoryOptions[0].value,
        enumOptions: categoryOptions,
        dynamicOptions: {
          functionName: "loadCategoryOptions",
          dependsOn: ["server", "externalServer", "accessCode", "sourceId"],
        },
      },
    ];
    src.filters.forEach((group, index) => {
      const options = [{ title: "全部", value: "__all__" }].concat(
        group.options.map((row) => ({ title: row.name, value: row.value })),
      );
      const param = {
        name: `filter_${index}`,
        title: group.name,
        type: "enumeration",
        value: "__all__",
        enumOptions: options,
      };
      if (group.types && group.types.length) {
        param.belongTo = { paramName: "categoryId", value: group.types };
      }
      params.push(param);
    });
    params.push({ name: "page", title: "页码", type: "page" });
    return {
      id: `source_${src.id}`,
      title: src.name,
      functionName: "loadList",
      cacheDuration: 0,
      editActions: [{ id: "refreshList", title: "刷新片单", functionName: "refreshList" }],
      params,
    };
  });

  modules.push({
    id: "loadResource",
    title: "播放线路",
    functionName: "loadResource",
    type: "stream",
    cacheDuration: 0,
  });

  return {
    id: WIDGET_ID,
    title: "聚合短剧",
    version: appVersion,
    requiredVersion: REQUIRED_VERSION,
    description: `本地短剧平台列表、分类筛选与搜索（${catalog.length} 个源）`,
    author: "drama-hub",
    contentType: "shortDrama",
    continuousPlay: true,
    detailCacheDuration: 300,
    globalParams: [
      {
        name: "server",
        title: "服务地址",
        type: "input",
        value: base,
        placeholders: [{ title: "drama-hub 服务地址", value: base }],
        description: "默认使用导入链接所在地址；更换域名或反代后可在这里覆盖。",
      },
      {
        name: "externalServer",
        title: "外网服务地址",
        type: "input",
        value: "",
        placeholders: [{ title: "可选：内网连不上时回退使用", value: "" }],
        description: "可选。外网访问（如 5G）时填写，内网地址不可达会自动回退到这里。",
      },
      {
        name: "accessCode",
        title: "私密区访问码",
        type: "input",
        value: "",
        placeholders: [{ title: "可选：访问私密源时填写", value: "" }],
        description: "仅访问私密区源时需要，对应服务端的 PRIVATE_ACCESS_CODE。",
      },
    ],
    modules,
    search: {
      id: "search",
      title: "搜索短剧",
      functionName: "search",
      params: [
        { name: "keyword", title: "关键词", type: "input" },
        { name: "page", title: "页码", type: "page" },
      ],
    },
  };
}

/** 运行期要内嵌进 JS 的轻量目录：只保留筛选项到 f_<key> 的映射与分类作用域。 */
function runtimeCatalog(catalog) {
  return catalog.map((src) => ({
    id: src.id,
    name: src.name,
    filters: src.filters.map((group, index) => ({
      key: group.key,
      param: `filter_${index}`,
      types: group.types || [],
    })),
  }));
}

function renderWidget(meta, catalog, base) {
  return TEMPLATE.replace("__META__", () => JSON.stringify(meta))
    .replace("__CATALOG__", () => JSON.stringify(catalog))
    .replace("__BASE__", () => JSON.stringify(base));
}

const TEMPLATE = String.raw`var WidgetMetadata = __META__;
var DRAMA_CATALOG = __CATALOG__;
var DRAMA_SERVER = __BASE__;

function dhReadParam(params, name) {
  if (params && Object.prototype.hasOwnProperty.call(params, name) && params[name] != null) return params[name];
  var group = params && (params.globalParams || params.globals);
  if (Array.isArray(group)) {
    for (var i = 0; i < group.length; i++) {
      if (group[i] && group[i].name === name && group[i].value != null) return group[i].value;
    }
  } else if (group && typeof group === "object" && group[name] != null) {
    return group[name];
  }
  try {
    if (typeof Widget !== "undefined" && Widget.storage && typeof Widget.storage.get === "function") {
      var stored = Widget.storage.get("dramahub." + name);
      if (stored != null) return stored;
    }
  } catch (e) {}
  return null;
}

function dhCleanBase(raw) {
  var text = String(raw == null ? "" : raw).trim();
  while (text.length > 1 && text.charAt(text.length - 1) === "/") text = text.slice(0, -1);
  if (text && !/^https?:\/\//i.test(text)) text = "http://" + text;
  return text;
}

function dhCfg(params) {
  var raw = dhCleanBase(dhReadParam(params, "server")) || DRAMA_SERVER;
  var fallback = dhCleanBase(dhReadParam(params, "externalServer"));
  if (fallback === raw) fallback = "";
  var code = String(dhReadParam(params, "accessCode") || "").trim();
  try {
    if (typeof Widget !== "undefined" && Widget.storage && typeof Widget.storage.set === "function") {
      if (raw) Widget.storage.set("dramahub.server", raw);
      if (fallback) Widget.storage.set("dramahub.externalServer", fallback);
      if (code) Widget.storage.set("dramahub.accessCode", code);
    }
  } catch (e) {}
  return { server: raw, fallback: fallback, code: code };
}

async function dhGetOnce(cfg, base, path) {
  var headers = {};
  if (cfg.code) headers["x-access-code"] = cfg.code;
  var res;
  try {
    res = await Widget.http.get(base + path, { headers: headers });
  } catch (err) {
    var network = new Error((err && err.message) || "短剧服务网络请求失败");
    network.status = Number((err && (err.status || err.statusCode)) || 0);
    throw network;
  }
  var data = res && res.data != null ? res.data : null;
  if (typeof data === "string") {
    try { data = JSON.parse(data); } catch (e) {}
  }
  var status = Number((res && (res.statusCode || res.status)) || 0);
  if (status && (status < 200 || status >= 300)) {
    var httpErr = new Error((data && (data.error || data.message)) || ("HTTP " + status));
    httpErr.status = status;
    throw httpErr;
  }
  if (data && typeof data === "object" && !Array.isArray(data) && data.error) {
    var apiErr = new Error(String(data.error));
    apiErr.status = status || 400;
    throw apiErr;
  }
  if (data == null) {
    var emptyErr = new Error("短剧服务返回为空");
    emptyErr.status = 502;
    throw emptyErr;
  }
  return data;
}

async function dhGet(cfg, path) {
  try {
    return await dhGetOnce(cfg, cfg.server, path);
  } catch (err) {
    // 内网地址不可达（网络层错误）时回退外网地址；HTTP 业务错误不切换，避免掩盖鉴权/参数问题。
    var status = Number(err && err.status) || 0;
    if (!status && cfg.fallback && cfg.fallback !== cfg.server) {
      return await dhGetOnce(cfg, cfg.fallback, path);
    }
    throw err;
  }
}

function dhFindSource(id) {
  for (var i = 0; i < DRAMA_CATALOG.length; i++) {
    if (String(DRAMA_CATALOG[i].id) === String(id)) return DRAMA_CATALOG[i];
  }
  return null;
}

function dhFindModule(sourceId) {
  var modules = (WidgetMetadata && WidgetMetadata.modules) || [];
  for (var i = 0; i < modules.length; i++) {
    var params = modules[i] && modules[i].params;
    if (!params || !params.length) continue;
    if (params[0].name === "sourceId" && params[0].type === "constant" && String(params[0].value) === String(sourceId)) {
      return modules[i];
    }
  }
  return null;
}

function dhDefaultCategory(sourceId) {
  var mod = dhFindModule(sourceId);
  var params = (mod && mod.params) || [];
  for (var i = 0; i < params.length; i++) {
    if (params[i].name === "categoryId") return String(params[i].value || "__all__");
  }
  return "__all__";
}

function dhEncode(payload) {
  return "dh:" + encodeURIComponent(JSON.stringify(payload));
}

function dhDecode(raw) {
  var text = String(raw == null ? "" : raw);
  if (text.indexOf("dh:") !== 0) return null;
  try {
    var data = JSON.parse(decodeURIComponent(text.slice(3)));
    return data && typeof data === "object" ? data : null;
  } catch (e) {
    return null;
  }
}

function dhStripPrefix(source, id) {
  var text = String(id == null ? "" : id);
  var prefix = String(source) + ":";
  return text.indexOf(prefix) === 0 ? text.slice(prefix.length) : text;
}

function dhCover(cfg, raw) {
  var cover = String(raw == null ? "" : raw).trim();
  if (!cover) return "";
  if (cover.indexOf("//") === 0) {
    return (String((cfg && cfg.server) || "").indexOf("https:") === 0 ? "https:" : "http:") + cover;
  }
  if (cover.charAt(0) === "/") return String((cfg && cfg.server) || "") + cover;
  return cover;
}

function dhToItem(cfg, src, item) {
  var name = String((item && item.name) || "");
  var rawId = dhStripPrefix(src.id, item && item.id);
  var cover = dhCover(cfg, item && item.pic);
  var remarks = String((item && item.remarks) || "");
  var link = dhEncode({
    s: src.id,
    v: String((item && item.id) || (src.id + ":" + rawId)),
    n: name,
    c: cover,
    r: remarks
  });
  var desc = [src.name, remarks].filter(Boolean).join(" · ");
  var out = {
    id: link,
    type: "url",
    mediaType: "tv",
    title: name || rawId,
    subtitle: remarks,
    description: desc,
    genreTitle: src.name,
    link: link
  };
  if (cover) {
    out.posterPath = cover;
    out.backdropPath = cover;
    out.coverUrl = cover;
  }
  return out;
}

function dhFilterQuery(src, params, category) {
  var query = "";
  for (var i = 0; i < src.filters.length; i++) {
    var filter = src.filters[i];
    if (filter.types && filter.types.length && category !== "__all__" && filter.types.indexOf(category) < 0) continue;
    var value = params && params[filter.param] != null ? String(params[filter.param]).trim() : "";
    if (!value || value === "__all__") continue;
    query += "&f_" + encodeURIComponent(filter.key) + "@" + i + "=" + encodeURIComponent(value);
  }
  return query;
}

async function loadCategoryOptions(params) {
  params = params || {};
  var sourceId = String(dhReadParam(params, "sourceId") || "").trim();
  if (!sourceId) return [];
  var cfg = dhCfg(params);
  try {
    var data = await dhGet(cfg, "/api/home?source=" + encodeURIComponent(sourceId));
    var entry = data && Array.isArray(data.sources) ? data.sources[0] : null;
    var home = entry && entry.home;
    var rows = [];
    var seen = {};
    var classes = home && Array.isArray(home.class) ? home.class : [];
    var rankings = home && Array.isArray(home.rankings) ? home.rankings : [];
    for (var ci = 0; ci < classes.length; ci++) {
      var cid = String(classes[ci].type_id || "");
      if (!cid || seen[cid]) continue;
      seen[cid] = true;
      rows.push({ title: String(classes[ci].type_name || cid), value: cid });
    }
    for (var ri = 0; ri < rankings.length; ri++) {
      var rid = String(rankings[ri].id || "");
      if (!rid || seen[rid]) continue;
      seen[rid] = true;
      rows.push({ title: String(rankings[ri].name || rid), value: rid });
    }
    if (!rows.length) return [{ title: "全部", value: "__all__" }];
    return rows;
  } catch (e) {
    var mod = dhFindModule(sourceId);
    var category = null;
    var list = (mod && mod.params) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === "categoryId") {
        category = list[i];
        break;
      }
    }
    return (category && category.enumOptions) || [];
  }
}

async function loadList(params) {
  params = params || {};
  var sourceId = String(dhReadParam(params, "sourceId") || "").trim();
  var src = dhFindSource(sourceId);
  if (!src) throw new Error("未知的短剧源：" + sourceId);
  var cfg = dhCfg(params);
  var category = dhReadParam(params, "categoryId");
  category = category == null || String(category).trim() === "" ? dhDefaultCategory(src.id) : String(category).trim();
  var page = Math.max(1, Number(dhReadParam(params, "page") || 1) || 1);
  var query =
    "?source=" + encodeURIComponent(src.id) +
    "&tid=" + encodeURIComponent(category === "__all__" ? "" : category) +
    "&page=" + encodeURIComponent(page) +
    dhFilterQuery(src, params, category);
  var data = await dhGet(cfg, "/api/category" + query);
  if (!data || !Array.isArray(data.items)) throw new Error("分类列表返回异常");
  return data.items.map(function (item) {
    return dhToItem(cfg, src, item);
  });
}

async function loadDetail(input) {
  var raw = typeof input === "string"
    ? input
    : String((input && (input.link || input.id || input.videoUrl || input.url)) || "");
  var info = dhDecode(raw);
  if (!info || !info.s) throw new Error("无法识别的短剧链接，请从片单重新打开");
  var cfg = dhCfg(typeof input === "object" ? input : {});
  var sourceId = String(info.s);
  var videoId = String(info.v || "");
  if (!videoId) throw new Error("短剧链接缺少影片标识");
  var data = await dhGet(
    cfg,
    "/api/detail?source=" + encodeURIComponent(sourceId) + "&id=" + encodeURIComponent(videoId)
  );
  if (!data || !data.id) return null;
  var src = dhFindSource(sourceId) || { id: sourceId, name: sourceId };
  var cover = dhCover(cfg, data.pic || info.c || "");
  var title = String(data.name || info.n || "");
  var flag = String(data.flag || "");
  var episodes = Array.isArray(data.episodes) ? data.episodes : [];
  var episodeItems = episodes.map(function (ep, index) {
    var link = dhEncode({
      s: sourceId,
      v: String(data.id),
      f: flag,
      e: String(ep.id == null ? "" : ep.id),
      n: String(ep.name || ""),
      c: cover,
      t: title
    });
    var item = {
      id: link,
      type: "url",
      mediaType: "tv",
      title: String(ep.name || ("第" + (index + 1) + "集")),
      episode: index + 1,
      season: 1,
      playerType: "app",
      link: link
    };
    if (cover) {
      item.posterPath = cover;
      item.backdropPath = cover;
      item.coverUrl = cover;
    }
    return item;
  });
  var detailLink = dhEncode({ s: sourceId, v: String(data.id), n: title, c: cover, r: String(data.remarks || "") });
  var detail = {
    id: detailLink,
    type: "url",
    mediaType: "tv",
    title: title || "未命名短剧",
    description: String(data.desc || info.r || data.remarks || ""),
    genreTitle: src.name,
    playerType: "app",
    link: detailLink,
    episodeItems: episodeItems
  };
  if (cover) {
    detail.posterPath = cover;
    detail.backdropPath = cover;
    detail.coverUrl = cover;
  }
  return detail;
}

async function loadResource(params) {
  params = params || {};
  var raw = String(params.link || params.videoUrl || params.id || params.url || "");
  var info = dhDecode(raw);
  if (!info || !info.s) return [];
  var cfg = dhCfg(params);
  var sourceId = String(info.s);
  var flag = String(info.f || "");
  var episodeId = String(info.e || "");
  if (!episodeId) {
    var detail = await dhGet(
      cfg,
      "/api/detail?source=" + encodeURIComponent(sourceId) + "&id=" + encodeURIComponent(String(info.v || ""))
    );
    flag = String((detail && detail.flag) || "");
    var episodes = (detail && Array.isArray(detail.episodes) && detail.episodes) || [];
    if (!episodes.length) return [];
    episodeId = String(episodes[0].id == null ? "" : episodes[0].id);
  }
  if (!episodeId) return [];
  var data = await dhGet(
    cfg,
    "/api/play?source=" + encodeURIComponent(sourceId) +
      "&flag=" + encodeURIComponent(flag) +
      "&id=" + encodeURIComponent(episodeId)
  );
  if (!data || !/^https?:\/\//i.test(String(data.url || ""))) throw new Error("源没有返回可播放地址");
  var src = dhFindSource(sourceId) || { id: sourceId, name: sourceId };
  var label = String(src.name || sourceId);
  var parts = [label];
  if (info.t) parts.push(String(info.t));
  if (info.n) parts.push(String(info.n));
  return [
    {
      name: parts.join(" · "),
      url: String(data.url),
      description: "drama-hub 代理播放" + (data.quality ? " · " + data.quality : ""),
      playerType: "app",
      customHeaders: { "X-Forward-Skip-Redirect-Probe": "1" }
    }
  ];
}

async function search(params) {
  params = params || {};
  var cfg = dhCfg(params);
  var keyword = String(params.keyword || "").trim();
  if (!keyword) return [];
  var page = Math.max(1, Number(params.page || 1) || 1);
  var jobs = DRAMA_CATALOG.map(function (src) {
    return dhGet(
      cfg,
      "/api/search?source=" + encodeURIComponent(src.id) +
        "&wd=" + encodeURIComponent(keyword) +
        "&page=" + encodeURIComponent(page)
    )
      .then(function (data) {
        var items = data && Array.isArray(data.items) ? data.items : [];
        return items.map(function (item) {
          return dhToItem(cfg, src, item);
        });
      })
      .catch(function () {
        return [];
      });
  });
  var groups = await Promise.all(jobs);
  var seen = {};
  var out = [];
  for (var gi = 0; gi < groups.length; gi++) {
    for (var ii = 0; ii < groups[gi].length; ii++) {
      var item = groups[gi][ii];
      if (seen[item.id]) continue;
      seen[item.id] = true;
      out.push(item);
    }
  }
  return out;
}

function refreshList() {
  return { refresh: true };
}
`;

/* 聚合短剧 · 前端壳（无框架，零构建）
 *
 * 视图：browse（浏览）/ history（历史）/ favorites（收藏）/ settings（设置）/ manage（源管理）
 * 设置：服务端持久化（/api/settings），主题与密度落到 <html data-theme data-density>。
 * 历史与收藏：只存本地 localStorage，不上报服务端。
 */

const HISTORY_KEY = "dh_history";
const FAV_KEY = "dh_favs";
const ROUTE_KEY = "dh_routes";
const HISTORY_MAX = 60;
// 播放地址缓存：/api/play 签发的令牌有 10 分钟有效期，这里只复用 4 分钟内的结果。
const PLAY_CACHE_TTL = 4 * 60 * 1000;
const PLAY_CACHE_MAX = 20;

const state = {
  tier: "serious",
  sources: [],
  activeSource: null,
  classes: [],
  activeTid: "",
  rankings: [],
  activeRank: "",
  filters: [],
  filterValues: {},
  // 每站点两页：shelf（榜单货架）/ filter（分类 + 筛选）
  browseTab: "shelf",
  shelfRows: [],
  shelfSource: null,
  shelfLoading: false,
  items: [],
  page: 1,
  hasMore: false,
  loading: false,
  searchWord: "",
  // 聚合搜索：按源分组的结果（后端 /api/search?source=all）
  searchGroups: [],
  view: "browse",
  // 设置二级页：空串显示设置入口列表，否则显示对应设置分区。
  settingsSection: "",
  // 源管理里改动过源列表/排序/隐藏后置位，回到浏览页时重新拉源与首页。
  browseStale: false,
  accessCode: localStorage.getItem("dh_access") || "",
  settings: {
    playback: {
      autoNext: true,
      rememberProgress: true,
      resumeThresholdSec: 10,
      muteOnStartup: false,
      volume: 1,
      rate: 1,
      playbackFallback: true,
      adFilter: true,
      prefetch: true,
      prefetchCount: 24,
    },
    ui: { theme: "auto", density: "comfortable", showRemarks: true },
    network: {
      segConcurrency: 3,
      imageCacheMB: 64,
      segmentCacheMB: 128,
      segmentCacheTTLMin: 30,
    },
    proxy: { url: "", enabled: true },
    sources: { order: [], hidden: [], repo: "" },
  },
};

const app = document.getElementById("app");
const detailOverlay = document.getElementById("detailOverlay");
const playerOverlay = document.getElementById("playerOverlay");
const toastEl = document.getElementById("toast");
const tabbar = document.getElementById("tabbar");
const searchInput = document.getElementById("searchInput");
const searchClear = document.getElementById("searchClear");
let hls = null;
// 播放器代次：每次打开/切集加一，异步回调里比对，防止旧请求写进新播放器。
let playerGen = 0;
let playerTimer = null;
const playCache = new Map();
// 手动选择的清晰度（空串=自动，高码率优先逐档降级）。只对本地解密流生效。
let playTier = "";
// 当前播放器的媒体释放回调：切集/关闭时暂停并销毁旧 video，同时落最后一次进度。
let releasePlayerMedia = null;

/* ---------------- 基础 ---------------- */

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.accessCode) headers["x-access-code"] = state.accessCode;
  if (options.body) headers["content-type"] = "application/json";
  const res = await fetch("/api" + path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    const code = window.prompt("私密区访问码");
    if (code) {
      state.accessCode = code;
      localStorage.setItem("dh_access", code);
      return api(path, options);
    }
  }
  if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
  return data;
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

// 片源图标地址写在源脚本 meta.icon 里（GitHub raw），后端 /api/brand 拉取并本地缓存。
function brandLogo(id, cls, icon) {
  const key = String(id || "");
  if (!icon) return null;
  let hash = 0;
  const text = String(icon);
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  const img = el("img", cls || "brand-logo");
  img.src = "/api/brand?id=" + encodeURIComponent(key) + "&v=" + (hash >>> 0).toString(36);
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  let fallback = false;
  img.onerror = () => {
    if (!fallback) {
      fallback = true;
      img.src = "/brand/drama/" + encodeURIComponent(key) + ".png";
      return;
    }
    img.remove();
  };
  return img;
}

const ICONS = {
  play: '<path d="M9 7.5v9l7.5-4.5z"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  volume: '<path d="M5 10v4h3l4 3V7L8 10z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/>',
  speed: '<path d="M12 13.5 16 9"/><path d="M4.5 17a8.5 8.5 0 1 1 15 0"/>',
  shield: '<path d="M12 4.5 5.5 7v5c0 3.4 2.6 6.4 6.5 7.5 3.9-1.1 6.5-4.1 6.5-7.5V7z"/>',
  bolt: '<path d="M13 4 7 13h4l-1 7 6-9h-4z"/>',
  palette: '<circle cx="12" cy="12" r="7.5"/><circle cx="9.5" cy="10" r="1"/><circle cx="14.5" cy="10" r="1"/><circle cx="12" cy="15" r="1"/>',
  layout: '<path d="M4.5 6.5h15M4.5 12h15M4.5 17.5h9"/>',
  text: '<path d="M6 7h12M12 7v10M9 17h6"/>',
  network: '<circle cx="12" cy="12" r="2.4"/><path d="M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10"/>',
  database: '<ellipse cx="12" cy="7" rx="6.5" ry="2.6"/><path d="M5.5 7v10c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6V7"/>',
  trash: '<path d="M5.5 7.5h13M9.5 7.5V5.5h5v2M7 7.5l.8 11h8.4l.8-11"/>',
  key: '<circle cx="9" cy="12" r="3.2"/><path d="M12.2 12H20M17 12v3M14.5 12v2.4"/>',
  server: '<rect x="4.5" y="5" width="15" height="5.5" rx="1.5"/><rect x="4.5" y="13.5" width="15" height="5.5" rx="1.5"/><path d="M8 7.7h.01M8 16.2h.01"/>',
  info: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5M12 8.2h.01"/>',
  check: '<path d="M5.5 12.5 10 17l8.5-9"/>',
  star: '<path d="M12 4.8l2.3 4.7 5.2.8-3.8 3.7.9 5.2-4.6-2.4-4.6 2.4.9-5.2L4.5 10.3l5.2-.8z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
};

function svgIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ico");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICONS[name] || "";
  return svg;
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toastEl.classList.add("hidden"), 2600);
}

// 非 HTTPS 局域网访问时 navigator.clipboard 不可用，退回到 textarea 选中复制。
async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到下面的兜底路径 */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function show(node) {
  node.classList.remove("hidden");
}
function hide(node) {
  node.classList.add("hidden");
}

function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 隐私模式配额满时静默 */
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

/* ---------------- 主题 ---------------- */

function resolveTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme() {
  const resolved = resolveTheme(state.settings.ui.theme);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.density = state.settings.ui.density;
  const meta = document.getElementById("themeColor");
  if (meta) meta.setAttribute("content", resolved === "light" ? "#eceef3" : "#0e0e12");
}

window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => {
  if (state.settings.ui.theme === "auto") applyTheme();
});

/* ---------------- 设置读写 ---------------- */

async function loadSettings() {
  try {
    const data = await api("/settings");
    if (data && data.settings) state.settings = data.settings;
  } catch {
    /* 服务端不可用时用内置默认值，不阻塞浏览 */
  }
  applyTheme();
}

function saveSettings(group, patch) {
  const bucket = state.settings[group] || {};
  Object.assign(bucket, patch);
  if (group === "ui") applyTheme();
  api("/settings", { method: "PATCH", body: JSON.stringify({ [group]: patch }) }).catch((error) => {
    toast("设置保存失败：" + error.message);
  });
}

/* ---------------- 视图切换 ---------------- */

function setView(view) {
  state.view = view;
  for (const btn of tabbar.querySelectorAll("button[data-view]")) {
    btn.classList.toggle("active", btn.dataset.view === view);
  }
  if (view === "browse") {
    if (state.browseStale) {
      state.browseStale = false;
      loadSources()
        .then(() => loadHome())
        .catch((error) => {
          toast(error.message);
          renderBrowse();
        });
      return;
    }
    return renderBrowse();
  }
  if (view === "history") return renderHistory();
  if (view === "favorites") return renderFavorites();
  if (view === "settings") {
    state.settingsSection = "";
    return renderSettings();
  }
  if (view === "manage") return renderManage();
}

/* ---------------- 浏览 ---------------- */

async function loadSources() {
  const data = await api("/sources");
  const hidden = new Set(state.settings.sources.hidden || []);
  const order = state.settings.sources.order || [];
  const rows = (data.sources || []).filter(
    (row) => row.tier === state.tier && row.enabled && !hidden.has(row.id),
  );
  const rank = (id) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + 1 : i;
  };
  rows.sort((a, b) => rank(a.id) - rank(b.id));
  state.sources = rows;
  if (!state.sources.some((row) => row.id === state.activeSource)) {
    state.activeSource = state.sources.length ? state.sources[0].id : null;
  }
}

async function loadHome() {
  state.classes = [];
  state.rankings = [];
  state.filters = [];
  state.filterValues = {};
  state.activeRank = "";
  state.items = [];
  state.page = 1;
  state.hasMore = false;
  state.searchWord = "";
  state.searchGroups = [];
  if (searchClear) searchClear.classList.add("hidden");
  if (!state.activeSource) {
    renderBrowse();
    return;
  }
  const data = await api(
    `/home?tier=${encodeURIComponent(state.tier)}&source=${encodeURIComponent(state.activeSource)}`,
  );
  const home = (data.sources && data.sources[0] && data.sources[0].home) || {};
  state.classes = Array.isArray(home.class) ? home.class : [];
  state.rankings = Array.isArray(home.rankings) ? home.rankings : [];
  state.filters = Array.isArray(home.filters) ? home.filters : [];
  state.filters.forEach((group, index) => {
    state.filterValues[filterSlot(index)] = "";
  });
  state.activeTid = state.classes.length ? state.classes[0].type_id : "";
  state.shelfRows = [];
  state.shelfSource = null;
  renderBrowse();
  if (state.browseTab === "shelf") await loadShelf();
  else if (state.activeTid) await loadCategory(1);
}

// 榜单货架：每个榜单拉首页 12 条；榜单不足 3 个时用分类补货架。
const SHELF_SIZE = 12;
const SHELF_MIN_ROWS = 3;

async function loadShelf() {
  if (!state.activeSource || state.shelfLoading) return;
  const source = state.activeSource;
  const rows = state.rankings.slice();
  if (rows.length < SHELF_MIN_ROWS) {
    for (const row of state.classes) {
      if (rows.length >= SHELF_MIN_ROWS) break;
      if (rows.some((item) => item.id === row.type_id)) continue;
      rows.push({ id: row.type_id, name: row.type_name });
    }
  }
  if (!rows.length) {
    state.shelfRows = [];
    state.shelfSource = source;
    renderBrowse();
    return;
  }
  state.shelfLoading = true;
  state.shelfRows = [];
  renderBrowse();
  try {
    const results = await Promise.all(
      rows.map(async (row) => {
        try {
          const data = await api(
            `/category?source=${encodeURIComponent(source)}` +
              `&tid=${encodeURIComponent(row.id)}&page=1`,
          );
          return { id: row.id, name: row.name, items: (data.items || []).slice(0, SHELF_SIZE) };
        } catch (error) {
          return { id: row.id, name: row.name, items: [] };
        }
      }),
    );
    if (source !== state.activeSource) return;
    state.shelfRows = results.filter((row) => row.items.length > 0);
    state.shelfSource = source;
  } catch (error) {
    toast(error.message);
  } finally {
    state.shelfLoading = false;
    renderBrowse();
  }
}

// 筛选条件统一走 f_<key>@<slot>=<value>。
// 七猫 4 组、西饭 5 组共用同一个上游参数名，按维度槽位独立存值、独立高亮，
// 后端 parseFilter 剥掉 @slot 后按 key 归并，同一 key 只保留最后一个值。
function filterSlot(index) {
  return String(index);
}

// 维度可用 group.types 声明只属于哪些分类；没声明就是全分类通用。
function filterVisible(group) {
  const types = group && group.types;
  if (!Array.isArray(types) || !types.length) return true;
  return types.indexOf(state.activeTid) >= 0;
}

// 只返回当前分类下可用的维度，槽位仍用原始下标，切分类后能记住各自的选择。
function visibleFilters() {
  const rows = [];
  state.filters.forEach((group, index) => {
    if (filterVisible(group)) rows.push({ group, index });
  });
  return rows;
}

function filterQuery() {
  const parts = [];
  for (const row of visibleFilters()) {
    const slot = filterSlot(row.index);
    const value = state.filterValues[slot];
    if (!value) continue;
    parts.push(
      `&f_${encodeURIComponent(row.group.key)}@${encodeURIComponent(slot)}=${encodeURIComponent(value)}`,
    );
  }
  return parts.join("");
}

// 每个维度独立选中 / 清除，不再互相清空。
function pickFilter(index, value) {
  state.filterValues[filterSlot(index)] = value;
  loadCategory(1);
}

// 同名 key 多维度同时有值时，后端只保留最后一个，这里回显实际生效的维度。
function conflictNote() {
  const byKey = {};
  for (const row of visibleFilters()) {
    if (!state.filterValues[filterSlot(row.index)]) continue;
    (byKey[row.group.key] = byKey[row.group.key] || []).push(row.group.name);
  }
  for (const key of Object.keys(byKey)) {
    if (byKey[key].length > 1) {
      return `同名参数只生效一个：「${byKey[key][byKey[key].length - 1]}」优先，其余维度仅高亮不叠加`;
    }
  }
  return "";
}

async function loadCategory(page) {
  if (!state.activeSource || !state.activeTid || state.loading) return;
  state.loading = true;
  renderBrowse();
  try {
    const data = await api(
      `/category?source=${encodeURIComponent(state.activeSource)}` +
        `&tid=${encodeURIComponent(state.activeTid)}&page=${page}${filterQuery()}`,
    );
    state.items = page === 1 ? data.items : state.items.concat(data.items);
    state.page = page;
    state.hasMore = Boolean(data.hasMore);
  } catch (error) {
    toast(error.message);
  } finally {
    state.loading = false;
    renderBrowse();
  }
}

async function loadSearch(page) {
  if (!state.searchWord || state.loading) return;
  state.loading = true;
  renderBrowse();
  try {
    // 正经区走聚合搜索：一次问所有启用的源，按源分组返回。
    // 私密区仍按单源搜，避免把私密结果混进公开页。
    if (state.tier === "serious") {
      const data = await api(
        `/search?source=all&tier=serious` +
          `&wd=${encodeURIComponent(state.searchWord)}&page=${page}`,
      );
      mergeSearchGroups(page, data);
      state.items = [];
      state.page = page;
      state.hasMore = false;
      if (data.errors && data.errors.length) toast(data.errors.length + " 个源搜索失败");
    } else {
      if (!state.activeSource) return;
      const data = await api(
        `/search?source=${encodeURIComponent(state.activeSource)}` +
          `&wd=${encodeURIComponent(state.searchWord)}&page=${page}`,
      );
      state.searchGroups = [];
      state.items = page === 1 ? data.items : state.items.concat(data.items);
      state.page = page;
      state.hasMore = Boolean(data.hasMore);
    }
  } catch (error) {
    toast(error.message);
  } finally {
    state.loading = false;
    renderBrowse();
  }
}

// 聚合搜索分页合并：第 2 页起把各源新条目拼到已有分组上；
// 本页没返回条目的源（且不在 errors 里）说明后面没有更多了。
function mergeSearchGroups(page, data) {
  const incoming = (Array.isArray(data.groups) ? data.groups : []).map((group) => ({
    ...group,
    items: Array.isArray(group.items) ? group.items : [],
  }));
  if (page === 1) {
    state.searchGroups = incoming;
    return;
  }
  const previous = new Map(state.searchGroups.map((group) => [group.source, group]));
  const errorIds = new Set((data.errors || []).map((row) => row.id));
  const merged = [];
  const seen = new Set();
  for (const group of incoming) {
    seen.add(group.source);
    const old = previous.get(group.source);
    if (old) {
      old.items = old.items.concat(group.items);
      old.page = group.page;
      old.hasMore = Boolean(group.hasMore);
      merged.push(old);
    } else {
      merged.push(group);
    }
  }
  for (const group of state.searchGroups) {
    if (seen.has(group.source)) continue;
    if (!errorIds.has(group.source)) group.hasMore = false;
    merged.push(group);
  }
  state.searchGroups = merged;
}

// 聚合搜索结果：每个来源一组，组内海报网格。
function renderSearchGroups() {
  if (state.loading && state.searchGroups.length === 0) {
    const grid = el("div", "grid");
    for (let i = 0; i < 12; i++) grid.append(el("div", "skeleton tall"));
    app.append(grid);
    return;
  }
  if (state.searchGroups.length === 0) {
    app.append(el("div", "hint", "没搜到相关片名"));
    return;
  }
  for (const group of state.searchGroups) {
    const sec = el("section", "shelf search-group");
    const head = el("div", "shelf-head");
    const title = el("h3", "shelf-title");
    const logo = brandLogo(group.source, "brand-logo", group.icon);
    if (logo) title.append(logo);
    title.append(el("span", "name", group.name));
    head.append(title);
    head.append(el("span", "search-count", group.items.length + " 条"));
    sec.append(head);
    const grid = el("div", "grid");
    for (const item of group.items) grid.append(posterCard(item));
    sec.append(grid);
    app.append(sec);
  }
  if (state.loading) {
    app.append(el("div", "hint", "加载中…"));
  } else if (state.searchGroups.some((group) => group.hasMore)) {
    const more = el("button", "more", "加载更多");
    more.onclick = () => loadSearch(state.page + 1);
    app.append(more);
  }
}

function posterCard(item) {
  const card = el("article", "card");
  const pic = el("div", "pic");
  if (item.pic) {
    const img = el("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = item.name;
    img.onload = () => img.classList.add("loaded");
    img.onerror = () => img.classList.add("loaded");
    img.src = item.pic;
    pic.append(img);
  }
  const meta = el("div", "meta");
  meta.append(el("div", "name", item.name));
  if (state.settings.ui.showRemarks && item.remarks) meta.append(el("div", "remarks", item.remarks));
  card.append(pic, meta);
  card.onclick = () => openDetail(item);
  return card;
}

// 筛选面板：类型 / 题材维度同处一个卡片，不折叠、不弹层。
function filterDim(label, chips) {
  const row = el("div", "filter-dim");
  row.append(el("span", "filter-name", label), chips);
  return row;
}

function renderFilterPanel(navRows) {
  const box = el("div", "filter-panel");

  if (navRows.length) {
    const chips = el("div", "chips filter-chips");
    for (const row of navRows) {
      const chip = el(
        "button",
        "chip" + (row.type_id === state.activeTid ? " active" : ""),
        row.type_name,
      );
      chip.onclick = () => {
        if (row.type_id === state.activeTid) return;
        state.activeRank = "";
        state.activeTid = row.type_id;
        loadCategory(1);
      };
      chips.append(chip);
    }
    box.append(filterDim("类型", chips));
  }

  // 同名 key 的多个维度（七猫 4 组 tag_id、西饭 5 组 category）上游只吃一个值，
  // 同时选中时明确告知实际生效的是哪一个，避免误以为能叠加。
  const note = conflictNote();
  if (note) box.append(el("div", "filter-note", note));

  for (const row of visibleFilters()) {
    const group = row.group;
    const index = row.index;
    const chips = el("div", "chips filter-chips");
    const current = state.filterValues[filterSlot(index)];
    const all = el("button", "chip" + (current ? "" : " active"), "全部");
    all.onclick = () => {
      if (!current) return;
      pickFilter(index, "");
    };
    chips.append(all);
    for (const option of group.options) {
      const active = current === option.value;
      const chip = el("button", "chip" + (active ? " active" : ""), option.name);
      chip.onclick = () => {
        if (active) return;
        pickFilter(index, option.value);
      };
      chips.append(chip);
    }
    box.append(filterDim(group.name, chips));
  }

  return box;
}

// 一个源都没有时的空态：直接给导入入口，不让用户对着空白页找设置。
function renderEmptySources() {
  const box = el("div", "empty-state");
  box.append(el("div", "empty-title", "还没有可用的源"));
  const add = el("button", "primary", "＋ 添加源");
  add.onclick = openAddSource;
  box.append(add);
  app.append(box);
}

function renderBrowse() {
  app.innerHTML = "";

  if (state.sources.length === 0) {
    renderEmptySources();
    return;
  }

  const sourceBar = el("div", "chips");
  for (const row of state.sources) {
    const chip = el("button", "chip source-chip" + (row.id === state.activeSource ? " active" : ""));
    const logo = brandLogo(row.id, "brand-logo", row.icon);
    if (logo) chip.append(logo);
    chip.append(el("span", "name", row.name));
    chip.onclick = async () => {
      if (row.id === state.activeSource) return;
      state.activeSource = row.id;
      await loadHome();
    };
    sourceBar.append(chip);
  }
  app.append(sourceBar);

  if (state.searchWord) {
    const bar = el("div", "chips sub");
    const tag = el("button", "chip active", "搜索：" + state.searchWord);
    tag.onclick = () => {
      searchInput.value = "";
      if (searchClear) searchClear.classList.add("hidden");
      loadHome();
    };
    bar.append(tag);
    app.append(bar);
    if (state.tier === "serious") renderSearchGroups();
    else renderItemGrid();
    return;
  }

  if (!state.activeSource) {
    app.append(el("div", "hint", "这个区还没有启用的源"));
    return;
  }

  const bar = el("div", "browse-bar");
  const seg = el("div", "segmented");
  for (const [key, label] of [
    ["shelf", "榜单"],
    ["filter", "筛选"],
  ]) {
    const button = el("button", key === state.browseTab ? "active" : "", label);
    button.onclick = () => switchBrowseTab(key);
    seg.append(button);
  }
  bar.append(seg);
  app.append(bar);

  if (state.browseTab === "shelf") renderShelfPage();
  else renderFilterPage();
}

function switchBrowseTab(tab) {
  if (state.browseTab === tab) return;
  state.browseTab = tab;
  renderBrowse();
  if (tab === "shelf" && state.shelfSource !== state.activeSource) loadShelf();
  if (tab === "filter" && !state.items.length && state.activeTid) loadCategory(1);
}

// 海报网格 + 加载态 / 空态 / 加载更多
function renderItemGrid() {
  const grid = el("div", "grid");
  if (state.loading && state.items.length === 0) {
    for (let i = 0; i < 12; i++) grid.append(el("div", "skeleton tall"));
  } else {
    for (const item of state.items) grid.append(posterCard(item));
  }
  app.append(grid);

  if (state.loading) {
    app.append(el("div", "hint", state.items.length ? "加载中…" : ""));
  } else if (!state.items.length && state.activeSource) {
    app.append(el("div", "hint", state.searchWord ? "没搜到相关片名" : "这个分类暂时没有内容"));
  } else if (state.hasMore) {
    const more = el("button", "more", "加载更多");
    more.onclick = () => (state.searchWord ? loadSearch(state.page + 1) : loadCategory(state.page + 1));
    app.append(more);
  }
}

function renderShelfPage() {
  if (state.shelfLoading && state.shelfRows.length === 0) {
    for (let i = 0; i < 2; i++) {
      const sec = el("section", "shelf");
      const track = el("div", "shelf-track");
      for (let k = 0; k < 6; k++) track.append(el("div", "skeleton tall shelf-skel"));
      sec.append(el("div", "shelf-head"), track);
      app.append(sec);
    }
    return;
  }
  if (state.shelfRows.length === 0) {
    app.append(el("div", "hint", "这个源暂时没有榜单数据"));
    return;
  }
  for (const row of state.shelfRows) {
    const sec = el("section", "shelf");
    const head = el("div", "shelf-head");
    head.append(el("h3", "shelf-title", row.name));
    const more = el("button", "shelf-more", "查看全部");
    more.onclick = () => {
      state.browseTab = "filter";
      state.activeRank = state.rankings.some((rank) => rank.id === row.id) ? row.id : "";
      state.activeTid = row.id;
      for (const key of Object.keys(state.filterValues)) state.filterValues[key] = "";
      state.items = [];
      renderBrowse();
      loadCategory(1);
    };
    head.append(more);
    const track = el("div", "shelf-track");
    for (const item of row.items) track.append(posterCard(item));
    sec.append(head, track);
    app.append(sec);
  }
}

function renderFilterPage() {
  const navRows = state.classes.slice();
  if (state.activeRank && !navRows.some((row) => row.type_id === state.activeRank)) {
    const rank = state.rankings.find((row) => row.id === state.activeRank);
    navRows.unshift({ type_id: state.activeRank, type_name: (rank && rank.name) || "榜单" });
  }

  if (navRows.length || visibleFilters().length) app.append(renderFilterPanel(navRows));

  renderItemGrid();
}


/* ---------------- 历史 / 收藏 ---------------- */

function historyKey(source, epId) {
  return source + "|" + epId;
}

function recordHistory(series, episode, video) {
  if (!state.settings.playback.rememberProgress) return;
  if (!video || !Number.isFinite(video.currentTime) || video.currentTime < 1) return;
  const list = readLocal(HISTORY_KEY, []);
  const key = historyKey(series.source, episode.id);
  const entry = {
    key,
    source: series.source,
    id: series.id,
    name: series.name,
    pic: series.pic || "",
    epId: episode.id,
    epName: episode.name,
    position: Math.round(video.currentTime),
    duration: Number.isFinite(video.duration) ? Math.round(video.duration) : 0,
    at: Date.now(),
  };
  const rest = list.filter((row) => row.key !== key);
  rest.unshift(entry);
  writeLocal(HISTORY_KEY, rest.slice(0, HISTORY_MAX));
}

function findHistory(series, episode) {
  const list = readLocal(HISTORY_KEY, []);
  return list.find((row) => row.key === historyKey(series.source, episode.id)) || null;
}

// 某条线路里最近看过的一集（历史列表按时间倒序，第一个命中的就是最新）。
function latestHistoryFor(series, episodes) {
  const byKey = new Map();
  for (const ep of episodes) byKey.set(historyKey(series.source, ep.id), ep);
  const list = readLocal(HISTORY_KEY, []);
  for (const row of list) {
    const ep = byKey.get(row.key);
    if (ep && Number(row.position) > 0) return { history: row, episode: ep };
  }
  return null;
}

function mediaRow(entry, { progress = false, onDelete } = {}) {
  const row = el("div", "media-row");
  if (entry.pic) {
    const img = el("img", "thumb");
    img.loading = "lazy";
    img.alt = entry.name;
    img.src = entry.pic;
    row.append(img);
  }
  const info = el("div", "info");
  info.append(el("div", "t", entry.name));
  const sub = [];
  if (entry.epName) sub.push(entry.epName);
  if (entry.at) sub.push(new Date(entry.at).toLocaleString("zh-CN", { hour12: false }));
  info.append(el("div", "s", sub.join(" · ")));
  if (progress && entry.duration > 0) {
    const bar = el("div", "progress");
    const fill = el("span");
    fill.style.width = Math.min(100, Math.round((entry.position / entry.duration) * 100)) + "%";
    bar.append(fill);
    info.append(bar);
  }
  row.append(info);
  if (onDelete) {
    const del = el("button", "row-del", "×");
    del.setAttribute("aria-label", "移除");
    del.onclick = (event) => {
      event.stopPropagation();
      onDelete();
    };
    row.append(del);
  }
  row.onclick = () => openDetail(entry);
  return row;
}

function renderHistory() {
  app.innerHTML = "";
  app.append(el("h2", "page-title", "观看历史"));
  const list = readLocal(HISTORY_KEY, []);
  if (!list.length) {
    app.append(el("div", "hint", "还没有观看记录"));
    return;
  }
  const box = el("div", "media-list");
  for (const entry of list) {
    box.append(
      mediaRow(entry, {
        progress: true,
        onDelete: () => {
          writeLocal(
            HISTORY_KEY,
            readLocal(HISTORY_KEY, []).filter((row) => row.key !== entry.key),
          );
          renderHistory();
        },
      }),
    );
  }
  app.append(box);

  const clear = el("button", "more", "清空历史");
  clear.onclick = () => {
    if (!window.confirm("清空全部观看历史？")) return;
    writeLocal(HISTORY_KEY, []);
    renderHistory();
  };
  app.append(clear);
}

function renderFavorites() {
  app.innerHTML = "";
  app.append(el("h2", "page-title", "收藏"));
  const list = readLocal(FAV_KEY, []);
  if (!list.length) {
    app.append(el("div", "hint", "还没有收藏，详情页点「收藏」即可"));
    return;
  }
  const box = el("div", "media-list");
  for (const entry of list) {
    box.append(
      mediaRow(entry, {
        onDelete: () => {
          writeLocal(
            FAV_KEY,
            readLocal(FAV_KEY, []).filter((row) => row.id !== entry.id),
          );
          renderFavorites();
        },
      }),
    );
  }
  app.append(box);
}

function isFavorite(id) {
  return readLocal(FAV_KEY, []).some((row) => row.id === id);
}

function toggleFavorite(series) {
  const list = readLocal(FAV_KEY, []);
  const exists = list.some((row) => row.id === series.id);
  if (exists) {
    writeLocal(FAV_KEY, list.filter((row) => row.id !== series.id));
    return false;
  }
  list.unshift({
    id: series.id,
    source: series.source,
    name: series.name,
    pic: series.pic || "",
    at: Date.now(),
  });
  writeLocal(FAV_KEY, list.slice(0, 200));
  return true;
}

/* ---------------- 详情 ---------------- */

async function openDetail(item) {
  detailOverlay.innerHTML = "";
  show(detailOverlay);
  const loadingBox = el("div", "sheet");
  loadingBox.append(el("div", "hint", "加载中…"));
  detailOverlay.append(loadingBox);

  let data;
  try {
    data = await api(
      `/detail?source=${encodeURIComponent(item.source)}&id=${encodeURIComponent(item.id)}`,
    );
  } catch (error) {
    detailOverlay.innerHTML = "";
    const panel = el("div", "sheet");
    const close = el("button", "close", "×");
    close.onclick = () => hide(detailOverlay);
    panel.append(close, el("div", "hint", error.message));
    detailOverlay.append(panel);
    return;
  }

  detailOverlay.innerHTML = "";
  const panel = el("div", "sheet");
  const close = el("button", "close", "×");
  close.onclick = () => hide(detailOverlay);
  panel.append(close);

  const head = el("div", "detail-head");
  if (data.pic) {
    const img = el("img", "cover");
    img.src = data.pic;
    img.alt = data.name;
    head.append(img);
  }
  const info = el("div", "detail-info");
  info.append(el("h2", null, data.name));
  if (data.remarks) info.append(el("div", "remarks", data.remarks));
  if (data.desc) info.append(el("p", "desc", data.desc));
  head.append(info);
  panel.append(head);

  // 多线路：CatPaw 源的 vod_play_from / vod_play_url 用 $$$ 分组，后端已拆成 routes。
  const routes = Array.isArray(data.routes) && data.routes.length
    ? data.routes
    : [{ name: data.flag || "", episodes: data.episodes }];
  let routeIndex = preferredRoute(routes, data.source);
  let activeEp = "";

  const currentRoute = () => routes[routeIndex];

  const routeBar = el("div", "chips route-chips");
  const actions = el("div", "detail-actions");
  const list = el("div", "episodes");

  const playBtn = el("button", "primary", "开始播放");
  playBtn.onclick = () => {
    const route = currentRoute();
    if (!route.episodes.length) return;
    const latest = latestHistoryFor(data, route.episodes);
    const resumeEp = latest ? latest.episode : route.episodes[0];
    openPlayer(data, resumeEp, route);
  };
  actions.append(playBtn);

  const paintActions = () => {
    const route = currentRoute();
    const latest = latestHistoryFor(data, route.episodes);
    playBtn.disabled = !route.episodes.length;
    playBtn.textContent = latest
      ? "继续播放 · " + (latest.history.epName || latest.episode.name)
      : "开始播放";
  };

  const paintEpisodes = () => {
    list.innerHTML = "";
    const route = currentRoute();
    if (!route.episodes.length) list.append(el("div", "hint", "这条线路没有可播放的剧集"));
    for (const ep of route.episodes) {
      const btn = el("button", "ep" + (ep.id === activeEp ? " active" : ""), ep.name);
      btn.onclick = () => {
        activeEp = ep.id;
        for (const node of list.children) node.classList.remove("active");
        btn.classList.add("active");
        openPlayer(data, ep, route);
      };
      list.append(btn);
    }
    paintActions();
  };

  const paintRoutes = () => {
    routeBar.innerHTML = "";
    if (routes.length <= 1) return;
    routes.forEach((route, index) => {
      const name = route.name || "线路" + (index + 1);
      const chip = el("button", "chip" + (index === routeIndex ? " active" : ""), name);
      chip.onclick = () => {
        if (index === routeIndex) return;
        routeIndex = index;
        activeEp = "";
        saveRoutePref(data.source, route.name);
        paintRoutes();
        paintEpisodes();
        toast("已切换到 " + name);
      };
      routeBar.append(chip);
    });
  };

  if (routes.length > 1) panel.append(routeBar);

  const favBtn = el("button", "ghost");
  const paintFav = () => {
    const on = isFavorite(data.id);
    favBtn.textContent = on ? "已收藏" : "收藏";
    favBtn.classList.toggle("active", on);
    favBtn.style.color = on ? "var(--p-primary)" : "";
  };
  favBtn.onclick = () => {
    toggleFavorite(data);
    paintFav();
  };
  paintFav();
  actions.append(favBtn);
  panel.append(actions);

  paintRoutes();
  paintEpisodes();
  panel.append(list);
  detailOverlay.append(panel);
}

/* ---------------- 播放器 ---------------- */

// 线路偏好：按源记住上次选中的播放线路，下次打开详情/播放器直接沿用。
function routePrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(ROUTE_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function saveRoutePref(source, name) {
  try {
    const all = routePrefs();
    if (name) all[source] = name;
    else delete all[source];
    localStorage.setItem(ROUTE_KEY, JSON.stringify(all));
  } catch {
    /* 隐私模式写不进去就算了，不影响播放 */
  }
}

function preferredRoute(routes, source) {
  const want = routePrefs()[source];
  const index = routes.findIndex((route) => route.name === want);
  return index < 0 ? 0 : index;
}

function playCacheKey(source, flag, id, tier) {
  return source + "|" + flag + "|" + id + "|" + (tier || "");
}

// 复用 4 分钟内的 /api/play 结果（令牌 10 分钟），切集/重开不用再等一次签名。
async function fetchPlay(source, flag, id, tier = "") {
  const key = playCacheKey(source, flag, id, tier);
  const hit = playCache.get(key);
  if (hit && Date.now() - hit.at < PLAY_CACHE_TTL) return hit.data;
  const data = await api(
    `/play?source=${encodeURIComponent(source)}&flag=${encodeURIComponent(flag || "")}` +
      `&id=${encodeURIComponent(id)}` +
      (tier ? `&tier=${encodeURIComponent(tier)}` : ""),
  );
  playCache.set(key, { at: Date.now(), data });
  if (playCache.size > PLAY_CACHE_MAX) playCache.delete(playCache.keys().next().value);
  return data;
}

function stopPlayer() {
  playerGen += 1;
  if (releasePlayerMedia) {
    const release = releasePlayerMedia;
    releasePlayerMedia = null;
    release();
  }
  if (playerTimer) {
    clearTimeout(playerTimer);
    playerTimer = null;
  }
  if (hls) {
    hls.destroy();
    hls = null;
  }
  // 关闭播放器后回到自动清晰度，避免上一部手动选的档位带到下一部。
  playTier = "";
  playerOverlay.innerHTML = "";
  hide(playerOverlay);
}

async function openPlayer(series, episode, route) {
  const gen = ++playerGen;
  // 切集 / 重开时先释放上一条 video 与 HLS 实例、待执行的重试，否则旧实例会继续出声/拉流。
  if (releasePlayerMedia) {
    const release = releasePlayerMedia;
    releasePlayerMedia = null;
    release();
  }
  if (hls) {
    hls.destroy();
    hls = null;
  }
  if (playerTimer) {
    clearTimeout(playerTimer);
    playerTimer = null;
  }
  playerOverlay.innerHTML = "";
  show(playerOverlay);

  // 线路：详情页传进来的是当前选中的 route，缺省回落到 series 自带的首线路。
  const routes = Array.isArray(series.routes) && series.routes.length
    ? series.routes
    : [{ name: series.flag || "", episodes: Array.isArray(series.episodes) ? series.episodes : [] }];
  const wanted = (route && route.name) || series.flag || "";
  let routeIndex = routes.findIndex((item) => item.name === wanted);
  if (routeIndex < 0) routeIndex = 0;
  const currentRoute = routes[routeIndex];
  const routeName = currentRoute.name || "线路" + (routeIndex + 1);
  const eps = currentRoute.episodes;
  const index = eps.findIndex((ep) => ep.id === episode.id);
  // 不同线路的分集 id 可能不同，换线路时按集序号映射到新线路的对应分集。
  const episodeInRoute = (targetRoute) => {
    const list = targetRoute && Array.isArray(targetRoute.episodes) ? targetRoute.episodes : [];
    if (!list.length) return episode;
    return list[Math.min(Math.max(index, 0), list.length - 1)] || episode;
  };
  const prefs = state.settings.playback;
  const MAX_RETRY = 3;

  const shell = el("div", "player");
  const bar = el("div", "player-bar");
  const title = el("span", "player-title",
    series.name + " · " + episode.name + (routes.length > 1 ? " · " + routeName : ""));
  const close = el("button", "close", "×");
  close.onclick = () => stopPlayer();
  // 清晰度角标：源回传实际档位；degraded 时变黄并提示已降级。
  const quality = el("span", "badge", "");
  quality.style.display = "none";
  bar.append(title, quality, close);

  const stage = el("div", "stage");
  const tip = el("div", "hint", "加载中…");
  stage.append(tip);
  const tools = el("div", "player-tools");
  shell.append(bar, stage, tools);
  playerOverlay.append(shell);

  const go = (nextIndex) => {
    if (nextIndex < 0 || nextIndex >= eps.length) return;
    openPlayer(series, eps[nextIndex], currentRoute);
  };

  const prev = el("button", "tool", "上一集");
  prev.disabled = index <= 0;
  prev.onclick = () => go(index - 1);
  const next = el("button", "tool", "下一集");
  next.disabled = index < 0 || index >= eps.length - 1;
  next.onclick = () => go(index + 1);

  const RATES = [0.75, 1, 1.25, 1.5, 2];
  const rateLabel = (rate) => String(rate) + "x";
  const rateBtn = el("button", "tool", rateLabel(Number(prefs.rate) || 1));
  const muteBtn = el("button", "tool" + (prefs.muteOnStartup ? " active" : ""), "静音");

  tools.append(prev, next);

  // 多线路时给一个循环切换按钮：播不动就换一条，不用退回详情页。
  if (routes.length > 1) {
    const routeBtn = el("button", "tool active", routeName);
    routeBtn.title = "切换播放线路";
    routeBtn.onclick = () => {
      const nextRoute = routes[(routeIndex + 1) % routes.length];
      saveRoutePref(series.source, nextRoute.name);
      toast("已切换到 " + (nextRoute.name || "备用线路"));
      openPlayer(series, episodeInRoute(nextRoute), nextRoute);
    };
    tools.append(routeBtn);
  }
  tools.append(rateBtn, muteBtn);

  const video = document.createElement("video");
  video.controls = true;
  video.autoplay = true;
  video.playsInline = true;
  video.preload = "auto";
  video.volume = Math.min(1, Math.max(0, Number(prefs.volume) || 1));
  video.muted = Boolean(prefs.muteOnStartup);
  // 就绪超时看门狗：H.265 不被支持时 canplay 永不触发，这里兜底给出提示。
  let watchdog = null;

  const applyRate = (rate) => {
    video.playbackRate = rate;
    rateBtn.textContent = rateLabel(rate);
    rateBtn.classList.toggle("active", rate !== 1);
    saveSettings("playback", { rate });
  };
  video.playbackRate = Number(prefs.rate) || 1;
  rateBtn.onclick = () => {
    const current = video.playbackRate || 1;
    const pos = RATES.indexOf(current);
    applyRate(RATES[(pos + 1) % RATES.length]);
  };
  muteBtn.onclick = () => {
    video.muted = !video.muted;
    muteBtn.classList.toggle("active", video.muted);
  };

  // 进度记忆（重试时沿用当前进度，不从 0 重新开始）
  const history = findHistory(series, episode);
  let resumeAt = history && prefs.rememberProgress ? Number(history.position) || 0 : 0;
  let resumed = false;
  let lastSaved = 0;

  video.addEventListener("loadedmetadata", () => {
    if (resumed || !prefs.rememberProgress || !resumeAt) return;
    const threshold = Number(prefs.resumeThresholdSec) || 0;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (resumeAt > threshold && (!duration || duration - resumeAt > 5)) {
      video.currentTime = resumeAt;
      resumed = true;
      toast("已跳转到 " + clockOf(resumeAt));
    }
  });
  function mediaErrorText() {
    const err = video.error;
    if (!err) return "视频加载失败";
    if (err.code === 1) return "播放被中断";
    if (err.code === 2) return "网络错误，读取视频失败";
    if (err.code === 3) return "视频解码失败（文件可能损坏）";
    if (err.code === 4) {
      return "当前浏览器不支持该视频编码（H.265/HEVC），请改用 Safari 打开，或切换清晰度后重试";
    }
    return "播放失败";
  }
  video.addEventListener("canplay", () => {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = null;
    }
    tip.remove();
  });
  video.addEventListener("error", () => {
    if (!isAlive()) return;
    retryLater(mediaErrorText());
  });
  video.addEventListener("timeupdate", () => {
    resumeAt = video.currentTime;
    const now = Date.now();
    if (now - lastSaved < 5000) return;
    lastSaved = now;
    recordHistory(series, episode, video);
  });
  video.addEventListener("pause", () => recordHistory(series, episode, video));
  video.addEventListener("ended", () => {
    recordHistory(series, episode, video);
    if (prefs.autoNext && index >= 0 && index < eps.length - 1) go(index + 1);
  });
  video.addEventListener("volumechange", () => {
    if (video.muted) return;
    saveSettings("playback", { volume: Math.round(video.volume * 100) / 100 });
  });

  const isAlive = () => gen === playerGen;
  let attempt = 0;
  let degradeNotified = false;
  let lastPlay = null;

  const cleanupMedia = () => {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = null;
    }
    if (hls) {
      hls.destroy();
      hls = null;
    }
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (video.parentNode) video.remove();
  };

  // 关闭/切集时由外层调用：先补记最后一次进度，再暂停并销毁 video 与 HLS。
  releasePlayerMedia = () => {
    recordHistory(series, episode, video);
    cleanupMedia();
  };

  const giveUp = (reason) => {
    if (!isAlive()) return;
    cleanupMedia();
    stage.innerHTML = "";
    const box = el("div", "stage-error");
    box.append(el("div", "hint", "播放失败：" + (reason || "未知错误")));
    const retry = el("button", "primary", "重试");
    retry.onclick = () => {
      attempt = 0;
      box.remove();
      void start();
    };
    box.append(retry);
    if (routes.length > 1) {
      const swap = el("button", "ghost", "换线路");
      swap.onclick = () => {
        const nextRoute = routes[(routeIndex + 1) % routes.length];
        saveRoutePref(series.source, nextRoute.name);
        openPlayer(series, episodeInRoute(nextRoute), nextRoute);
      };
      box.append(swap);
    }
    stage.append(box);
  };

  const retryLater = (reason) => {
    if (!isAlive()) return;
    cleanupMedia();
    attempt += 1;
    // 多次失败：有多线路就自动换线路，单线路才把错误抛给用户
    if (attempt > MAX_RETRY) {
      if (routes.length > 1) {
        const nextRoute = routes[(routeIndex + 1) % routes.length];
        saveRoutePref(series.source, nextRoute.name);
        toast("当前线路多次失败，已切到 " + (nextRoute.name || "备用线路"));
        openPlayer(series, episodeInRoute(nextRoute), nextRoute);
        return;
      }
      giveUp(reason);
      return;
    }
    const delay = 1000 * 2 ** (attempt - 1);
    if (tip.parentNode !== stage) stage.append(tip);
    tip.textContent = (reason || "播放出错") + "，" + delay / 1000 + "s 后重试（" + attempt + "/" + MAX_RETRY + "）";
    if (video.parentNode !== stage) stage.append(video);
    playerTimer = setTimeout(() => {
      playerTimer = null;
      void start();
    }, delay);
  };

  // 清晰度菜单：手动切档 / 重置降级（仅红果这类本地解密流可用）。
  const TIER_OPTIONS = ["1080p", "720p", "540p", "480p", "360p"];
  let tierMenu = null;
  const closeTierMenu = () => {
    if (tierMenu) {
      tierMenu.remove();
      tierMenu = null;
    }
  };
  const replayWithTier = (nextTier) => {
    playTier = nextTier;
    closeTierMenu();
    attempt = 0;
    degradeNotified = false;
    cleanupMedia();
    void start();
  };
  async function resetDegrade() {
    closeTierMenu();
    try {
      await api(`/hg/reset?vid=${encodeURIComponent(episode.id)}`, { method: "POST" });
      playCache.clear();
      toast("已重置降级，重新尝试最高画质");
      replayWithTier("");
    } catch (error) {
      toast(error.message || "重置失败");
    }
  }
  function openQualityMenu() {
    if (tierMenu) {
      closeTierMenu();
      return;
    }
    tierMenu = el("div", "tier-menu");
    const current = (lastPlay && lastPlay.quality) || playTier || "";
    const auto = el("button", "tier-item" + (playTier ? "" : " active"), "自动 · 1080P 优先");
    auto.onclick = () => replayWithTier("");
    tierMenu.append(auto);
    for (const option of TIER_OPTIONS) {
      const btn = el("button", "tier-item" + (current === option ? " active" : ""), option.toUpperCase());
      btn.onclick = () => replayWithTier(option);
      tierMenu.append(btn);
    }
    if (lastPlay && /\/api\/hg\/stream/.test(String(lastPlay.url || ""))) {
      const reset = el("button", "tier-item danger", "重置降级");
      reset.onclick = () => void resetDegrade();
      tierMenu.append(reset);
    }
    bar.append(tierMenu);
  }

  // 12s 内既没有 canplay 也没有 error：多半是编码不被浏览器支持，明确提示而不是一直转圈。
  const armWatchdog = () => {
    if (watchdog) clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      watchdog = null;
      if (!isAlive() || video.error) return;
      if (video.readyState >= 2) return;
      if (tip.parentNode !== stage) stage.append(tip);
      tip.textContent =
        "视频长时间未就绪：当前浏览器可能不支持 H.265/HEVC 编码，请改用 Safari 打开，或点右上角清晰度切换后重试";
    }, 12000);
  };

  const start = async () => {
    if (!isAlive()) return;
    if (tip.parentNode !== stage) stage.append(tip);
    tip.textContent = "加载中…";

    let data;
    try {
      data = await fetchPlay(series.source, currentRoute.name, episode.id, playTier);
    } catch (error) {
      retryLater(error.message);
      return;
    }
    if (!isAlive()) return;

    // 降级提示：源（如红果）高码率不可用时会回传实际档位与 degraded。
    lastPlay = data;
    // 本地解密流（红果）可点角标手动切档 / 重置降级。
    const canSwitch = Boolean(data.noDirect) && /\/api\/hg\/stream/.test(String(data.url || ""));
    quality.onclick = canSwitch ? () => openQualityMenu() : null;
    quality.classList.toggle("clickable", canSwitch);
    // 以服务端回传的实际档位为准；playTier 只是请求值，源降级时不能拿它当真实清晰度。
    const shown = String(data.quality || playTier || "");
    if (shown) {
      const label = shown.toUpperCase();
      quality.textContent = (data.degraded ? "已降级 " : "") + label + (canSwitch ? " ▾" : "");
      quality.classList.toggle("warn", Boolean(data.degraded));
      quality.title = data.degraded
        ? "高码率不可用，已自动降级到 " + label + (canSwitch ? "（点击切换/重置）" : "")
        : "当前清晰度 " + label + (canSwitch ? "（点击切换）" : "");
      quality.style.display = "";
      if (data.degraded && !degradeNotified) {
        degradeNotified = true;
        toast("清晰度已降级到 " + label);
      }
    } else {
      quality.style.display = "none";
    }

    cleanupMedia();
    stage.append(video);

    const isM3u8 = /\.m3u8(\?|$)/i.test(data.directUrl || "");
    if (isM3u8 && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ lowLatencyMode: false, enableWorker: true });
      let fellBack = false;
      hls.on(window.Hls.Events.ERROR, (_event, payload) => {
        if (!isAlive() || !payload || !payload.fatal) return;
        // 代理播放失败：先按偏好切一次直连；源声明 noDirect 时不切。
        if (prefs.playbackFallback && !fellBack && !data.noDirect && data.directUrl) {
          fellBack = true;
          hls.destroy();
          hls = null;
          video.src = data.directUrl;
          video.play().catch(() => {});
          toast("代理播放失败，已切直连");
          return;
        }
        retryLater(payload.details || payload.type || "HLS 播放错误");
      });
      hls.loadSource(data.url);
      hls.attachMedia(video);
    } else {
      video.src = data.url;
      video.play().catch(() => {});
    }
    armWatchdog();

    // 预取下一集播放地址，切集时省掉一次 /api/play 往返。
    if (prefs.prefetch && index >= 0 && index < eps.length - 1) {
      fetchPlay(series.source, currentRoute.name, eps[index + 1].id, playTier).catch(() => {});
    }
  };

  void start();
}

function clockOf(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

/* ---------------- 设置页 ---------------- */

function toggleControl(get, set) {
  const btn = el("button", "switch" + (get() ? " on" : ""));
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.setAttribute("aria-checked", get() ? "true" : "false");
  btn.onclick = () => {
    const next = !get();
    btn.classList.toggle("on", next);
    btn.setAttribute("aria-checked", next ? "true" : "false");
    set(next);
  };
  return btn;
}

function segmentedControl(options, get, set) {
  const box = el("div", "segmented");
  const paint = () => {
    for (const btn of box.children) btn.classList.toggle("active", btn.dataset.v === String(get()));
  };
  for (const [value, label] of options) {
    const btn = el("button", null, label);
    btn.type = "button";
    btn.dataset.v = String(value);
    btn.onclick = () => {
      set(value);
      paint();
    };
    box.append(btn);
  }
  paint();
  return box;
}

function settingRow({ icon, title, desc, control, stack }) {
  const row = el("div", "setting-row" + (stack ? " stack" : ""));
  if (icon) {
    const box = el("div", "setting-icon");
    box.append(svgIcon(icon));
    row.append(box);
  }
  const main = el("div", "setting-main");
  main.append(el("div", "setting-title", title));
  if (desc) main.append(el("div", "setting-desc", desc));
  row.append(main);
  if (control) row.append(control);
  return row;
}

function rangeRow({ icon, title, desc, min, max, step, value, format, onChange }) {
  const row = el("div", "setting-row stack");
  const head = el("div", "setting-row");
  head.style.padding = "0";
  if (icon) {
    const box = el("div", "setting-icon");
    box.append(svgIcon(icon));
    head.append(box);
  }
  const main = el("div", "setting-main");
  main.append(el("div", "setting-title", title));
  if (desc) main.append(el("div", "setting-desc", desc));
  head.append(main);
  const label = el("div", "setting-value", format(value));
  head.append(label);
  row.append(head);

  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.oninput = () => {
    label.textContent = format(Number(input.value));
  };
  input.onchange = () => onChange(Number(input.value));
  row.append(input);
  return row;
}

// 文本输入行：输入框 + 保存按钮，失焦/回车也可保存。代理地址这类自由文本用它。
function textRow({ icon, title, desc, value, placeholder, onSave, type }) {
  const row = el("div", "setting-row stack");
  const head = el("div", "setting-row");
  head.style.padding = "0";
  if (icon) {
    const box = el("div", "setting-icon");
    box.append(svgIcon(icon));
    head.append(box);
  }
  const main = el("div", "setting-main");
  main.append(el("div", "setting-title", title));
  if (desc) main.append(el("div", "setting-desc", desc));
  head.append(main);
  row.append(head);

  const box = el("div", "text-input-row");
  const input = document.createElement("input");
  input.type = type || "text";
  input.value = value || "";
  input.placeholder = placeholder || "";
  input.spellcheck = false;
  input.autocomplete = "off";
  const save = el("button", "ghost", "保存");
  const commit = () => {
    const next = input.value.trim();
    if (next === (value || "")) return;
    onSave(next);
  };
  save.onclick = commit;
  input.onkeydown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    }
  };
  input.onblur = commit;
  box.append(input, save);
  row.append(box);
  return row;
}

function groupCard(title, rows) {
  const group = el("div", "settings-group");
  if (title) group.append(el("div", "group-title", title));
  const card = el("div", "settings-card");
  for (const row of rows) card.append(row);
  group.append(card);
  return group;
}

const SETTINGS_SECTIONS = [
  { id: "playback", title: "播放", icon: "play", desc: "自动连播、续播进度、倍速、广告过滤与分片预热" },
  { id: "ui", title: "界面", icon: "palette", desc: "外观主题、布局密度与备注显示" },
  { id: "network", title: "缓存与网络", icon: "database", desc: "分片并发、缓存上限与运行状态" },
  { id: "proxy", title: "代理", icon: "shield", desc: "全局出站代理开关与地址" },
  { id: "rex", title: "Rex 播放器", icon: "link", desc: "导入链接、合集链接与离线 JS" },
  { id: "data", title: "数据", icon: "server", desc: "历史、收藏、私密区访问码、源管理与重置" },
];

function renderSettings() {
  const section = state.settingsSection || "";
  if (!section) return renderSettingsMenu();
  return renderSettingsSection(section);
}

// 设置主页：只列设置区域入口，点击进入对应分区。
function renderSettingsMenu() {
  app.innerHTML = "";
  const wrap = el("div", "settings-wrap");
  wrap.append(el("h2", "page-title", "设置"));
  const card = el("div", "settings-card");
  for (const section of SETTINGS_SECTIONS) {
    const row = el("button", "setting-row settings-entry");
    row.type = "button";
    const icon = el("div", "setting-icon");
    icon.append(svgIcon(section.icon));
    const main = el("div", "setting-main");
    main.append(el("div", "setting-title", section.title));
    main.append(el("div", "setting-desc", section.desc));
    const arrow = el("span", "settings-arrow", "›");
    row.append(icon, main, arrow);
    row.onclick = () => {
      state.settingsSection = section.id;
      renderSettings();
      window.scrollTo(0, 0);
    };
    card.append(row);
  }
  wrap.append(card);
  app.append(wrap);
}

function renderSettingsSection(section) {
  const active = SETTINGS_SECTIONS.some((item) => item.id === section) ? section : "playback";
  const meta = SETTINGS_SECTIONS.find((item) => item.id === active);
  app.innerHTML = "";
  const wrap = el("div", "settings-wrap");
  const head = el("div", "settings-head");
  const back = el("button", "ghost settings-back");
  back.type = "button";
  back.append(el("span", "settings-back-arrow", "‹"), el("span", null, "设置"));
  back.onclick = () => {
    state.settingsSection = "";
    renderSettings();
    window.scrollTo(0, 0);
  };
  head.append(back, el("h2", "page-title", meta.title));
  wrap.append(head);
  let cacheStatsBox = null;
  const prefs = state.settings.playback;
  const ui = state.settings.ui;
  const net = state.settings.network;

  if (active === "playback") {
  /* 播放 */
  const playbackRows = [
    settingRow({
      icon: "play",
      title: "自动连播",
      desc: "一集播完自动播下一集",
      control: toggleControl(
        () => state.settings.playback.autoNext,
        (v) => saveSettings("playback", { autoNext: v }),
      ),
    }),
    settingRow({
      icon: "clock",
      title: "记忆播放进度",
      desc: "再次打开同一集时从上次位置继续",
      control: toggleControl(
        () => state.settings.playback.rememberProgress,
        (v) => {
          saveSettings("playback", { rememberProgress: v });
          renderSettings();
        },
      ),
    }),
  ];
  if (prefs.rememberProgress) {
    playbackRows.push(
      rangeRow({
        icon: "clock",
        title: "续播阈值",
        desc: "观看超过该时长才记录进度，避免误跳",
        min: 0,
        max: 300,
        step: 5,
        value: prefs.resumeThresholdSec,
        format: (v) => v + " 秒",
        onChange: (v) => saveSettings("playback", { resumeThresholdSec: v }),
      }),
    );
  }
  playbackRows.push(
    settingRow({
      icon: "volume",
      title: "起播静音",
      desc: "进入播放器默认静音，适合公共场合",
      control: toggleControl(
        () => state.settings.playback.muteOnStartup,
        (v) => saveSettings("playback", { muteOnStartup: v }),
      ),
    }),
    settingRow({
      icon: "speed",
      title: "默认倍速",
      control: segmentedControl(
        [
          [0.75, "0.75x"],
          [1, "1x"],
          [1.25, "1.25x"],
          [1.5, "1.5x"],
          [2, "2x"],
        ],
        () => state.settings.playback.rate,
        (v) => saveSettings("playback", { rate: v }),
      ),
    }),
    settingRow({
      icon: "shield",
      title: "播放兜底",
      desc: "代理链路失败时自动切到源直连地址",
      control: toggleControl(
        () => state.settings.playback.playbackFallback,
        (v) => saveSettings("playback", { playbackFallback: v }),
      ),
    }),
    settingRow({
      icon: "shield",
      title: "m3u8 广告过滤",
      desc: "剔除片头广告组与中插短片段（保守判定，可能漏杀不会误杀）",
      control: toggleControl(
        () => state.settings.playback.adFilter,
        (v) => saveSettings("playback", { adFilter: v }),
      ),
    }),
    settingRow({
      icon: "bolt",
      title: "分片预热",
      desc: "起播后按节奏预取后续分片，拖动更顺",
      control: toggleControl(
        () => state.settings.playback.prefetch,
        (v) => {
          saveSettings("playback", { prefetch: v });
          renderSettings();
        },
      ),
    }),
  );
  if (prefs.prefetch) {
    playbackRows.push(
      rangeRow({
        icon: "bolt",
        title: "预热分片数",
        desc: "每集起播后预取的后续分片数量",
        min: 0,
        max: 60,
        step: 4,
        value: prefs.prefetchCount,
        format: (v) => v + " 片",
        onChange: (v) => saveSettings("playback", { prefetchCount: v }),
      }),
    );
  }
  wrap.append(groupCard("", playbackRows));
  }

  if (active === "ui") {
  /* 界面 */
  wrap.append(
    groupCard("", [
      settingRow({
        icon: "palette",
        title: "外观主题",
        control: segmentedControl(
          [
            ["auto", "跟随系统"],
            ["dark", "深色"],
            ["light", "浅色"],
          ],
          () => state.settings.ui.theme,
          (v) => saveSettings("ui", { theme: v }),
        ),
      }),
      settingRow({
        icon: "layout",
        title: "布局密度",
        desc: "紧凑模式缩小间距与海报尺寸，一屏看更多",
        control: segmentedControl(
          [
            ["comfortable", "舒适"],
            ["compact", "紧凑"],
          ],
          () => state.settings.ui.density,
          (v) => saveSettings("ui", { density: v }),
        ),
      }),
      settingRow({
        icon: "text",
        title: "显示备注",
        desc: "在海报下方显示「更新至第 N 集」等标签",
        control: toggleControl(
          () => state.settings.ui.showRemarks,
          (v) => saveSettings("ui", { showRemarks: v }),
        ),
      }),
    ]),
  );
  }

  if (active === "network") {
  /* 缓存与网络 */
  const cacheCard = el("div", "settings-card");
  cacheCard.append(
    rangeRow({
      icon: "network",
      title: "分片并发",
      desc: "同时向上游拉取的分片数，越高越吃带宽",
      min: 1,
      max: 8,
      step: 1,
      value: net.segConcurrency,
      format: (v) => v + " 路",
      onChange: (v) => saveSettings("network", { segConcurrency: v }),
    }),
    rangeRow({
      icon: "database",
      title: "封面缓存上限",
      desc: "内存里最多留多少张解密后的封面",
      min: 0,
      max: 1024,
      step: 32,
      value: net.imageCacheMB,
      format: (v) => v + " MB",
      onChange: (v) => saveSettings("network", { imageCacheMB: v }),
    }),
    rangeRow({
      icon: "database",
      title: "分片缓存上限",
      desc: "0 表示关闭分片缓存（不影响播放）",
      min: 0,
      max: 2048,
      step: 64,
      value: net.segmentCacheMB,
      format: (v) => v + " MB",
      onChange: (v) => saveSettings("network", { segmentCacheMB: v }),
    }),
    rangeRow({
      icon: "clock",
      title: "分片缓存有效期",
      desc: "超过该时长未访问的分片自动释放",
      min: 0,
      max: 240,
      step: 10,
      value: net.segmentCacheTTLMin,
      format: (v) => (v ? v + " 分钟" : "不缓存"),
      onChange: (v) => saveSettings("network", { segmentCacheTTLMin: v }),
    }),
  );

  const stats = el("div", "stat-grid");
  stats.append(el("div", "hint", "读取中…"));
  cacheCard.append(stats);
  const actions = el("div", "row-actions");
  const clearImg = el("button", "ghost", "清封面缓存");
  clearImg.onclick = () => clearCache("image", clearImg);
  const clearSeg = el("button", "ghost", "清分片缓存");
  clearSeg.onclick = () => clearCache("segment", clearSeg);
  const clearAll = el("button", "ghost danger", "清空全部缓存");
  clearAll.onclick = () => clearCache("all", clearAll);
  actions.append(clearImg, clearSeg, clearAll);
  cacheCard.append(actions);

  const netGroup = el("div", "settings-group");
  netGroup.append(cacheCard);
  wrap.append(netGroup);
  cacheStatsBox = stats;
  }

  if (active === "proxy") {
  /* 代理 */
  const proxy = state.settings.proxy || { url: "", enabled: true };
  wrap.append(
    groupCard("", [
      settingRow({
        icon: "shield",
        title: "启用代理",
        desc: "关闭后所有源一律直连，下面按源的开关也不生效",
        control: toggleControl(
          () => proxy.enabled !== false,
          (v) => {
            saveSettings("proxy", { enabled: v });
            renderSettings();
          },
        ),
      }),
      textRow({
        icon: "network",
        title: "代理地址",
        desc: "支持 http / https / socks5，留空则使用环境变量；每源可单独关闭",
        value: proxy.url || "",
        placeholder: "http://127.0.0.1:7897 或 socks5://127.0.0.1:1080",
        onSave: (v) => {
          // 服务端会丢弃非法协议，这里先拦一次，避免「保存了但没生效」的困惑。
          if (v && !/^(https?|socks5h?|socks4a?):\/\/[^\s/]+/i.test(v)) {
            toast("代理地址需以 http:// https:// socks5:// 开头");
            return;
          }
          saveSettings("proxy", { url: v });
          toast(v ? "代理已保存" : "已清空代理地址");
        },
      }),
    ]),
  );
  }

  if (active === "rex") {
  /* Rex 播放器 */
  const rexCard = el("div", "settings-card");
  const rexLinkInput = el("input");
  rexLinkInput.type = "text";
  rexLinkInput.readOnly = true;
  rexLinkInput.placeholder = "读取中…";
  rexLinkInput.spellcheck = false;
  const rexLinkCopy = el("button", "ghost", "复制");
  rexLinkCopy.disabled = true;
  rexLinkCopy.onclick = async () => {
    toast((await copyText(rexLinkInput.value)) ? "已复制导入链接" : "复制失败，请长按链接手动复制");
  };
  const rexLinkBox = el("div", "text-input-row");
  rexLinkBox.append(rexLinkInput, rexLinkCopy);

  const rexLinkRow = el("div", "setting-row stack");
  const rexHead = el("div", "setting-row");
  rexHead.style.padding = "0";
  const rexIcon = el("div", "setting-icon");
  rexIcon.append(svgIcon("link"));
  rexHead.append(rexIcon);
  const rexMain = el("div", "setting-main");
  rexMain.append(el("div", "setting-title", "Rex 导入链接"));
  const rexDesc = el("div", "setting-desc", "路径式导入：按源提供短剧列表、分类与筛选");
  rexMain.append(rexDesc);
  rexHead.append(rexMain);
  rexLinkRow.append(rexHead, rexLinkBox);

  const rexCollectionInput = el("input");
  rexCollectionInput.type = "text";
  rexCollectionInput.readOnly = true;
  rexCollectionInput.placeholder = "读取中…";
  rexCollectionInput.spellcheck = false;
  const rexCollectionCopy = el("button", "ghost", "复制");
  rexCollectionCopy.disabled = true;
  rexCollectionCopy.onclick = async () => {
    toast((await copyText(rexCollectionInput.value)) ? "已复制合集链接" : "复制失败，请长按链接手动复制");
  };
  const rexCollectionBox = el("div", "text-input-row");
  rexCollectionBox.append(rexCollectionInput, rexCollectionCopy);

  const rexCollectionRow = el("div", "setting-row stack");
  const rexColHead = el("div", "setting-row");
  rexColHead.style.padding = "0";
  const rexColIcon = el("div", "setting-icon");
  rexColIcon.append(svgIcon("star"));
  rexColHead.append(rexColIcon);
  const rexColMain = el("div", "setting-main");
  rexColMain.append(el("div", "setting-title", "Rex 合集链接"));
  rexColMain.append(el("div", "setting-desc", "widgets.rex 合集清单，Rex 可从这里一次导入"));
  rexColHead.append(rexColMain);
  rexCollectionRow.append(rexColHead, rexCollectionBox);

  const rexDownloadRow = el("div", "setting-row");
  const rexDlIcon = el("div", "setting-icon");
  rexDlIcon.append(svgIcon("bolt"));
  rexDownloadRow.append(rexDlIcon);
  const rexDlMain = el("div", "setting-main");
  rexDlMain.append(el("div", "setting-title", "下载 JS 文件"));
  rexDlMain.append(el("div", "setting-desc", "保存为 dramahub-rex.js，可离线导入"));
  rexDownloadRow.append(rexDlMain);
  const rexDownload = el("button", "ghost", "下载 .js");
  rexDownload.onclick = async () => {
    if (rexDownload.disabled) return;
    rexDownload.disabled = true;
    try {
      const res = await fetch("/api/rex/widget.js", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const blob = new Blob([await res.text()], { type: "application/javascript;charset=utf-8" });
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = "dramahub-rex.js";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
      toast("已下载 Rex 模块");
    } catch (error) {
      toast("下载失败：" + error.message);
    } finally {
      rexDownload.disabled = false;
    }
  };
  rexDownloadRow.append(rexDownload);
  rexCard.append(rexLinkRow, rexCollectionRow, rexDownloadRow);
  const rexGroup = el("div", "settings-group");
  rexGroup.append(rexCard);
  rexGroup.append(el("div", "hint", "Rex 全局参数里可填私密区访问码；更换域名或反代后可在 Rex 内覆盖服务地址。"));
  wrap.append(rexGroup);

  api("/rex/link")
    .then((data) => {
      if (!data) return;
      rexLinkInput.value = data.url || "";
      rexCollectionInput.value = data.collection_url || "";
      rexLinkCopy.disabled = !data.url;
      rexCollectionCopy.disabled = !data.collection_url;
      const count = Array.isArray(data.sources) ? data.sources.length : 0;
      rexDesc.textContent = "路径式导入：按源提供短剧列表、分类与筛选（当前 " + count + " 个已启用源）";
    })
    .catch(() => {
      rexLinkInput.placeholder = "读取失败";
      rexCollectionInput.placeholder = "读取失败";
    });
  }

  if (active === "data") {
  /* 数据 */
  wrap.append(
    groupCard("", [
      settingRow({
        icon: "trash",
        title: "清空观看历史",
        desc: readLocal(HISTORY_KEY, []).length + " 条记录（仅存本地）",
        control: (() => {
          const btn = el("button", "ghost", "清空");
          btn.onclick = () => {
            if (!window.confirm("清空全部观看历史？")) return;
            writeLocal(HISTORY_KEY, []);
            renderSettings();
            toast("历史已清空");
          };
          return btn;
        })(),
      }),
      settingRow({
        icon: "star",
        title: "清空收藏",
        desc: readLocal(FAV_KEY, []).length + " 部收藏（仅存本地）",
        control: (() => {
          const btn = el("button", "ghost", "清空");
          btn.onclick = () => {
            if (!window.confirm("清空全部收藏？")) return;
            writeLocal(FAV_KEY, []);
            renderSettings();
            toast("收藏已清空");
          };
          return btn;
        })(),
      }),
      settingRow({
        icon: "key",
        title: "私密区访问码",
        desc: state.accessCode ? "已保存（本机）" : "未设置，访问私密源时会提示输入",
        control: (() => {
          const box = el("div", "row-actions");
          box.style.padding = "0";
          box.style.borderTop = "0";
          const set = el("button", "ghost", state.accessCode ? "修改" : "设置");
          set.onclick = () => {
            const code = window.prompt("私密区访问码", state.accessCode || "");
            if (code == null) return;
            state.accessCode = code.trim();
            if (state.accessCode) localStorage.setItem("dh_access", state.accessCode);
            else localStorage.removeItem("dh_access");
            renderSettings();
            toast(state.accessCode ? "访问码已保存" : "访问码已清除");
          };
          box.append(set);
          if (state.accessCode) {
            const clear = el("button", "ghost danger", "清除");
            clear.onclick = () => {
              state.accessCode = "";
              localStorage.removeItem("dh_access");
              renderSettings();
            };
            box.append(clear);
          }
          return box;
        })(),
      }),
      settingRow({
        icon: "server",
        title: "源管理",
        desc: "测速、启停、增删源",
        control: (() => {
          const btn = el("button", "ghost", "进入");
          btn.onclick = () => setView("manage");
          return btn;
        })(),
      }),
      settingRow({
        icon: "info",
        title: "关于",
        desc: "聚合短剧 · 服务端 " + location.host,
        control: el("span", "setting-value", state.sources.length + " 个源"),
      }),
      settingRow({
        icon: "trash",
        title: "恢复默认设置",
        desc: "重置播放、界面、缓存与代理配置（不影响本地历史与收藏）",
        control: (() => {
          const btn = el("button", "ghost danger", "重置");
          btn.onclick = async () => {
            if (!window.confirm("恢复全部设置为默认值？")) return;
            try {
              const data = await api("/settings", { method: "POST", body: JSON.stringify({ reset: true }) });
              if (data && data.settings) state.settings = data.settings;
              applyTheme();
              state.browseStale = true;
              renderSettings();
              toast("已恢复默认设置");
            } catch (error) {
              toast(error.message);
            }
          };
          return btn;
        })(),
      }),
    ]),
  );
  }

  app.append(wrap);
  if (cacheStatsBox) refreshCacheStats(cacheStatsBox);
}

async function refreshCacheStats(box) {
  try {
    const data = await api("/cache");
    const cache = data.cache || {};
    const rows = [
      ["封面条目", (cache.image && cache.image.entries) || 0],
      ["封面占用", formatBytes(cache.image && cache.image.bytes)],
      ["封面命中率", Math.round(((cache.image && cache.image.hitRate) || 0) * 100) + "%"],
      ["分片条目", (cache.segment && cache.segment.entries) || 0],
      ["分片占用", formatBytes(cache.segment && cache.segment.bytes)],
      ["分片命中率", Math.round(((cache.segment && cache.segment.hitRate) || 0) * 100) + "%"],
      ["在途分片", (data.queue && data.queue.inFlight) || 0],
      ["排队分片", (data.queue && data.queue.waiting) || 0],
      ["进程内存", data.memory ? data.memory.rssMB + " MB" : "-"],
      ["存活源 worker", data.workers ? data.workers.live + " / " + data.workers.maxLive : "-"],
    ];
    box.innerHTML = "";
    for (const [key, value] of rows) {
      const cell = el("div", "stat");
      cell.append(el("div", "k", key));
      cell.append(el("div", "v", String(value)));
      box.append(cell);
    }
  } catch (error) {
    box.innerHTML = "";
    box.append(el("div", "hint", "缓存状态读取失败：" + error.message));
  }
}

async function clearCache(which, btn) {
  btn.disabled = true;
  try {
    await api("/cache", { method: "POST", body: JSON.stringify({ which }) });
    toast("缓存已清理");
    const stats = document.querySelector(".stat-grid");
    if (stats) refreshCacheStats(stats);
  } catch (error) {
    toast(error.message);
  } finally {
    btn.disabled = false;
  }
}

/* ---------------- 源管理 ---------------- */

async function renderManage(options = {}) {
  const keepScroll = options.keepScroll === true;
  const scrollY = keepScroll ? window.scrollY : 0;
  state.view = "manage";
  for (const btn of tabbar.querySelectorAll("button[data-view]")) {
    btn.classList.toggle("active", btn.dataset.view === "settings");
  }

  // 先取完数据再整体替换：旧实现先清空 app 再等接口，期间页面高度塌陷，
  // 浏览器会把滚动位置归零，更新/启停等操作后同一个按钮看起来就「换了位置」。
  let rows = [];
  let pluginRows = [];
  try {
    const [sourceData, pluginData] = await Promise.all([api("/sources"), api("/plugins")]);
    rows = sourceData.sources || [];
    pluginRows = pluginData.plugins || [];
  } catch (error) {
    app.replaceChildren(el("div", "hint", error.message));
    return;
  }

  const frag = document.createDocumentFragment();
  const head = el("div", "manage-head");
  const addBtn = el("button", "primary", "＋ 添加源");
  addBtn.onclick = openAddSource;
  head.append(el("h2", "page-title", "源管理"), addBtn);
  frag.append(head);

  const groups = [
    { tier: "serious", title: "正经源" },
    { tier: "private", title: "私密源" },
  ];
  for (const group of groups) {
    const list = orderedSources(rows.filter((row) => row.tier === group.tier));
    const section = el("section", "source-group");
    const groupHead = el("div", "source-group-head");
    groupHead.append(el("h3", null, group.title));
    groupHead.append(el("span", "source-group-count", String(list.length)));
    section.append(groupHead);
    if (!list.length) section.append(el("div", "hint", "暂无源"));
    const table = el("div", "source-list");
    for (const row of list) table.append(renderSourceRow(row, list));
    section.append(table);
    frag.append(section);
  }

  const pluginSection = el("section", "source-group");
  const pluginHead = el("div", "source-group-head");
  pluginHead.append(el("h3", null, "插件"));
  pluginHead.append(el("span", "source-group-count", String(pluginRows.length)));
  const uploadPlugin = el("button", "ghost", "＋ 上传插件");
  uploadPlugin.style.marginLeft = "auto";
  uploadPlugin.onclick = () => openPluginUpload("");
  pluginHead.append(uploadPlugin);
  pluginSection.append(pluginHead);
  if (!pluginRows.length) {
    pluginSection.append(el("div", "hint", "还没有插件。把 Worker 单文件脚本放进 plugins/ 目录，重启后自动挂载。"));
  } else {
    const table = el("div", "source-list");
    for (const row of pluginRows) table.append(renderPluginRow(row));
    pluginSection.append(table);
  }
  frag.append(pluginSection);

  app.replaceChildren(frag);
  if (keepScroll) window.scrollTo(0, scrollY);
}

/** 插件行：状态 + 挂载地址 + 重新加载 / 启停。 */
function formatPluginTime(ms) {
  if (!ms) return "-";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function renderPluginRow(row) {
  const item = el("div", "source-row");
  const left = el("div", "source-main");
  const title = el("div", "source-title");
  title.append(el("span", "name", row.name || row.id));
  if (row.error && !row.loaded) title.append(el("span", "health off", "加载失败"));
  else if (!row.enabled) title.append(el("span", "health off", "已停用"));
  else if (row.error) title.append(el("span", "health cooling", "已回滚"));
  else if (row.loaded) title.append(el("span", "health ok", "运行中"));
  else title.append(el("span", "health cooling", "未加载"));
  left.append(title);
  left.append(
    el(
      "div",
      "source-url",
      "挂载 " + (row.mount || "-") + " · " + (row.key ? "KEY 已配置" : "KEY 内置默认"),
    ),
  );
  left.append(el("div", "source-url", "更新于 " + formatPluginTime(row.updatedAt)));
  if (row.error) left.append(el("div", "source-error", row.error));
  item.append(left);

  const actions = el("div", "source-actions");
  if (row.updateUrl) {
    const update = el("button", "ghost accent", "更新");
    update.onclick = async () => {
      update.disabled = true;
      update.textContent = "更新中…";
      try {
        const data = await api(`/plugins/${encodeURIComponent(row.id)}/update`, { method: "POST" });
        if (data.plugin && data.plugin.error) toast("更新失败：" + data.plugin.error);
        else toast(data.updated ? `已更新并加载 ${row.id}` : `已是最新版本 ${row.id}`);
        renderManage({ keepScroll: true });
      } catch (error) {
        toast(error.message);
        update.disabled = false;
        update.textContent = "更新";
      }
    };
    actions.append(update);
  }
  const upload = el("button", "ghost", "上传更新");
  upload.onclick = () => openPluginUpload(row);
  const keyBtn = el("button", "ghost", row.key ? "改 KEY" : "设 KEY");
  keyBtn.title = "设置插件 RELAY_KEY（留空恢复插件内置默认）";
  keyBtn.onclick = async () => {
    const value = window.prompt("插件 RELAY_KEY（留空使用插件内置默认）", row.key || "");
    if (value == null) return;
    try {
      const next = value.trim();
      await api(`/plugins/${encodeURIComponent(row.id)}/key`, {
        method: "POST",
        body: JSON.stringify({ key: next }),
      });
      toast(next ? "KEY 已保存" : "已恢复默认 KEY");
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
    }
  };
  const reload = el("button", "ghost", "重新加载");
  reload.title = "重新读取 plugins/ 下的文件，不用重启进程";
  reload.onclick = async () => {
    reload.disabled = true;
    reload.textContent = "加载中…";
    try {
      const data = await api(`/plugins/${encodeURIComponent(row.id)}/reload`, { method: "POST" });
      toast(data.plugin.error ? "加载失败：" + data.plugin.error : "已重新加载 " + row.id);
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
      reload.disabled = false;
      reload.textContent = "重新加载";
    }
  };
  const toggle = el("button", "ghost", row.enabled ? "停用" : "启用");
  toggle.onclick = async () => {
    try {
      await api(`/plugins/${encodeURIComponent(row.id)}/enable`, {
        method: "POST",
        body: JSON.stringify({ enabled: !row.enabled }),
      });
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
    }
  };
  actions.append(upload, keyBtn, reload, toggle);
  item.append(actions);
  return item;
}

/** 插件内部 id：只留安全字符，显示名不受影响。 */
function pluginIdFromName(name) {
  const slug = String(name || "")
    .trim()
    .replace(/\.js$/i, "")
    .replace(/[^\w.\-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return slug || "plugin-" + Date.now().toString(36);
}

/** 插件上传弹层：名字取上传文件名，同名即覆盖更新，上传后立刻加载。 */
function openPluginUpload(target) {
  const overlay = el("div", "overlay add-overlay");
  const sheet = el("div", "sheet add-sheet");
  const close = el("button", "close", "×");
  close.onclick = () => overlay.remove();

  const panel = el("div", "add-panel");
  panel.append(el("h3", null, target ? "上传更新插件" : "上传插件"));
  panel.append(
    el(
      "p",
      "hint",
      target
        ? `不管文件名/显示名叫什么，都会覆盖 plugins/${target.id}.js 并立刻替换内存中的程序。加载失败会自动回滚到旧版本。`
        : "支持 Cloudflare Worker 形态的单文件脚本（export default { fetch }）。插件名取你上传的文件名，不用重启。",
    ),
  );

  const nameRow = el("div", "import-row");
  const nameInput = el("input");
  nameInput.type = "text";
  nameInput.placeholder = "插件名（默认取上传文件名）";
  nameInput.value = target ? target.name || target.id : "";
  let nameTouched = false;
  nameInput.oninput = () => {
    nameTouched = true;
  };
  nameRow.append(nameInput);
  panel.append(nameRow);

  const fileRow = el("div", "import-row");
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".js,text/javascript";
  fileInput.onchange = () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file || nameTouched) return;
    nameInput.value = file.name.replace(/\.js$/i, "");
  };
  fileRow.append(fileInput);
  panel.append(fileRow);

  const submit = el("button", "primary", target ? "覆盖并加载" : "上传并加载");
  submit.onclick = async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return toast("请选择 .js 插件文件");
    const fallback = file.name.replace(/\.js$/i, "");
    const name = nameInput.value.trim() || fallback;
    const id = (target && target.id) || pluginIdFromName(name);
    submit.disabled = true;
    submit.textContent = "上传中…";
    try {
      const code = await file.text();
      const data = await api("/plugins", { method: "POST", body: JSON.stringify({ id, name, code }) });
      const row = data.plugin || {};
      if (row.error) {
        toast((row.loaded ? "新版本加载失败，已保留旧版本：" : "已上传，但加载失败：") + row.error);
      } else {
        toast("已覆盖并加载 " + (row.name || row.id) + "（内存已替换）");
      }
      overlay.remove();
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
      submit.disabled = false;
      submit.textContent = target ? "覆盖并加载" : "上传并加载";
    }
  };
  panel.append(submit);
  sheet.append(close, panel);
  overlay.append(sheet);
  overlay.onclick = (event) => {
    if (event.target === overlay) overlay.remove();
  };
  document.body.append(overlay);
}

function orderedSources(rows) {
  const order = Array.isArray(state.settings.sources.order) ? state.settings.sources.order : [];
  const rank = (id) => {
    const idx = order.indexOf(id);
    return idx < 0 ? order.length + 1 : idx;
  };
  return rows.slice().sort((a, b) => rank(a.id) - rank(b.id));
}

// 调整同分区内源的顺序：把该分区的新顺序写回 settings.sources.order，浏览页按此顺序展示。
function reorderTierSources(rowId, tierList, delta) {
  const ids = tierList.map((row) => row.id);
  const pos = ids.indexOf(rowId);
  const target = pos + delta;
  if (pos < 0 || target < 0 || target >= ids.length) return;
  [ids[pos], ids[target]] = [ids[target], ids[pos]];
  const current = Array.isArray(state.settings.sources.order) ? state.settings.sources.order.slice() : [];
  const tierSet = new Set(ids);
  const firstPos = current.findIndex((id) => tierSet.has(id));
  const rest = current.filter((id) => !tierSet.has(id));
  const insertAt = firstPos < 0 ? rest.length : Math.min(firstPos, rest.length);
  const next = rest.slice(0, insertAt).concat(ids, rest.slice(insertAt));
  saveSettings("sources", { order: next });
  state.browseStale = true;
  renderManage({ keepScroll: true });
}

function renderSourceRow(row, tierList = []) {
  const item = el("div", "source-row");
  const left = el("div", "source-main");
  const title = el("div", "source-title");
  const logo = brandLogo(row.id, "brand-logo source-logo", row.icon);
  if (logo) title.append(logo);
  title.append(el("span", "name", row.name));
  title.append(el("span", "badge " + row.tier, row.tier === "private" ? "私密" : "正经"));
  if (row.builtin) title.append(el("span", "badge builtin", "内置"));
  title.append(el("span", "source-meta", "v" + (row.version || "-")));
  title.append(el("span", "source-meta", row.content || "短剧"));
  if (row.noDirect) title.append(el("span", "source-meta", "后端代理"));
  const health = row.health || { state: "ok" };
  title.append(
    el(
      "span",
      "health " + health.state,
      health.state === "ok"
        ? health.failures
          ? "最近有失败"
          : "正常"
        : health.state === "cooling"
          ? "冷却中"
          : "已停用",
    ),
  );
  left.append(title);
  if (row.updateUrl) left.append(el("div", "source-url", row.updateUrl));
  if (health.lastError) left.append(el("div", "source-error", health.lastError));
  item.append(left);

  const actions = el("div", "source-actions");

  // 源级代理开关：关闭后该源一律直连（红果解密下载也会同步改直连）。
  const proxySwitch = el("button", "switch" + (row.proxyEnabled ? " on" : ""));
  proxySwitch.type = "button";
  proxySwitch.setAttribute("role", "switch");
  proxySwitch.setAttribute("aria-checked", row.proxyEnabled ? "true" : "false");
  if (row.proxyEnabled && !row.proxy) proxySwitch.classList.add("dim");
  proxySwitch.title = row.proxyEnabled
    ? row.proxy
      ? "走代理：" + row.proxy
      : "已开启，但未配置代理地址，实际仍为直连"
    : "直连（不走代理）";
  proxySwitch.onclick = async () => {
    proxySwitch.disabled = true;
    try {
      await api(`/sources/${encodeURIComponent(row.id)}/proxy`, {
        method: "POST",
        body: JSON.stringify({ enabled: !row.proxyEnabled }),
      });
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
      proxySwitch.disabled = false;
    }
  };

  if (row.updateUrl) {
    const update = el("button", "ghost accent", "更新");
    update.onclick = async () => {
      update.disabled = true;
      update.textContent = "更新中…";
      try {
        const data = await api(`/sources/${encodeURIComponent(row.id)}/update`, { method: "POST" });
        const next = data.source || {};
        const versionChanged = data.previous !== next.version;
        toast(
          data.updated
            ? versionChanged
              ? `已更新 ${next.name} · v${data.previous || "-"} → v${next.version || "-"}`
              : `已更新 ${next.name} · v${next.version || "-"}`
            : `已是最新版本 v${next.version || "-"}`,
        );
        state.browseStale = true;
        renderManage({ keepScroll: true });
      } catch (error) {
        toast(error.message);
        update.disabled = false;
        update.textContent = "更新";
      }
    };
    actions.append(update);
  }

  const probe = el("button", "ghost", "测速");
  probe.onclick = async () => {
    probe.disabled = true;
    try {
      const data = await api(`/sources/${encodeURIComponent(row.id)}/probe`, { method: "POST" });
      toast(`可用 · ${data.probe.latency}ms · ${data.probe.classes} 个分类`);
    } catch (error) {
      toast(error.message);
    } finally {
      probe.disabled = false;
    }
  };
  actions.append(probe);

  // 其余操作收进「更多」下拉，主区域只保留更新 / 测速 / 更多三个入口。
  const more = document.createElement("details");
  more.className = "source-more";
  const summary = document.createElement("summary");
  summary.className = "ghost source-more-btn";
  summary.textContent = "更多";
  more.append(summary);
  const menu = el("div", "source-menu");

  if (tierList.length > 1) {
    const pos = tierList.findIndex((item) => item.id === row.id);
    const up = el("button", "source-menu-item", "↑ 上移");
    up.disabled = pos <= 0;
    up.onclick = () => reorderTierSources(row.id, tierList, -1);
    const down = el("button", "source-menu-item", "↓ 下移");
    down.disabled = pos < 0 || pos >= tierList.length - 1;
    down.onclick = () => reorderTierSources(row.id, tierList, 1);
    menu.append(up, down);
    menu.append(el("div", "source-menu-sep"));
  }

  // 隐藏只影响浏览页的源芯片列表，源本身仍保持启用，随时可以再显示回来。
  const hiddenSet = new Set(state.settings.sources.hidden || []);
  const hideBtn = el("button", "source-menu-item", hiddenSet.has(row.id) ? "在浏览页显示" : "在浏览页隐藏");
  hideBtn.onclick = () => {
    const next = new Set(state.settings.sources.hidden || []);
    if (next.has(row.id)) next.delete(row.id);
    else next.add(row.id);
    saveSettings("sources", { hidden: Array.from(next) });
    state.browseStale = true;
    toast(next.has(row.id) ? "已在浏览页隐藏" : "已在浏览页显示");
    renderManage({ keepScroll: true });
  };
  menu.append(hideBtn);

  const proxyRow = el("div", "source-menu-row");
  proxyRow.title = proxySwitch.title;
  proxyRow.append(el("span", "source-menu-label", "走代理"), proxySwitch);
  menu.append(proxyRow);

  const toggle = el("button", "source-menu-item", row.enabled ? "停用源" : "启用源");
  toggle.onclick = async () => {
    try {
      await api(`/sources/${encodeURIComponent(row.id)}/enable`, {
        method: "POST",
        body: JSON.stringify({ enabled: !row.enabled }),
      });
      state.browseStale = true;
      renderManage({ keepScroll: true });
    } catch (error) {
      toast(error.message);
    }
  };
  menu.append(toggle);

  if (!row.builtin) {
    const del = el("button", "source-menu-item danger", "删除源");
    del.onclick = async () => {
      if (!window.confirm(`删除源「${row.name}」？`)) return;
      try {
        await api(`/sources/${encodeURIComponent(row.id)}`, { method: "DELETE" });
        state.browseStale = true;
        renderManage({ keepScroll: true });
      } catch (error) {
        toast(error.message);
      }
    };
    menu.append(del);
  }

  more.append(menu);
  actions.append(more);
  item.append(actions);
  return item;
}

/** 左上角「＋ 添加源」弹出的导入弹层。 */
function openAddSource() {
  const overlay = el("div", "overlay add-overlay");
  const sheet = el("div", "sheet add-sheet");
  const close = el("button", "close", "×");
  close.onclick = () => overlay.remove();
  const done = () => {
    state.browseStale = true;
    overlay.remove();
    renderManage({ keepScroll: true });
  };
  sheet.append(close, renderAddPanel(done));
  overlay.append(sheet);
  overlay.onclick = (event) => {
    if (event.target === overlay) overlay.remove();
  };
  document.body.append(overlay);
}

/** 导入面板：只支持本地 .js 文件或源文件链接，不再贴源码。 */
function renderAddPanel(done) {
  const panel = el("div", "add-panel");
  panel.append(el("h3", null, "导入源"));
  panel.append(
    el("p", "hint", "支持糖葫芦 / CatPaw 单文件源（需包含 home / detail / play，可选 category / search）。"),
  );

  const fileRow = el("div", "import-row");
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".js,text/javascript";
  const fileBtn = el("button", "primary", "导入文件");
  fileBtn.onclick = async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return toast("请选择 .js 源文件");
    fileBtn.disabled = true;
    try {
      const code = await file.text();
      const data = await api("/sources", { method: "POST", body: JSON.stringify({ code }) });
      toast(`已导入 ${data.source.name}`);
      done();
    } catch (error) {
      toast(error.message);
    } finally {
      fileBtn.disabled = false;
    }
  };
  fileRow.append(fileInput, fileBtn);
  panel.append(fileRow);

  const urlRow = el("div", "import-row");
  const urlInput = el("input");
  urlInput.type = "url";
  urlInput.placeholder = "https://example.com/source.js";
  const urlBtn = el("button", "primary", "从链接导入");
  urlBtn.onclick = async () => {
    const url = urlInput.value.trim();
    if (!url) return toast("请填写源文件链接");
    urlBtn.disabled = true;
    try {
      const data = await api("/sources", { method: "POST", body: JSON.stringify({ url }) });
      toast(`已导入 ${data.source.name}`);
      done();
    } catch (error) {
      toast(error.message);
    } finally {
      urlBtn.disabled = false;
    }
  };
  urlRow.append(urlInput, urlBtn);
  panel.append(urlRow);
  panel.append(el("p", "hint", "链接导入后该地址会绑定为此源的更新地址，之后点「更新」即从同一 URL 拉取新版本。"));
  return panel;
}

/* ---------------- 事件 ---------------- */

document.getElementById("tiers").addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-tier]");
  if (!button) return;
  document.querySelectorAll("#tiers button").forEach((node) => node.classList.remove("active"));
  button.classList.add("active");
  state.tier = button.dataset.tier;
  state.activeSource = null;
  try {
    await loadSources();
    await loadHome();
    setView("browse");
  } catch (error) {
    toast(error.message);
  }
});

document.getElementById("searchForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const word = searchInput.value.trim();
  if (!word) return;
  if (!state.sources.length) return toast("先添加一个源");
  state.searchWord = word;
  state.items = [];
  state.searchGroups = [];
  state.page = 1;
  state.hasMore = false;
  if (searchClear) searchClear.classList.remove("hidden");
  setView("browse");
  await loadSearch(1);
});

searchInput.addEventListener("input", () => {
  if (!searchClear) return;
  searchClear.classList.toggle("hidden", !searchInput.value);
});

if (searchClear) {
  searchClear.onclick = () => {
    searchInput.value = "";
    searchClear.classList.add("hidden");
    searchInput.focus();
    if (state.searchWord) loadHome();
  };
}

document.getElementById("manageBtn").addEventListener("click", () => setView("manage"));

tabbar.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-view]");
  if (!button) return;
  setView(button.dataset.view);
});

detailOverlay.addEventListener("click", (event) => {
  if (event.target === detailOverlay) hide(detailOverlay);
});
playerOverlay.addEventListener("click", (event) => {
  if (event.target === playerOverlay) stopPlayer();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!playerOverlay.classList.contains("hidden")) stopPlayer();
  else if (!detailOverlay.classList.contains("hidden")) hide(detailOverlay);
});

document.addEventListener("click", (event) => {
  document.querySelectorAll("details.source-more[open]").forEach((menu) => {
    if (!menu.contains(event.target)) menu.open = false;
  });
});

/* ---------------- 启动 ---------------- */

(async function boot() {
  await loadSettings();
  try {
    await loadSources();
    if (state.sources.length) await loadHome();
    else renderBrowse();
  } catch (error) {
    toast(error.message);
    renderBrowse();
  }
})();

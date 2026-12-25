import path from "node:path";
import { readJson, writeJson } from "./store.mjs";

/**
 * 运行时设置。
 *
 * 落盘 data/settings.json，读时与默认值逐字段合并（缺字段不会导致 undefined）。
 * 六组：playback（播放）/ ui（界面）/ network（缓存与出站）/ proxy（代理）/ sources（源排序与隐藏）/ plugins（插件仓库）。
 *
 * 与 sources.json 的分工：sources.json 存「停用」「是否走代理」这类按源状态，
 * 这里只存用户偏好与全局代理地址，互不覆盖。
 */

const DEFAULTS = {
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
  ui: {
    theme: "auto",
    density: "comfortable",
    showRemarks: true,
  },
  network: {
    segConcurrency: 3,
    imageCacheMB: 64,
    segmentCacheMB: 128,
    segmentCacheTTLMin: 30,
  },
  proxy: {
    // 全局出站代理地址（http / https / socks5），留空表示不配置。
    url: "",
    // 总开关：关掉后所有源一律直连，按源的开关不生效。
    enabled: true,
  },
  sources: {
    order: [],
    hidden: [],
    // 源仓库地址（GitHub 目录或 .json 清单）；项目本体不内置源，启动时从此处拉取。
    repo: "",
  },
  plugins: {
    // 插件仓库地址（GitHub 目录或 .json 清单）；项目本体不内置插件，启动时从此处拉取。
    repo: "",
  },
};

const ENUMS = {
  "ui.theme": ["auto", "dark", "light"],
  "ui.density": ["comfortable", "compact"],
};

const RANGES = {
  "playback.resumeThresholdSec": [0, 300],
  "playback.volume": [0, 1],
  "playback.rate": [0.5, 3],
  "playback.prefetchCount": [0, 60],
  "network.segConcurrency": [1, 8],
  "network.imageCacheMB": [0, 4096],
  "network.segmentCacheMB": [0, 8192],
  "network.segmentCacheTTLMin": [0, 1440],
};

let file = "";
let current = clone(DEFAULTS);
let timer = null;

export function initSettings(dataDir) {
  file = path.join(dataDir, "settings.json");
  return load();
}

async function load() {
  current = normalize(await readJson(file, {}));
  return current;
}

export function getSettings() {
  return current;
}

export function patchSettings(patch) {
  const merged = {};
  for (const group of Object.keys(DEFAULTS)) {
    merged[group] = { ...current[group], ...((patch && patch[group]) || {}) };
  }
  current = normalize(merged);
  scheduleSave();
  return current;
}

export function resetSettings() {
  current = clone(DEFAULTS);
  scheduleSave();
  return current;
}

/* ---------------- 内部 ---------------- */

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalize(raw) {
  const base = clone(DEFAULTS);
  if (!raw || typeof raw !== "object") return base;
  for (const group of Object.keys(base)) {
    const incoming = raw[group];
    if (!incoming || typeof incoming !== "object") continue;
    for (const key of Object.keys(base[group])) {
      base[group][key] = coerce(group + "." + key, incoming[key], base[group][key]);
    }
  }
  return base;
}

function coerce(key, value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (ENUMS[key]) return ENUMS[key].includes(value) ? value : fallback;
  if (typeof fallback === "boolean") return typeof value === "boolean" ? value : fallback;
  if (typeof fallback === "number") {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    const range = RANGES[key];
    if (!range) return num;
    return Math.min(range[1], Math.max(range[0], num));
  }
  if (typeof fallback === "string") {
    const text = String(value).trim();
    // 代理地址必须是受支持的协议，非法值直接丢弃，避免运行时才炸。
    if (key === "proxy.url" && text && !isProxyUrl(text)) return fallback;
    return text;
  }
  if (Array.isArray(fallback)) {
    return Array.isArray(value) ? value.filter((item) => typeof item === "string") : fallback;
  }
  return fallback;
}

export function isProxyUrl(value) {
  return /^(https?|socks5h?|socks4a?):\/\/[^\s/]+/i.test(String(value || "").trim());
}

// 设置改动通常来自拖滑块 / 连点开关，合并写盘避免频繁 IO。
function scheduleSave() {
  if (!file) return;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    writeJson(file, current).catch((error) => {
      console.warn("[settings] 写入失败: " + String(error && error.message));
    });
  }, 300);
  if (typeof timer.unref === "function") timer.unref();
}

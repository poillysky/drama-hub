import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { requestVia } from "./http.mjs";
import { fail } from "./errors.mjs";

/**
 * 远程仓库拉取：源与插件共用。
 * 项目本体不内置业务内容，启动时从这里把仓库里的文件同步到本地缓存目录。
 */

// GitHub 系域名直连在部分网络下会被黑洞（挂满整个超时）：只要配了代理，GitHub 流量统一只走代理。
function isGithubHost(url) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase();
    return host === "github.com" || host.endsWith(".github.com") || host.endsWith("githubusercontent.com");
  } catch {
    return false;
  }
}

/**
 * 拉取远程地址：普通站点先直连、失败或非 2xx 再走代理；
 * GitHub 系域名（更新/同步/图标）配了代理时只走代理，不再尝试直连。
 * 返回带 status / text() 的响应对象；全部通道失败时抛错。
 */
export async function fetchRemote(url, options = {}) {
  const { timeout = 20000, maxBytes = 2 * 1024 * 1024, proxy = "", headers = {} } = options;
  const lanes = [...(proxy ? (isGithubHost(url) ? [proxy] : ["", proxy]) : [""])];
  let last = null;
  for (const lane of lanes) {
    try {
      const res = lane
        ? await requestVia(url, { timeout, maxBytes, headers }, lane)
        : await requestVia(url, { timeout, maxBytes, headers });
      if (res.status >= 200 && res.status < 300) return res;
      last = res;
    } catch (error) {
      last = error;
    }
  }
  if (last && typeof last === "object" && !(last instanceof Error) && "status" in last) return last;
  throw last || fail("UPSTREAM", "下载失败：网络不可达");
}

/**
 * 本地文件与仓库清单里的 sha256(base64) 一致时，直接返回本地内容，跳过网络下载。
 * jsDelivr 的 flat 清单自带同样的 sha256 摘要，启动同步时未变化的源/插件零下载。
 */
export async function readIfHashMatches(file, hash) {
  if (!hash) return null;
  try {
    const buf = await fs.readFile(file);
    if (createHash("sha256").update(buf).digest("base64") !== hash) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

/** 有界并发映射：仓库同步并行下载多个文件，避免逐个走代理把启动拖慢。 */
export async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const size = Math.max(1, Math.min(Number(limit) || 1, items.length || 1));
  const runners = Array.from({ length: size }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 取 2xx 文本，非 2xx 直接抛带状态码的错误。 */
export async function fetchRepoText(url, options = {}) {
  const fetched = await fetchRemote(url, {
    timeout: options.timeout || 20000,
    maxBytes: options.maxBytes || 2 * 1024 * 1024,
    proxy: options.proxy || "",
    headers: options.headers || {},
  });
  if (fetched.status < 200 || fetched.status >= 300) throw new Error("HTTP " + fetched.status);
  return fetched.text();
}

/** 仓库文件下载带重试：代理/网络偶发 socket hang up 时不至于漏掉源或插件。 */
export async function fetchRepoFile(url, options = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await fetchRepoText(url, options);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError;
}

/** 文本内容内容的 sha256(base64)，与仓库清单里的 hash 同格式。 */
export function hashText(text) {
  return createHash("sha256").update(Buffer.from(String(text || ""), "utf8")).digest("base64");
}

/**
 * 按清单 hash 校验的仓库文件下载：raw 域名刚推送后 CDN 可能短暂返回旧内容，
 * 内容与清单不一致时带 cache-bust 查询串重下一次，仍不一致则报错而不是写入旧版本。
 */
export async function fetchRepoVerified(url, options = {}) {
  const expected = String(options.hash || "");
  const code = await fetchRepoFile(url, options);
  if (!expected || hashText(code) === expected) return code;
  const sep = url.includes("?") ? "&" : "?";
  const fresh = await fetchRepoFile(`${url}${sep}t=${Date.now()}`, options);
  if (hashText(fresh) !== expected) throw new Error("下载内容与仓库清单 hash 不一致");
  return fresh;
}

/** 解析清单：数组，元素可为文件名、相对/绝对 URL 或 { url, file, name }。 */
function manifestFiles(data, manifestUrl) {
  const rows = Array.isArray(data) ? data : Array.isArray(data && data.sources) ? data.sources : [];
  const files = [];
  for (const row of rows) {
    const raw = typeof row === "string" ? row : row && typeof row === "object" ? String(row.url || row.file || row.name || "") : "";
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let absolute;
    try {
      absolute = new URL(trimmed, manifestUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(absolute.protocol)) continue;
    files.push({
      name: path.basename(absolute.pathname),
      url: absolute.toString(),
      hash: row && typeof row === "object" && typeof row.hash === "string" ? row.hash : "",
    });
  }
  return files;
}

function parseGithubRepoUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value));
  } catch {
    return null;
  }
  const parts = parsed.pathname.replace(/^\/+/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (parsed.hostname === "raw.githubusercontent.com") {
    if (parts.length < 4) return null;
    return { owner: parts[0], repo: parts[1], branch: parts[2], path: parts.slice(3).join("/") };
  }
  if (parsed.hostname === "github.com") {
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, "");
    if (parts[2] === "tree" && parts.length >= 4) {
      return { owner, repo, branch: parts[3], path: parts.slice(4).join("/") };
    }
    return { owner, repo, branch: "main", path: "" };
  }
  return null;
}

/**
 * 列出仓库目录下的 *.js 文件，按可靠性依次尝试：
 * 1. `.json` 地址直接按清单解析；
 * 2. GitHub 仓库目录：目录内 index.json 清单 → jsDelivr 目录列表（不限流）→ GitHub contents API（可配 GITHUB_TOKEN）。
 *    对应地址：raw.githubusercontent.com/<owner>/<repo>/<branch>/<dir> 或 github.com/<owner>/<repo>[/tree/<branch>/<dir>]。
 */
export async function listRepoFiles(repo, options = {}) {
  const proxy = options.proxy || "";
  if (/\.json(\?|$)/i.test(repo)) {
    return manifestFiles(JSON.parse(await fetchRepoText(repo, { proxy })), repo);
  }
  const gh = parseGithubRepoUrl(repo);
  if (!gh) throw fail("BAD_URL", "不支持的仓库地址（支持 GitHub 目录或 .json 清单）");
  const dir = String(gh.path || "").replace(/^\/+|\/+$/g, "");
  const rawBase = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${gh.branch}` + (dir ? "/" + dir : "");

  // 1) 目录内 index.json 清单 与 2) jsDelivr 目录列表（免 GitHub API 限流）并行探测，省掉串行等待。
  const manifestUrl = rawBase + "/index.json";
  // 清单走 cache-bust 查询串，避免 raw CDN 刚推送后返回旧 hash 导致同步整轮跳过更新。
  const manifestTask = fetchRepoText(`${manifestUrl}?t=${Date.now()}`, { proxy })
    .then((text) => manifestFiles(JSON.parse(text), manifestUrl))
    .catch(() => []);
  const flatTask = (() => {
    const flatUrl = `https://data.jsdelivr.com/v1/package/gh/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}@${encodeURIComponent(gh.branch)}/flat`;
    const prefix = dir ? `/${dir}/` : "/";
    return fetchRepoText(flatUrl, { proxy })
      .then((text) => JSON.parse(text))
      .then((flat) =>
        (Array.isArray(flat && flat.files) ? flat.files : [])
          .map((row) => ({ name: String((row && row.name) || ""), hash: String((row && row.hash) || "") }))
          .filter((row) => row.name.startsWith(prefix) && !row.name.slice(prefix.length).includes("/") && /\.js$/i.test(row.name))
          .map((row) => ({
            name: path.basename(row.name),
            url: `${rawBase}/${row.name.slice(prefix.length)}`,
            hash: row.hash,
          })),
      )
      .catch(() => []);
  })();
  const manifest = await manifestTask;
  if (manifest.length) return manifest;
  const flat = await flatTask;
  if (flat.length) return flat;

  // 3) GitHub contents API（未登录每小时 60 次，可用 GITHUB_TOKEN 提高额度）
  const headers = { Accept: "application/vnd.github+json" };
  const token = String(process.env.GITHUB_TOKEN || "").trim();
  if (token) headers.Authorization = "Bearer " + token;
  const apiPath = dir ? "/" + dir.split("/").map(encodeURIComponent).join("/") : "";
  const api = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}/contents${apiPath}?ref=${encodeURIComponent(gh.branch)}`;
  const rows = JSON.parse(await fetchRepoText(api, { proxy, headers }));
  if (!Array.isArray(rows)) throw new Error("仓库目录响应异常");
  const files = [];
  for (const row of rows) {
    if (!row || row.type !== "file") continue;
    const name = String(row.name || "");
    if (!/\.js$/i.test(name)) continue;
    const url = String(row.download_url || "");
    if (!/^https?:\/\//i.test(url)) continue;
    files.push({ name, url });
  }
  return files;
}

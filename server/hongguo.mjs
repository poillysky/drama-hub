import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { request } from "./kernel/http.mjs";
import { fetchHongguoModel } from "./hongguo-native.mjs";

/**
 * 红果播放：宿主侧 CENC 解密流。
 *
 * 链路：
 *   1) 原生 App 通道（hongguo-native.mjs）取某集 video_list（含 1080P HEVC + CENC 加密）；
 *   2) 每档的 encrypt_info.spade_a 派生 16 字节 AES-128 key；
 *   3) 下载加密 mp4，按 senc 里的 IV 做 CENC-AES-CTR 样本级解密，
 *      同时把 stsd 的 encv/enca 改回 hvc1/avc1/mp4a、删掉 sinf/senc 等保护 box；
 *   4) 明文缓存到系统临时目录，按 Range 回吐给播放器。
 *
 * 本机没有 ffmpeg，所以整条链路是纯 JS（参考实现见 duanju-refs/Veyra/server/hongguo-decrypt.js）。
 */

const CDN_UA =
  "com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const CACHE_DIR = path.join(os.tmpdir(), "drama-hub-hg");
const CACHE_KEEP = 18;
const MAX_DOWNLOAD = 80 * 1024 * 1024;
// 原生播放模型的 CDN 地址有签名时效，短缓存，过期后重新向 App 接口取模型。
const MODEL_TTL = 3 * 60 * 1000;

// quality_type 越小越清晰（40=360p … 1=1080p）；video_meta 缺 definition 时兜底。
const TIER_BY_QUALITY = { 1: "1080p", 10: "720p", 20: "540p", 30: "480p", 40: "360p" };

const modelCache = new Map();
const plainJobs = new Map();

/* ---------------- 取 model ---------------- */

function getModel(vid, proxy = "") {
  const hit = modelCache.get(vid);
  if (hit && Date.now() - hit.at < MODEL_TTL) return hit.value;
  const value = fetchHongguoModel(vid, { proxy: proxy || "" });
  modelCache.set(vid, { at: Date.now(), value: value });
  value.catch(() => {
    const row = modelCache.get(vid);
    if (row && row.value === value) modelCache.delete(vid);
  });
  if (modelCache.size > 64) modelCache.delete(modelCache.keys().next().value);
  return value;
}

function definitionOf(row) {
  const meta = (row && row.video_meta) || {};
  const def = String(meta.definition || "").trim();
  if (def) return def;
  return TIER_BY_QUALITY[Number(row && row.quality_type)] || "360p";
}

/** 档位从高到低；wanted 命中时提到最前。 */
function orderedRows(model, wanted) {
  const list = Array.isArray(model && model.video_list) ? model.video_list : [];
  const rows = list
    .filter((row) => row && /^https?:\/\//i.test(String(row.main_url || row.backup_url || "")))
    .filter((row) => !/bytevc2|bvc2/i.test(String((row.video_meta && row.video_meta.codec_type) || "")))
    .sort((a, b) => Number(a.quality_type) - Number(b.quality_type));
  const want = String(wanted || "").trim();
  if (!want) return rows;
  const first = rows.find((row) => definitionOf(row) === want);
  if (!first) return rows;
  return [first].concat(rows.filter((row) => row !== first));
}

/** 给 /api/play 用：确认原生 App 模型可用并给出实际档位（前端清晰度角标）。 */
export async function resolveHongguoTier(vid, wanted = "", proxy = "") {
  if (!/^\d+$/.test(String(vid || ""))) throw new Error("vid 非法");
  const model = await getModel(vid, proxy);
  const rows = orderedRows(model, wanted);
  if (!rows.length) throw new Error("没有返回可解密的档位");
  return definitionOf(rows[0]);
}

/* ---------------- key 派生 ---------------- */

function popcount(n) {
  let c = 0;
  while (n) {
    n &= n - 1;
    c++;
  }
  return c;
}

/**
 * spade_a → 16 字节内容密钥。
 * 新算法（guoapp hongguoContentKey）优先，失败兜底旧 MediaCrypto 算法。
 */
export function deriveKey(value) {
  const raw = Buffer.from(String(value || ""), "base64");
  if (raw.length < 3) throw new Error("spade_a 过短");
  try {
    const tagLength = (raw[0] ^ raw[1] ^ raw[2]) - 48;
    const contentLength = raw.length - tagLength - 1;
    if (tagLength < 1 || contentLength < 33 || contentLength >= raw.length) throw new Error("结构不匹配");
    const seed = raw[raw.length - tagLength - 2] ^ raw[raw.length - tagLength - 1];
    const tagBytes = Buffer.alloc(tagLength);
    for (let i = 0; i < tagLength; i++) tagBytes[i] = raw[raw.length - tagLength + i] ^ seed;
    const tagStr = tagBytes.toString("utf8");
    if (tagStr === "app_v2" || tagStr === "web_v2") throw new Error("不支持的新格式");
    const decoded = Buffer.alloc(contentLength);
    let prevEven = 250;
    let prevOdd = 85;
    for (let idx = 0; idx < contentLength; idx++) {
      const cur = raw[1 + idx];
      const prev = (idx & 1) === 0 ? prevEven : prevOdd;
      if ((idx & 1) === 0) prevEven = cur;
      else prevOdd = cur;
      decoded[idx] = ((prev ^ cur) - 21 - popcount(idx)) & 0xff;
    }
    const c0 = decoded[0];
    const padding = c0 >= 0x30 && c0 <= 0x39 ? c0 - 0x30 : c0 >= 0x61 && c0 <= 0x7a ? c0 - 0x61 + 10 : null;
    if (padding === null) throw new Error("padding 非法");
    if (contentLength - padding - 1 !== 32) throw new Error("key 长度异常");
    const key = Buffer.from(decoded.toString("ascii", 1, 33), "hex");
    if (key.length !== 16) throw new Error("key 解码异常");
    return key;
  } catch (newError) {
    const length = Math.min(raw.length - ((raw[0] ^ raw[1] ^ raw[2]) & 0xff) + 47, raw.length - 1);
    if (length < 33) throw new Error("spade_a 内容密钥长度异常: " + newError.message);
    const work = Buffer.from(raw.subarray(1, 1 + length));
    let a = 85;
    let b = 246;
    for (let i = 0; i < work.length; i++) {
      const old = work[i] & 0xff;
      const previous = (i & 1) !== 0 ? a : b;
      if ((i & 1) !== 0) a = old;
      else b = old;
      work[i] = (-21 - popcount(i) + (previous ^ old)) & 0xff;
    }
    const key = Buffer.from(work.subarray(1, 33).toString("ascii"), "hex");
    if (key.length !== 16) throw new Error("spade_a 内容密钥长度异常");
    return key;
  }
}

/* ---------------- CENC 解密 ---------------- */

/** AES-128-CTR 样本解密：keystream = AES-ECB(IV(8B) || BE64(块序号))。 */
function decryptSample(key, nonce, cipher) {
  const blocks = Math.ceil(cipher.length / 16);
  const input = Buffer.alloc(blocks * 16);
  for (let i = 0; i < blocks; i++) {
    nonce.copy(input, i * 16, 0, 8);
    // CENC（ISO 23001-7）：counter block = IV(8B) || BE64(块序号)，即块序号落最后 4 字节。
    input.writeUInt32BE(0, i * 16 + 8);
    input.writeUInt32BE(i, i * 16 + 12);
  }
  const ecb = crypto.createCipheriv("aes-128-ecb", key, null);
  ecb.setAutoPadding(false);
  const stream = Buffer.concat([ecb.update(input), ecb.final()]);
  const out = Buffer.allocUnsafe(cipher.length);
  for (let i = 0; i < cipher.length; i++) out[i] = cipher[i] ^ stream[i];
  return out;
}

const CONTAINER_BOXES = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta", "meta"]);
const STRIP_BOXES = new Set(["senc", "saio", "saiz", "sgpd", "sbgp"]);

function parseBoxes(data, start, end) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.toString("latin1", off + 4, off + 8);
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) break;
    const children = CONTAINER_BOXES.has(typ) ? parseBoxes(data, off + hdr, off + size) : null;
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  return boxes;
}

function walkStbl(boxes, out) {
  for (const box of boxes) {
    if (box.typ === "stbl") out.push(box);
    if (box.children) walkStbl(box.children, out);
  }
}

/** stsd 补丁：encv→hvc1/avc1、enca→mp4a，并删掉 sinf。 */
function patchStsd(box, data, patches) {
  if (box.typ === "stsd") {
    const content = box.off + 8;
    const count = data.readUInt32BE(content + 4);
    let p = content + 8;
    const chunks = [];
    for (let e = 0; e < count; e++) {
      if (p + 8 > box.off + box.size) break;
      const entrySize = data.readUInt32BE(p);
      const entryType = data.toString("latin1", p + 4, p + 8);
      if (entryType === "encv" || entryType === "enca") {
        const hdrSize = entryType === "encv" ? 78 : 28;
        let newType;
        if (entryType === "encv") {
          let isH265 = false;
          let q = p + 8 + hdrSize;
          while (q + 8 <= p + entrySize) {
            const s = data.readUInt32BE(q);
            const t = data.toString("latin1", q + 4, q + 8);
            if (t === "hvcC") {
              isH265 = true;
              break;
            }
            if (t === "avcC") break;
            if (s < 8) break;
            q += s;
          }
          newType = isH265 ? "hvc1" : "avc1";
        } else {
          newType = "mp4a";
        }
        const parts = [Buffer.alloc(4), Buffer.from(newType, "latin1"), data.subarray(p + 8, p + 8 + hdrSize)];
        let q = p + 8 + hdrSize;
        while (q + 8 <= p + entrySize) {
          let s = data.readUInt32BE(q);
          const t = data.toString("latin1", q + 4, q + 8);
          if (s === 1) s = Number(data.readBigUInt64BE(q + 8));
          else if (s === 0) s = p + entrySize - q;
          if (s < 8) break;
          if (t !== "sinf") parts.push(data.subarray(q, q + s));
          q += s;
        }
        const full = Buffer.concat(parts);
        full.writeUInt32BE(full.length, 0);
        chunks.push(full);
      } else {
        chunks.push(data.subarray(p, p + entrySize));
      }
      p += entrySize;
    }
    const hdrLen = content + 8 - box.off;
    const entries = Buffer.concat(chunks);
    const result = Buffer.alloc(hdrLen + entries.length);
    data.copy(result, 0, box.off, box.off + hdrLen);
    entries.copy(result, hdrLen);
    result.writeUInt32BE(result.length, 0);
    result.writeUInt32BE(count, 12);
    patches.set(box.off, result);
  }
  if (box.children) for (const child of box.children) patchStsd(child, data, patches);
}

function rebuildBox(box, data, patches) {
  if (!box.children) return patches.get(box.off) || data.subarray(box.off, box.off + box.size);
  const bodyParts = [];
  for (const child of box.children) {
    if (STRIP_BOXES.has(child.typ)) continue;
    bodyParts.push(rebuildBox(child, data, patches));
  }
  const body = Buffer.concat(bodyParts);
  if (box.hdr === 8) {
    const hdr = Buffer.alloc(8);
    hdr.writeUInt32BE(8 + body.length, 0);
    data.copy(hdr, 4, box.off + 4, box.off + 8);
    return Buffer.concat([hdr, body]);
  }
  const hdr = Buffer.alloc(16);
  hdr.writeUInt32BE(1, 0);
  data.copy(hdr, 4, box.off + 4, box.off + 8);
  hdr.writeBigUInt64BE(BigInt(16 + body.length), 8);
  return Buffer.concat([hdr, body]);
}

/** moov 缩短后，stco/co64 里的绝对偏移要整体左移 delta。 */
function shiftChunkOffsets(box, data, delta) {
  if (box.typ === "stco" || box.typ === "co64") {
    const count = data.readUInt32BE(box.off + 12);
    if (box.typ === "stco") {
      for (let i = 0; i < count; i++) {
        const at = box.off + 16 + i * 4;
        const v = data.readUInt32BE(at);
        if (v >= delta) data.writeUInt32BE(v - delta, at);
      }
    } else {
      for (let i = 0; i < count; i++) {
        const at = box.off + 16 + i * 8;
        const v = data.readBigUInt64BE(at);
        if (v >= BigInt(delta)) data.writeBigUInt64BE(v - BigInt(delta), at);
      }
    }
  }
  if (box.children) for (const child of box.children) shiftChunkOffsets(child, data, delta);
}

/**
 * 输入加密 mp4，返回明文 mp4 的分片（原地改样本，再重建 moov）。
 * 调用方按分片顺序写盘即可，不必把整片拼成一块连续大 Buffer（1080P 单片可达数十 MB）。
 */
export function decryptMp4Parts(data, key) {
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find((box) => box.typ === "moov");
  if (!moov) throw new Error("未找到 moov box，不是有效的红果加密视频");

  const stbls = [];
  walkStbl(top, stbls);

  for (const stbl of stbls) {
    const children = {};
    for (const child of stbl.children || []) children[child.typ] = child;
    const stsz = children.stsz;
    const stco = children.stco || children.co64;
    const stsc = children.stsc;
    const senc = children.senc;
    if (!stsz || !stco || !stsc) continue;

    const fixedSize = data.readUInt32BE(stsz.off + 12);
    const sampleCount = data.readUInt32BE(stsz.off + 16);
    const sizes = [];
    if (fixedSize === 0) {
      for (let i = 0; i < sampleCount; i++) sizes.push(data.readUInt32BE(stsz.off + 20 + i * 4));
    } else {
      for (let i = 0; i < sampleCount; i++) sizes.push(fixedSize);
    }

    const isCo64 = stco.typ === "co64";
    const chunkCount = data.readUInt32BE(stco.off + 12);
    const chunkOffsets = [];
    if (isCo64) {
      for (let i = 0; i < chunkCount; i++) chunkOffsets.push(Number(data.readBigUInt64BE(stco.off + 16 + i * 8)));
    } else {
      for (let i = 0; i < chunkCount; i++) chunkOffsets.push(data.readUInt32BE(stco.off + 16 + i * 4));
    }

    const stscCount = data.readUInt32BE(stsc.off + 12);
    const stscTab = [];
    for (let i = 0; i < stscCount; i++) {
      stscTab.push([data.readUInt32BE(stsc.off + 16 + i * 12), data.readUInt32BE(stsc.off + 20 + i * 12)]);
    }

    const ivs = [];
    if (senc) {
      const sencCount = data.readUInt32BE(senc.off + 12);
      const sencFlags = data.readUInt32BE(senc.off + 8);
      let ivSize = 8;
      let ivStart;
      if ((sencFlags & 0x2) !== 0) {
        ivSize = data[senc.off + 16];
        ivStart = senc.off + 17;
      } else {
        ivStart = senc.off + 16;
      }
      for (let i = 0; i < sencCount; i++) ivs.push(data.subarray(ivStart + i * ivSize, ivStart + (i + 1) * ivSize));
    }

    const samplesPerChunk = new Map();
    for (let i = 0; i < stscTab.length; i++) {
      const firstChunk = stscTab[i][0];
      const spc = stscTab[i][1];
      const next = i + 1 < stscTab.length ? stscTab[i + 1][0] : chunkCount + 1;
      for (let ci = firstChunk - 1; ci < next - 1; ci++) samplesPerChunk.set(ci, spc);
    }

    const sampleOffsets = [];
    let si = 0;
    for (let ci = 0; ci < chunkCount; ci++) {
      let off = chunkOffsets[ci];
      const spc = samplesPerChunk.get(ci) || 1;
      for (let j = 0; j < spc; j++) {
        if (si >= sampleCount) break;
        sampleOffsets.push(off);
        off += sizes[si];
        si++;
      }
    }

    for (let i = 0; i < sampleOffsets.length; i++) {
      const off = sampleOffsets[i];
      const size = sizes[i];
      if (off + size > total || i >= ivs.length) continue;
      const nonce = ivs[i].subarray(0, 8);
      decryptSample(key, nonce, data.subarray(off, off + size)).copy(data, off);
    }
  }

  const patches = new Map();
  for (const box of top) patchStsd(box, data, patches);

  const newMoov = rebuildBox(moov, data, patches);
  const delta = moov.size - newMoov.length;
  for (const box of top) shiftChunkOffsets(box, data, delta);
  const finalMoov = rebuildBox(moov, data, patches);

  const parts = [];
  let off = 0;
  while (off < total) {
    let size = data.readUInt32BE(off);
    const typ = data.toString("latin1", off + 4, off + 8);
    if (size === 1) size = Number(data.readBigUInt64BE(off + 8));
    else if (size === 0) size = total - off;
    parts.push(typ === "moov" ? finalMoov : data.subarray(off, off + size));
    off += size;
  }
  return parts;
}

/** 兼容旧调用：返回整片连续 Buffer。 */
export function decryptMp4(data, key) {
  return Buffer.concat(decryptMp4Parts(data, key));
}

/* ---------------- 下载 / 缓存 ---------------- */

async function download(url, proxy) {
  const headers = { "User-Agent": CDN_UA, Accept: "*/*", "Accept-Encoding": "identity" };
  const lanes = proxy ? [proxy, ""] : [""];
  let last = null;
  for (const lane of lanes) {
    try {
      const res = await request(url, { headers, timeout: 60000, maxBytes: MAX_DOWNLOAD, proxy: lane });
      if (res.status >= 200 && res.status < 300 && res.body.length) return res;
      last = new Error("上游返回 HTTP " + res.status);
    } catch (error) {
      last = error;
    }
  }
  throw last || new Error("下载失败");
}

async function trimCache(keep = CACHE_KEEP) {
  let names = [];
  try {
    names = await fs.readdir(CACHE_DIR);
  } catch {
    return;
  }
  const rows = [];
  for (const name of names) {
    if (!name.endsWith(".mp4")) continue;
    const full = path.join(CACHE_DIR, name);
    const stat = await fs.stat(full).catch(() => null);
    if (stat) rows.push({ full, mtime: stat.mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  for (const row of rows.slice(keep)) await fs.unlink(row.full).catch(() => {});
}

async function buildPlain(proxy, vid, row) {
  const tier = definitionOf(row);
  const candidates = [row.main_url, row.backup_url, ...(Array.isArray(row.backup_url_list) ? row.backup_url_list : [])]
    .map((value) => String(value || ""))
    .filter((value, index, list) => /^https?:\/\//i.test(value) && list.indexOf(value) === index);
  if (!candidates.length) throw new Error("缺少播放地址");
  const enc = row.encrypt_info || {};
  if (!enc.encrypt || !enc.spade_a) throw new Error("该档位不是可解密的 CENC 流");

  let res = null;
  let downloadError = null;
  for (const candidate of candidates) {
    try {
      res = await download(candidate, proxy);
      break;
    } catch (error) {
      downloadError = error;
    }
  }
  if (!res) throw downloadError || new Error("下载失败");
  const expected = Number((row.video_meta && row.video_meta.size) || 0);
  if (expected && Math.abs(res.body.length - expected) > 1024) {
    throw new Error("下载体积不符（" + res.body.length + " ≠ " + expected + "）");
  }

  const key = deriveKey(enc.spade_a);
  // res.body 是本请求独占的 Buffer，解密只原地改样本；明文按 box 分片直接写盘，
  // 峰值内存从「输入 + 拼接结果」两份整片降到一份。
  const parts = decryptMp4Parts(res.body, key);
  const size = parts.reduce((sum, part) => sum + part.length, 0);

  const dst = path.join(CACHE_DIR, vid + "-" + tier + ".mp4");
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const tmp = dst + "." + process.pid + ".tmp";
  const handle = await fs.open(tmp, "w");
  try {
    for (const part of parts) await handle.write(part);
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
  await handle.close();
  await fs.rename(tmp, dst);
  await trimCache();
  return { path: dst, tier, size };
}

/** 确保某集某档位的明文已就绪；同集并发只跑一次。 */
export function ensurePlain(vid, tier = "", proxy = "") {
  const key = vid + ":" + (tier || "auto");
  const running = plainJobs.get(key);
  if (running) return running;

  const job = (async () => {
    const model = await getModel(vid, proxy);
    const rows = orderedRows(model, tier);
    if (!rows.length) throw new Error("没有返回可解密的档位");
    let last = null;
    for (const row of rows) {
      const def = definitionOf(row);
      const cached = path.join(CACHE_DIR, vid + "-" + def + ".mp4");
      const stat = await fs.stat(cached).catch(() => null);
      if (stat && stat.size > 1024) return { path: cached, tier: def, size: stat.size };
      try {
        return await buildPlain(proxy, vid, row);
      } catch (error) {
        last = error;
      }
    }
    throw last || new Error("没有可解密的档位");
  })();

  plainJobs.set(key, job);
  job.catch(() => {}).finally(() => plainJobs.delete(key));
  return job;
}

/**
 * 手动重置：清掉该集的模型缓存与该集所有明文缓存。
 * 下次请求重新取原生 App 模型（仍从最高可用档起试）。
 */
export async function resetHongguo(vid) {
  const id = String(vid || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("vid 非法");
  modelCache.delete(id);
  for (const key of plainJobs.keys()) {
    if (key.startsWith(id + ":")) plainJobs.delete(key);
  }
  let names = [];
  try {
    names = await fs.readdir(CACHE_DIR);
  } catch {
    return { removed: 0 };
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(id + "-") || !name.endsWith(".mp4")) continue;
    await fs.unlink(path.join(CACHE_DIR, name)).catch(() => {});
    removed += 1;
  }
  return { removed };
}

/* ---------------- HTTP ---------------- */

function sendText(res, status, message) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(message);
}

async function serveFile(req, res, file) {
  const stat = await fs.stat(file);
  const total = stat.size;
  const headers = {
    "content-type": "video/mp4",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
    "access-control-allow-origin": "*",
  };

  let start = 0;
  let end = total - 1;
  let status = 200;
  const raw = String(req.headers.range || "").trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(raw);
  if (match) {
    if (match[1] === "" && match[2] !== "") {
      start = Math.max(0, total - Number(match[2]));
    } else if (match[1] !== "") {
      start = Number(match[1]);
      if (match[2] !== "") end = Number(match[2]);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.writeHead(416, { "content-range": "bytes */" + total });
      return res.end();
    }
    end = Math.min(end, total - 1);
    status = 206;
    headers["content-range"] = "bytes " + start + "-" + end + "/" + total;
  }
  headers["content-length"] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD") return res.end();

  const stream = createReadStream(file, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

/**
 * GET /api/hg/stream?vid=<分集 vid>&tier=<可选 1080p…360p>
 * 首次请求会取流+下载+解密（较慢），之后直接读临时目录缓存。
 */
export async function handleHongguoStream(req, res, url, { proxy = "" } = {}) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { allow: "GET, HEAD" });
    return res.end();
  }
  const vid = String(url.searchParams.get("vid") || "").trim();
  if (!/^\d+$/.test(vid)) return sendText(res, 400, "缺少有效的 vid");
  const tier = String(url.searchParams.get("tier") || "").trim();

  let plain;
  try {
    plain = await ensurePlain(vid, tier, proxy);
  } catch (error) {
    // 原生 App 取流/解密全部失败：官网公开 360P 作为最后兜底（302 让播放器直接跟随）。
    const message = String((error && error.message) || error);
    console.warn("[hongguo] 原生流失败，回落官网 360P: " + message);
    res.writeHead(302, {
      location: "https://hongguoduanju.com/video/public/" + encodeURIComponent(vid) + "/360p.mp4",
      "cache-control": "no-store",
    });
    return res.end();
  }

  try {
    await serveFile(req, res, plain.path);
  } catch (error) {
    if (!res.headersSent) sendText(res, 500, "读取缓存失败：" + String((error && error.message) || error));
    else res.destroy();
  }
}

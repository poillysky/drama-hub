import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { request } from "./kernel/http.mjs";
import { signPlayer } from "./hongguo-sign.mjs";

/**
 * 红果原生 App 取流：匿名设备注册 + video_tab GET 取播放模型。
 *
 * 2026-12-18 起 POST video_model 全链回 200 空包，video_tab GET + player 签名仍可用；
 * 每台匿名设备基本只有一次有效模型额度，失败/额度耗尽时自动换新设备重试。
 * 返回值结构与旧 worker-a `/play` 的 model 一致（video_list[] + encrypt_info.spade_a），
 * 后续下载与 CENC 解密由 server/hongguo.mjs 复用。
 */

const REGISTER_URL =
  "https://log5-applog-lf.fqnovel.com/service/2/device_register/?tt_data=a&cronet_version=8d40f833_2026-03-03&ttnet_version=4.2.243.31-douyin&use_store_region_cookie=1";
const KDF_SALT = Buffer.from(
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
  "hex",
);
const PLAYBACK_UA =
  "com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const VIDEO_UA =
  "com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";

const TAB_APIS = [
  "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/",
  "https://api5-normal-hl.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/",
  "https://api5-normal-lf.fqnovel.com/reading/bookapi/video_tab/multi_video_model/v1/",
];
const TAB_QUERY = {
  aid: "8662",
  app_name: "novelread",
  version_code: "74332",
  version_name: "7.4.3.32",
  channel: "vivo_8662_64",
  device_platform: "android",
  device_type: "PGT-AN10",
  os_version: "12",
  update_version_code: "74332",
};

const MAX_DEVICE_ATTEMPTS = 3;

function pythonUrlEncode(values) {
  const encode = (item) =>
    encodeURIComponent(String(item == null ? "" : item)).replace(
      /[!'()]/g,
      (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
    );
  return Object.entries(values)
    .map(([key, value]) => encode(key) + "=" + encode(value))
    .join("&");
}

function createRegistrationRequest() {
  const now = Date.now();
  const cdid = crypto.randomUUID();
  const header = {
    display_name: "红果免费短剧",
    update_version_code: 74332,
    manifest_version_code: 74332,
    app_version_minor: "7.4.3.32",
    aid: 8662,
    channel: "update_64",
    package: "com.phoenix.read",
    app_version: "7.4.3.32",
    version_code: 74332,
    sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
    sdk_target_version: 29,
    git_hash: "3a88f4e",
    os: "Android",
    os_version: "16",
    os_api: 36,
    device_model: "25053RT47C",
    device_brand: "Redmi",
    device_manufacturer: "Redmi",
    cpu_abi: "arm64-v8a",
    release_build: "b5e187f",
    density_dpi: 520,
    display_density: "mdpi",
    resolution: "1280x2772",
    language: "zh",
    timezone: 8,
    access: "wifi",
    not_request_sender: 0,
    carrier: "CHINA MOBILE",
    mcc_mnc: "46000",
    rom: "eng.root.20231116.160340",
    rom_version: "W528JS release-keys",
    cdid,
    sig_hash: "56a962410c494bbaf0b58dba20cae56f",
    openudid: crypto.randomBytes(8).toString("hex"),
    clientudid: crypto.randomUUID(),
    ipv6_list: [],
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    sim_region: "cn",
    sim_serial_number: [],
    oaid_may_support: false,
    req_id: crypto.randomUUID(),
    device_platform: "android",
    custom: {
      account_region_src: "fallback",
      account_region: "cn",
      host_bit: 64,
      dragon_device_type: "phone",
    },
    pre_installed_channel: "",
    apk_first_install_time: now,
    is_system_app: 0,
    sdk_flavor: "china",
    guest_mode: 0,
  };
  const compressed = gzipSync(Buffer.from(JSON.stringify({ magic_tag: "ss_app_log", header, _gen_time: now })));
  const random = crypto.randomBytes(32);
  const derived = crypto
    .createHash("sha512")
    .update(Buffer.concat([crypto.createHash("sha512").update(random).digest(), KDF_SALT]))
    .digest();
  const cipher = crypto.createCipheriv("aes-128-cbc", derived.subarray(0, 16), derived.subarray(16, 32));
  const plaintext = Buffer.concat([crypto.createHash("sha512").update(compressed).digest(), compressed]);
  const data = Buffer.concat([
    Buffer.from("746305100000", "hex"),
    random,
    cipher.update(plaintext),
    cipher.final(),
  ]);
  const headers = {
    "User-Agent": PLAYBACK_UA,
    Accept: "application/json",
    "Content-Type": "application/octet-stream;tt-data=a",
    "log-encode-type": "gzip",
    "x-ss-dp": "8662",
    "x-ss-req-ticket": String(now),
    "x-vc-bdturing-sdk-version": "4.0.3.cn",
    lc: "101",
    "sdk-version": "2",
    "passport-sdk-version": "5051452",
    "x-neptune": "-8|50:51:59:30:40:47:49:39",
    "x-ss-stub": crypto.createHash("md5").update(data).digest("hex").toUpperCase(),
  };
  return { cdid, data, headers };
}

function deviceIdOf(json, name) {
  const preferred = json && json[`${name}_str`];
  const value = preferred === undefined || preferred === null || preferred === "" ? json && json[name] : preferred;
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : "";
  return typeof value === "string" && /^\d{1,30}$/.test(value) && /[1-9]/.test(value) ? value : "";
}

function parseCookieHeader(setCookie, iid) {
  const rows = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const pairs = [];
  const seen = new Set();
  for (const row of rows) {
    const first = String(row || "").split(";")[0].trim();
    if (!first || !first.includes("=")) continue;
    const key = first.slice(0, first.indexOf("=")).trim();
    if (!key || key.toLowerCase() === "ttreq" || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    pairs.push(first);
  }
  const has = (name) => seen.has(name.toLowerCase());
  if (!has("install_id") && iid) pairs.push("install_id=" + iid);
  if (!has("store-region-src")) pairs.push("store-region-src=did");
  if (!has("store-region")) pairs.push("store-region=cn-bj");
  return pairs.join("; ");
}

async function registerDevice(proxy) {
  const { cdid, data, headers } = createRegistrationRequest();
  const res = await request(REGISTER_URL, {
    method: "POST",
    headers,
    body: data,
    timeout: 15000,
    maxBytes: 1 << 20,
    proxy,
  });
  if (res.status < 200 || res.status >= 300) throw new Error("红果设备注册 HTTP " + res.status);
  let json;
  try {
    json = JSON.parse(res.text());
  } catch {
    throw new Error("红果设备注册返回格式异常");
  }
  const deviceId = deviceIdOf(json, "device_id");
  const iid = deviceIdOf(json, "install_id") || deviceIdOf(json, "iid");
  if (!deviceId || !iid) throw new Error("红果设备注册未返回有效身份");
  return {
    device_id: deviceId,
    iid,
    cdid,
    cookie: parseCookieHeader(res.headers["set-cookie"], iid),
    created_at: Date.now(),
  };
}

function buildTabRequest(vid, device) {
  const ticket = Date.now();
  const ts = Math.floor(ticket / 1000);
  const query = pythonUrlEncode({
    ...TAB_QUERY,
    iid: device.iid,
    cdid: device.cdid,
    device_id: device.device_id,
    video_id: String(vid),
    video_id_type: "0",
    device_level: "1",
    need_all_video_definition: "1",
    need_mp4_align: "0",
    use_os_player: "0",
    video_platform: "1024",
    source: "0",
    from_video_id: "",
    ts,
    _rticket: ticket,
  });
  return {
    query,
    headers: {
      "User-Agent": VIDEO_UA,
      Accept: "application/json; charset=utf-8,application/x-protobuf",
      "Content-Type": "application/json; charset=UTF-8",
      "sdk-version": "2",
      "x-xs-from-web": "0",
      "passport-sdk-version": "5051452",
      "x-ss-dp": TAB_QUERY.aid,
      Cookie: device.cookie,
      ...signPlayer({ query, ts }),
    },
  };
}

function cleanUrl(value) {
  return String(value || "").replace(/\\\//g, "/").replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
}

function decryptSpadeUrl(value, seed) {
  const raw = Buffer.from(String(value || ""), "base64");
  if (raw.length < 20 || raw[0] !== 0xa8 || raw[2] !== 0x01 || raw[3] !== 0x00) {
    throw new Error("spade URL 格式异常");
  }
  const cipherLength = Math.floor((raw.length - 4) / 16) * 16;
  if (!cipherLength) throw new Error("spade URL 密文过短");
  const constants = Buffer.from(
    "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
    "hex",
  );
  const h1 = crypto.createHash("sha512").update(seed).digest();
  const h2 = crypto.createHash("sha512").update(Buffer.concat([h1, constants])).digest();
  const decipher = crypto.createDecipheriv("aes-128-cbc", h2.subarray(0, 16), h2.subarray(16, 32));
  decipher.setAutoPadding(false);
  let plaintext = Buffer.concat([decipher.update(raw.subarray(4, 4 + cipherLength)), decipher.final()]);
  if (plaintext.length) {
    const pad = plaintext[plaintext.length - 1];
    if (pad >= 1 && pad <= 16 && pad <= plaintext.length) plaintext = plaintext.subarray(0, plaintext.length - pad);
  }
  while (plaintext.length && plaintext[plaintext.length - 1] === 0) {
    plaintext = plaintext.subarray(0, plaintext.length - 1);
  }
  return plaintext.toString("utf8");
}

function parseFallbackUrl(value) {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && parsed.fallback_api) return String(parsed.fallback_api);
    } catch {}
    return value;
  }
  if (Array.isArray(value)) return String(value[0] || "");
  if (value && value.fallback_api) return String(value.fallback_api);
  return "";
}

async function finalizeModel(model, device, proxy) {
  let rows = Array.isArray(model.video_list) ? model.video_list : Object.values(model.video_list || {});
  if (!rows.length && model.fallback_api) {
    const fallback = parseFallbackUrl(model.fallback_api);
    if (fallback) {
      const res = await request(fallback, {
        headers: { "User-Agent": VIDEO_UA, Cookie: device.cookie },
        timeout: 15000,
        maxBytes: 4 << 20,
        proxy,
      });
      if (res.status >= 200 && res.status < 300) {
        try {
          const outer = JSON.parse(res.text());
          const info = (outer.video_info && outer.video_info.data) || outer.data || outer;
          if (info && info.video_list) {
            model = { ...model, video_list: info.video_list, key_seed: info.key_seed || model.key_seed };
            rows = Array.isArray(info.video_list) ? info.video_list : Object.values(info.video_list || {});
          }
        } catch {}
      }
    }
  }
  if (!rows.length) return null;

  const seed = model.key_seed ? Buffer.from(String(model.key_seed), "base64") : null;
  const fixUrl = (candidate) => {
    const raw = cleanUrl(candidate);
    if (!raw || /^https?:\/\//i.test(raw)) return raw;
    if (!seed) return raw;
    try {
      return decryptSpadeUrl(raw, seed);
    } catch {
      return raw;
    }
  };
  const normalized = rows
    .filter(Boolean)
    .map((row) => ({
      ...row,
      main_url: fixUrl(row.main_url),
      backup_url: fixUrl(row.backup_url),
      backup_url_list: Array.isArray(row.backup_url_list) ? row.backup_url_list.map(fixUrl) : row.backup_url_list,
    }))
    .filter((row) => /^https?:\/\//i.test(String(row.main_url || row.backup_url || "")));
  if (!normalized.length) return null;
  return { ...model, video_list: normalized };
}

function extractEntry(json, vid) {
  const data = json && json.data && typeof json.data === "object" ? json.data : {};
  const maps = [data.video_model_data, data].filter((map) => map && typeof map === "object");
  for (const map of maps) {
    const entry = map[vid];
    if (!entry) continue;
    let model = entry.video_model !== undefined ? entry.video_model : entry;
    if (typeof model === "string") {
      try {
        model = JSON.parse(model);
      } catch {
        continue;
      }
    }
    if (model && typeof model === "object") return model;
  }
  if (data.video_model) {
    let model = data.video_model;
    if (typeof model === "string") {
      try {
        model = JSON.parse(model);
      } catch {
        return null;
      }
    }
    return model && typeof model === "object" ? model : null;
  }
  return null;
}

export async function fetchHongguoModel(vid, { proxy = "" } = {}) {
  const id = String(vid || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("红果分集 vid 非法");
  let lastError = null;
  for (let attempt = 0; attempt < MAX_DEVICE_ATTEMPTS; attempt++) {
    let device;
    try {
      device = await registerDevice(proxy);
    } catch (error) {
      lastError = error;
      continue;
    }
    for (const api of TAB_APIS) {
      const { query, headers } = buildTabRequest(id, device);
      try {
        const res = await request(api + "?" + query, {
          headers,
          timeout: 15000,
          maxBytes: 4 << 20,
          proxy,
        });
        if (res.status !== 200) {
          lastError = new Error("红果 video_tab HTTP " + res.status);
          continue;
        }
        const text = res.text();
        if (!text.trim()) {
          lastError = new Error("红果 video_tab 空响应");
          continue;
        }
        let json;
        try {
          json = JSON.parse(text);
        } catch {
          lastError = new Error("红果 video_tab 返回非 JSON");
          continue;
        }
        const code = Number(json.Code !== undefined ? json.Code : json.code || 0);
        if (code !== 0) {
          lastError = new Error("红果 video_tab 业务拒绝 code=" + code);
          continue;
        }
        const rawModel = extractEntry(json, id);
        if (!rawModel) {
          lastError = new Error("红果 video_tab 未返回本集模型");
          continue;
        }
        const model = await finalizeModel(rawModel, device, proxy);
        if (model) return model;
        lastError = new Error("红果 video_tab 模型没有可播放档位");
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new Error("红果原生 App 取流失败：" + String((lastError && lastError.message) || "未知错误"));
}

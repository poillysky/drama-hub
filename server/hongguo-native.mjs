import crypto from "node:crypto";
import { request } from "./kernel/http.mjs";
import { signPlayerHeaders, playerBranch } from "./hongguo-sign.mjs";

/**
 * 红果原生 App 取流：匿名设备注册 + video_model POST 取播放模型。
 *
 * 2026-12-27 起旧版 video_tab / x-argus 签名链返回 200 空包，改用新版 App 协议：
 * - 设备注册：/service/2/device_register/ 明文 JSON，携带新设备档案与 device_token/egdi；
 * - 播放模型：/novel/player/video_model/v1/ POST，X-Khronos / X-Helios / X-Medusa 签名，
 *   并用 _rticket 偏移命中 selector=12 的签名分支；
 * - 新设备档案沿用 Redmi 25053RT47C / Android 16 / App 7.4.9.32。
 * 每台匿名设备基本只有一次有效模型额度，失败时自动换新设备重试。
 * 返回值结构与旧 worker-a `/play` 的 model 一致（video_list[] + encrypt_info.spade_a），
 * 后续下载与 CENC 解密由 server/hongguo.mjs 复用。
 */

const GENERATION = {
  version_name: "7.4.9.32",
  version_code: 74932,
  field21: 369,
  channel: "update_64",
  host_abi: "arm64-v8a",
  selector: 12,
};

const PROFILE = {
  device_model: "25053RT47C",
  device_type: "25053RT47C",
  device_brand: "Redmi",
  device_manufacturer: "Xiaomi",
  os_version: "16",
  os_api: "36",
  build_id: "W528JS",
  version_name: GENERATION.version_name,
  channel: GENERATION.channel,
  ua: `com.phoenix.read/${GENERATION.version_code} (Linux; U; Android 16; zh_CN; 25053RT47C; Build/W528JS; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)`,
};

const REGISTER_HOSTS = [
  "log5-applog-lf.fqnovel.com",
  "log5-applog.fqnovel.com",
  "log3-applog.fqnovel.com",
  "ib.snssdk.com",
  "log.snssdk.com",
];

const MODEL_HOSTS = [
  "reading.snssdk.com",
  "api5-normal-sinfonlinea.fqnovel.com",
  "api5-normal-sinfonlineb.fqnovel.com",
  "api5-normal-sinfonlinec.fqnovel.com",
  "api5-normal-lf.fqnovel.com",
  "api5-normal.fqnovel.com",
  "api5-normal-hl.fqnovel.com",
  "api5-normal-lq.fqnovel.com",
  "reading-hl.snssdk.com",
  "reading-lq.snssdk.com",
];

const STATELESS_COOKIE = "__rex_hongguo_local=1";
const MAX_DEVICE_ATTEMPTS = 3;
const PROCESS_STARTED = Date.now();
const DEVICE_TOKEN_NONCE = "A" + encode64(crypto.randomBytes(18)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// 复用匿名设备身份，减少频繁注册触发上游限流；取流失败时再换新设备。
let activeGuest = null;

function encode64(input) {
  return Buffer.from(input).toString("base64");
}

function randomHex(size) {
  return Array.from(crypto.randomBytes(size), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function uuid() {
  return randomHex(4) + "-" + randomHex(2) + "-4" + randomHex(2).slice(1) + "-a" + randomHex(2).slice(1) + "-" + randomHex(6);
}

function installTimeFor(seed, now) {
  let hash = 0;
  for (const ch of String(seed)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return now - (2 + (hash % 8)) * 86400000 - (hash % 86400) * 1000;
}

function parseJSON64(text) {
  const safe = String(text || "").replace(/"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => {
    if (token[0] === '"' || /[.eE]/.test(token)) return token;
    return Number.isSafeInteger(Number(token)) ? token : JSON.stringify(token);
  });
  return JSON.parse(safe);
}

function createDevice() {
  const id = () => String(7000000000000000000n + BigInt("0x" + randomHex(8)) % 999999999999999999n);
  return { device_id: id(), install_id: id() };
}

async function registerPlayerGuest(proxy) {
  const profile = { ...createDevice(), ...PROFILE };
  const now = Date.now();
  const cdid = uuid();
  const openudid = randomHex(10);
  const installedAt = installTimeFor(openudid, now);
  const header = {
    display_name: "红果免费短剧",
    update_version_code: GENERATION.version_code,
    manifest_version_code: GENERATION.version_code,
    app_version_minor: GENERATION.version_name,
    aid: 8662,
    channel: GENERATION.channel,
    package: "com.phoenix.read",
    app_version: GENERATION.version_name,
    version_code: GENERATION.version_code,
    sdk_version: "3.7.0-rc.34-fanqie-xiaoshuo",
    sdk_target_version: 29,
    os: "Android",
    os_version: profile.os_version,
    os_api: 36,
    device_model: profile.device_model,
    device_brand: profile.device_brand,
    device_manufacturer: profile.device_manufacturer,
    cpu_abi: GENERATION.host_abi,
    density_dpi: 520,
    display_density: "xxxhdpi",
    resolution: "1280x2772",
    language: "zh",
    timezone: 8,
    access: "wifi",
    not_request_sender: 0,
    carrier: "CHINA MOBILE",
    mcc_mnc: "46000",
    rom: "1135",
    rom_version: "W528JS release-keys",
    git_hash: "3a88f4e",
    sig_hash: "56a962410c494bbaf0b58dba20cae56f",
    release_build: "b5e187f",
    cdid,
    openudid,
    clientudid: uuid(),
    ipv6_list: [],
    region: "CN",
    tz_name: "Asia/Shanghai",
    tz_offset: 28800,
    sim_region: "cn",
    sim_serial_number: [],
    oaid_may_support: false,
    req_id: uuid(),
    device_platform: "android",
    custom: {
      account_region_src: "fallback",
      host_bit: GENERATION.host_abi === "arm64-v8a" ? 64 : 32,
      account_region: "cn",
      dragon_device_type: "phone",
    },
    pre_installed_channel: "",
    apk_first_install_time: installedAt,
    is_system_app: 0,
    sdk_flavor: "china",
    guest_mode: 0,
  };
  let lastError = null;
  for (const host of REGISTER_HOSTS) {
    try {
      const at = Date.now();
      const res = await request(`https://${host}/service/2/device_register/?req_id=${uuid()}&_rticket=${at}`, {
        method: "POST",
        timeout: 15000,
        maxBytes: 1 << 20,
        proxy,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "user-agent": profile.ua,
          accept: "application/json",
          "cache-control": "no-cache, no-store",
          cookie: STATELESS_COOKIE,
        },
        body: JSON.stringify({ magic_tag: "ss_app_log", header: { ...header, req_id: uuid() }, _gen_time: at }),
      });
      if (res.status < 200 || res.status >= 300) {
        lastError = new Error(`红果设备注册 HTTP ${res.status}`);
        continue;
      }
      const result = parseJSON64(res.text());
      const deviceId = String(result.device_id_str ?? result.device_id ?? "");
      const installId = String(result.install_id_str ?? result.install_id ?? "");
      if (![deviceId, installId].every((value) => /^[1-9]\d{9,23}$/.test(value))) {
        lastError = new Error("红果设备注册未返回有效身份");
        continue;
      }
      return {
        ...profile,
        device_id: deviceId,
        install_id: installId,
        cdid,
        cookie: STATELESS_COOKIE,
        apk_first_install_time: installedAt,
        egdi: typeof (result.klink_egdi ?? result.egdi) === "string" ? result.klink_egdi ?? result.egdi : "",
        device_token: typeof result.device_token === "string" ? result.device_token : "",
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("红果设备注册失败");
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
        headers: { "User-Agent": PROFILE.ua, Cookie: device.cookie },
        timeout: 15000,
        maxBytes: 4 << 20,
        proxy,
      });
      if (res.status >= 200 && res.status < 300) {
        try {
          const outer = parseJSON64(res.text());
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

function videoModelRequest(vid, guest) {
  const device = {
    ...guest,
    ...PROFILE,
    field21: GENERATION.field21,
    device_sec_device_token: guest.device_token || DEVICE_TOKEN_NONCE,
    process_started: PROCESS_STARTED,
  };
  const bodyObj = {
    video_id: vid,
    biz_param: {
      video_platform: 0,
      video_id_type: 0,
      device_level: 2,
      need_all_video_definition: true,
      need_mp4_align: false,
      use_os_player: false,
      source: 4,
      from_video_id: "",
      detail_page_version: 0,
      use_server_dns: false,
      disable_digg_stat: false,
      disable_video_relate_book: false,
      screen_width_px: "1920",
    },
  };
  const body = Buffer.from(JSON.stringify(bodyObj), "utf8");
  return { device, body };
}

async function fetchModelFromHosts(vid, guest, proxy) {
  const { device, body } = videoModelRequest(vid, guest);
  let lastError = null;
  for (const host of MODEL_HOSTS) {
    const now = Date.now();
    const ts = Math.floor(now / 1000);
    const params = {
      aid: "8662",
      app_name: "novelread",
      version_code: String(GENERATION.version_code),
      version_name: GENERATION.version_name,
      update_version_code: String(GENERATION.version_code),
      manifest_version_code: String(GENERATION.version_code),
      os: "android",
      ssmix: "a",
      channel: GENERATION.channel,
      device_platform: "android",
      device_type: device.device_type,
      device_brand: device.device_brand,
      os_version: device.os_version,
      os_api: device.os_api,
      ac: "wifi",
      language: "zh",
      host_abi: GENERATION.host_abi,
      iid: device.install_id,
      cdid: device.cdid,
      device_id: device.device_id,
      ...(device.egdi ? { egdi: device.egdi } : {}),
    };
    let url = "";
    for (let offset = 0; offset <= 1023; offset++) {
      const query = Object.entries({ ...params, _rticket: String(now + offset) })
        .map(([key, value]) => encodeURIComponent(key) + "=" + encodeURIComponent(value))
        .join("&");
      url = `https://${host}/novel/player/video_model/v1/?${query}`;
      if (playerBranch(url, body, ts) === GENERATION.selector) break;
    }
    const headers = {
      ...signPlayerHeaders(url, body, ts, crypto.randomBytes(32), device),
      "User-Agent": "okhttp/4.12.0",
      Accept: "application/json",
      "x-ss-stub": crypto.createHash("md5").update(body).digest("hex").toUpperCase(),
      "content-type": "application/json; charset=utf-8",
      cookie: STATELESS_COOKIE,
      ...(device.device_token ? { "x-tt-dt": device.device_token } : {}),
    };
    try {
      const res = await request(url, {
        method: "POST",
        headers,
        body,
        timeout: 15000,
        maxBytes: 4 << 20,
        proxy,
      });
      if (res.status !== 200) {
        lastError = new Error("红果 video_model HTTP " + res.status);
        continue;
      }
      const text = res.text();
      if (!text.trim()) {
        lastError = new Error("红果 video_model 空响应");
        continue;
      }
      let json;
      try {
        json = parseJSON64(text);
      } catch {
        lastError = new Error("红果 video_model 返回非 JSON");
        continue;
      }
      const code = Number(json.code !== undefined ? json.code : json.BaseResp?.StatusCode || 0);
      if (code !== 0) {
        lastError = new Error("红果 video_model 业务拒绝 code=" + code);
        continue;
      }
      const rawModel = extractEntry(json, vid);
      if (!rawModel) {
        lastError = new Error("红果 video_model 未返回本集模型");
        continue;
      }
      const model = await finalizeModel(rawModel, device, proxy);
      if (model) return model;
      lastError = new Error("红果 video_model 模型没有可播放档位");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("红果 video_model 请求失败");
}

export async function fetchHongguoModel(vid, { proxy = "" } = {}) {
  const id = String(vid || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("红果分集 vid 非法");
  let lastError = null;
  for (let attempt = 0; attempt < MAX_DEVICE_ATTEMPTS; attempt++) {
    let guest = attempt === 0 ? activeGuest : null;
    if (!guest) {
      try {
        guest = await registerPlayerGuest(proxy);
      } catch (error) {
        lastError = error;
        continue;
      }
    }
    try {
      const model = await fetchModelFromHosts(id, guest, proxy);
      activeGuest = guest;
      return model;
    } catch (error) {
      if (activeGuest === guest) activeGuest = null;
      lastError = error;
    }
  }
  throw new Error("红果原生 App 取流失败：" + String((lastError && lastError.message) || "未知错误"));
}

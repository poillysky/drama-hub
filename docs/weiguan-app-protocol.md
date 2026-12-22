# 围观短剧（小米系 / com.fenxiang.storyline）接口接入复盘

日期：2026-11-17
落地源：`data/sources/weiguan.js` v1.0.0（tier `serious`，noDirect `false`）

## 结果

围观短剧源已全链路打通：首页 / 题材筛选 / 榜单 / 搜索 / 详情 / 全集播放直链。
实测《石匠的耳朵》（oneId `110000071288839779`）：

- 详情 `play/h5/detail` 返回 94 集；ep1 / ep50 / ep94 均取得 MP4 直链。
- 经 drama-hub `/api/play` 与 `/api/stream` 播放代理，返回 `206 Partial Content`、`Content-Type: video/mp4`，文件头 `ftypisom`。
- CDN 直链无 Referer 依赖，`Range` 请求直接 206。

## 一、身份与站点

- 厂商：成都分享信息传播有限公司（小米系），包名 `com.fenxiang.storyline`（v3.0.1）。
- API：`https://api.drama.9ddm.com/drama/`
- 播放 CDN：`https://tv-video.cdn.drama.9ddm.com`
- 图片 CDN：`https://pic.cdn.drama.9ddm.com`
- 官网 H5：`https://h5.drama.9ddm.com/h5/`（Vue SPA，仅含播放/评论/反馈接口，无目录接口）

## 二、反编译与接口清单

APK 从应用宝下载（`imtt.dd.qq.com` 302 跳 `tfogc` CDN，需带 `Referer: https://sj.qq.com/`、Android UA、代理）。JADX 全量反编译后按 `@retrofit2.http.GET/POST` 注解提取接口。

关键接口（全部相对 `api.drama.9ddm.com/drama/`）：

| 用途 | 方法 | 路径 | 参数 |
|---|---|---|---|
| 首页 tab | POST | `home/tab` | `{deviceId,page,pageSize,tab,userId,refreshCount}` |
| 首页聚合 | POST | `home/communityV2` | `{page,pageSize,requestType}` |
| 推荐分类 | POST | `home/recommend/category` | RecommendReqData（`categoryType` 仅 1 有量） |
| 榜单索引 | GET | `rank/index` | —（1 热播/2 飙升/3 新剧/4 好剧/5 好看） |
| 榜单列表 | GET | `rank/list` | `rankType,page,pageSize` |
| **筛选标签** | GET | `home/shortVideoTags` | —（返回 tags/audiences/orders/…） |
| **短剧库筛选取流** | POST | `home/searchV2` | SearchReqData（`subject/audience/order/searchWord/page/pageSize`） |
| 题材列表 | POST | `dramaTheme/list` | `{page,pageSize}`（实测空） |
| 详情+播放 | GET | `play/h5/detail` | `oneId,playOrder,os_type=2` |

## 三、拦截器链与签名（理解但不复用）

`RetrofitClient` 拦截器顺序：**AuthInterceptor → ResponseInterceptor → CommonParamInterceptor → SignInterceptor**，另有 `com.mi.encrypt.okhttp.EncryptInterceptorV2`（小米加密，非 staging 且 proxy=false 时对所有请求加密协议 v2）。

- `SignInterceptor`：query+body 参数 TreeMap 排序拼 `key+value`，加 `timestamp+nonce`，`X-Sign = HMAC-SHA256(base64(sessionKey), str3)`；sessionKey 由 `drama/session/create` 经 EC(P-256) ECDH 协商。
- **但 H5 同源接口免签名、免小米加密**——只要请求带上正确的公共 query 参数即可通过。这是本方案能纯 HTTP 打通的关键。

## 四、关键突破：404 → 403 的真实原因

复现早期所有 POST 都返回 `403 Forbidden` 或 `code 1002 "oaid不能为空"`。逐步二分后定位：

> **所有请求 query 必须带 `deviceId` + `os_type=2` + `clientInfo=<deviceId>`。**

- 只带 `deviceId` 仍 403；加 `os_type=2` 稳定 200。
- `recommend/category` 额外要求 `clientInfo`（服务端校验设备信息，缺则 `1002 oaid不能为空`）。
- UA 用 `okhttp/4.12.0` 即可，无需真实签名或加密头。

## 五、筛选维度（重点，v1.0.1 修正）

`home/shortVideoTags` 返回全部可选维度：
- `tags`：题材 29 项（逆袭/都市/家庭/古装/复仇/爱情/穿越/重生/甜宠/…）
- `audiences`：男频/女频
- `orders`：最热/最新/最多收藏/高分
- `shortPlayTypes`（真人/AI/漫剧）、`episodeCounts`（1-30集/…）：**后端在纯浏览（searchWord 空）时忽略，故不作维度**

`home/searchV2` 实测生效情况（空 searchWord 浏览态，结果集 md5 对比）：

| 参数 | 是否生效 |
|---|---|
| `subject`（题材） | ✅ 结果集完全改变 |
| `audience`（受众） | ✅ 单独/组合均改变 |
| `order`（排序） | ✅ 与 subject 组合后改变（最新≠默认） |
| `shortPlayType` | ❌ 忽略 |
| `episodeCount` | ❌ 忽略 |

因此源的筛选维度只放 **题材 / 受众 / 排序** 三组，短剧类型、集数不展示（列了也无效，会误导）。

## 六、播放加密与解密

`play/h5/detail?oneId=<>&playOrder=<集数>&os_type=2` 返回：
- `h5PlayUrl`（Base64）：`raw = base64decode(h5PlayUrl)`，前 16 字节为 IV，其后为密文。
- `h5PlayKey`（Base64）：32 字节 AES-256 key。
- AES-CBC 解密后得到 JSON `{super, normal, high}` 三档 MP4 直链。源内优先 `high` → `normal` → `super`。

Python 验证脚本：

```python
raw = base64.b64decode(h5PlayUrl); iv = raw[:16]; ct = raw[16:]
key = base64.b64decode(h5PlayKey)
pt = AES.new(key, AES.MODE_CBC, iv).decrypt(ct); pt = pt[:-pt[-1]]
urls = json.loads(pt)   # {super, normal, high}
```

## 七、沙箱实现坑

- **AES 用 WebCrypto `crypto.subtle.decrypt`**，但返回的是宿主 realm 的 `ArrayBuffer`；沙箱 `TextDecoder.decode` 只认本地 realm 的 `ArrayBuffer/View`，直接传会报 `TextDecoder.decode 参数必须是 ArrayBuffer 或 TypedArray`。
- 修复：`const bytes = new Uint8Array(plain.byteLength); bytes.set(new Uint8Array(plain)); new TextDecoder().decode(bytes)`。
- 该错误首次会触发 drama-hub 健康度熔断（连败 1 次冷却 30 分钟），需清 `data/health.json` 中该源条目后重启。

## 八、落地源结构（weiguan.js）

- `meta`：id `weiguan`，name `围观`，tier `serious`，noDirect `false`。
- `home()`：`class = [{browse, 短剧库/题材}]`；`filters = 题材(subject) / 受众(audience) / 排序(order)`；`rankings = rank:1..5`。
- `category(tid,page,filter)`：`rank:N` → `rank/list`；否则 → `browsePage`（`home/searchV2` 带 subject/audience/order/page）。
- `detail(id)`：`play/h5/detail` 取 `episodeCount` 生成 1..N 集，`vod_play_url` 存 `<oneId>:<playOrder>`。
- `search(keyword,quick,page)`：`home/searchV2` 带 `searchWord`，分页。
- `play(flag,id)`：`play/h5/detail` 取 `h5PlayUrl/h5PlayKey` → AES 解密 → 三档直链。

## 九、实测清单（重启后复测）

```
home      class=1 filters=[题材29/受众2/排序4] rankings=5
category  tid=browse → 10 条；f_subject=都市 → 首条「鉴宝神眼觉醒」；
          f_subject=逆袭 → 首条「分家只给破船…」；f_audience=女频 → 变；
          f_subject=都市&f_order=最新 → 首条「九十九次善后，一次转身」
rank      rank:1..5 各 10 条
search    「重生」→ 9~10 条
detail    110000071288839779 → 94 集
play      ep1/ep50/ep94 → MP4 直链
stream    /api/stream → 206 + video/mp4（ftypisom）
```

## 十、v1.1.0 榜单恢复（rank/list 会话签名）

`rank/list` 不带签名恒返回 `{"code":403,"msg":"禁止访问"}`，必须走会话签名链路：

1. `POST session/create`：客户端生成 ECDH P-256 密钥对，将 SPKI 公钥 Base64 用 App 内置 RSA 公钥（PKCS#1 v1.5）加密，连同 `deviceId/nonce/timestamp` 等公共参数发出，得到 `sessionId` 与 `serverEphemeralPublicKey`；
2. 用 ECDH 派生共享密钥，key = `base64(sharedSecret)`；
3. 请求 `rank/list` 时：公共参数 + 业务参数按键名排序拼 `key+value`，末尾追加 `timestamp+nonce`，`X-Sign = HMAC-SHA256(key, signText)`，请求头带 `X-Session-Id / X-Sign / X-Timestamp / X-Nonce`。

`rank/index` 仍可无签名调用（返回 1~5 五个榜单定义）。会话过期（约 5 分钟）或接口非 200 时自动重建会话重试一次。实测 `rank:1..5` 各返回 30 条。

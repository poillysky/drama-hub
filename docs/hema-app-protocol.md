# 河马短剧 App 协议接入复盘

日期：2026-11-17  
落地源：`data/sources/hema.js` v2.0.0

## 结果

河马源现在由两部分组成：

- 官网 `kuaikaw.cn`：继续负责首页、题材分类、榜单和搜索。
- App 接口 `freevideo.zqqds.cn`：负责匿名初始化、完整详情和全集播放地址。

实测《绝命老父》（bookId `41000115794`）：

- 1131 返回完整 91 集；App 侧所有集 `isCharge=0`。
- 第 6 集（chapterId `592904343`）与第 91 集（chapterId `592904428`）均取得 720P MP4。
- 经 drama-hub `/api/play` 和 `/api/stream` 全链路播放代理，两个视频均返回 `206 Partial Content`、`Content-Type: video/mp4`，文件头为 `ftypisom`。
- 1080P 档仍有 `needVip=1`；当前默认使用可播放的 720P，540P 亦可用。

## 一、从源码调用链定位取流接口

样本：`com.dz.hmjc` v3.14.0。JADX 全量反编译后，按网络注解和调用链定位：

```text
VideoInfoCacheManager.y(...)
  → VideoNetwork.Companion.a().O1().h0(...)
  → POST 1144
  → HttpResponseModel<StartPlayCacheBean>
```

关键接口：

| 接口 | 用途 | 关键业务参数 |
|---|---|---|
| 1103 | 匿名初始化，取得 userId | oaid、requestType、activeType、isFirstLaunch 等 |
| 1131 | 详情与完整章节 | bookId、resolutionRate、preview 等 |
| 1144 | 按集批量取播放地址 | bookChapterIds、preview |

1144 的单集元素格式是：

```json
{
  "bookChapterIds": ["41000115794_592904343"],
  "preview": 1
}
```

即 **`bookId_chapterId`**。早期误试的 `chapterId_0` 会返回空列表；只传 bookId 也不代表取整剧。

播放地址读取路径：

```text
data.videoInfoList[*].content.mp4Url
                       .mp4SwitchUrl[]
                       .resolutionRates[]
```

优先从 `mp4SwitchUrl` 选择含 `narrowv3` 的地址，再回退 `mp4Url`。前者在本项目的浏览器播放链路中兼容性更好。

## 二、请求协议：body 与 datas 必须分开

基础地址：

```text
https://freevideo.zqqds.cn/free-video-portal/portal/<接口号>
```

请求包含两份不同 JSON：

1. **HTTP body**：当前接口的业务参数，即 `getParams()` 的 JSON。
2. **header `datas`**：设备、版本、账号、时间戳等公共参数 JSON。

早期把两类参数混在同一个 body 中，是所有请求持续返回 `参数非法` 的主要原因之一。

公共参数中的关键字段：

```json
{
  "freeflow": 0,
  "version": "3.14.0",
  "pname": "com.dz.hmjc",
  "channelCode": "1001",
  "utdidTmp": "<固定32位设备ID>",
  "utdid": "<固定32位设备ID>",
  "token": "",
  "os": "android",
  "osv": 33,
  "brand": "Xiaomi",
  "model": "2211133C",
  "manu": "Xiaomi",
  "userId": "2913678800",
  "p": 67,
  "nonce": "<32位随机hex>",
  "timeZone": "Asia/Shanghai",
  "timestamp": "<毫秒时间戳字符串>"
}
```

### 最容易踩错的字段

- 包名键是 **`pname`**，不是 `packageName`。
- `timeZone` 使用 Java TimeZone ID，例如 **`Asia/Shanghai`**，不要传 `+08:00`。
- `nonce` 使用去掉横线的 UUID，即 32 位 hex。
- `userId` 先由 1103 匿名初始化获得；当前固定设备 ID 可重复映射到同一匿名用户。
- 接口遇 `code=9` 时，源会重新执行 1103，再重试原请求一次。

## 三、签名与请求头

请求头：

```text
Content-Type: application/json; charset=utf-8
alg: HG45LKBS
sign: <HMAC-SHA256结果>
datas: <公共参数JSON>
wetruwtty: mhdfiheowjfcslkjfwojo636
X-Request-ID: <nonce>
```

签名原文必须精确拼接：

```text
timestamp + "\n" + nonce + "\n" + body
```

算法：

```text
Base64(
  HMAC-SHA256(
    key = "1pQ86jdDNQR584CmGICPnfdzydOLfU/EebtAKkZ5jkE=",
    data = 上述签名字符串的 UTF-8 字节
  )
)
```

注意：`body` 是**实际发送的 body 字符串**。若以后启用 App 的加密模式，签名原文中的 body 也应是加密后的 body，而不是业务明文。

当前 hema.js 使用明文模式：body 与 datas 都是 JSON 明文，同时携带 `wetruwtty` 请求头。这样无需加密请求，响应也为明文。

## 四、AES 响应兼容

App 生产配置可能返回 AES 加密的 `data`，源已实现自动识别和解密：

```text
算法：AES/CBC/PKCS5Padding
Key： dzkjgfyxgshylgzm
IV：  apiupdownedcrypt
封装：Base64
```

判断顺序：

- `data` 不是字符串或为空：按普通对象处理。
- 去掉首尾空白后以 `{` 或 `[` 开头：直接 JSON.parse。
- 其他字符串：Base64 解码 → AES-CBC 解密 → JSON.parse。

drama-hub 的 worker 已暴露 WebCrypto，因此实现使用 `crypto.subtle`，不需要在沙箱中引入 Node 模块。

## 五、源实现策略

### detail(id)

1. 调 1131，`resolutionRate=720P`、`preview=1`。
2. 从 `data.videoInfo` 取剧名、封面、简介、演员和热度。
3. 从 `data.chapterList` 生成全部集数。
4. 每集 ID 继续沿用 `bookId:chapterId:0` 格式，兼容已有前端和缓存；第三段不再用于判断收费。

### play(flag, id)

1. 拆出 bookId 与 chapterId。
2. 调 1144：`bookChapterIds=[bookId + "_" + chapterId]`。
3. 优先匹配返回项中相同的 chapterId。
4. 选择 `mp4SwitchUrl` 中的 narrowv3，再回退 `mp4Url`。
5. 返回标准 `{parse:0,url,header,tier}`，由宿主签发 `/api/stream` 代理地址。

官网网页详情仍可作辅助参考，但不再承担 App 全集播放：网页从第 6 集起通常不返回 `chapterVideoVo`，而 App 1131+1144 能取得对应地址。

## 六、排错经验

按以下顺序定位，效率最高：

1. **先分清 body 与 datas**：业务参数和公共参数混传会得到笼统的 `参数非法`。
2. **核对混淆字段的真实字符串**：特别是 `pname`，不要按字段含义猜成 `packageName`。
3. **核对时间和 nonce 格式**：毫秒字符串、Java 时区 ID、UUID 去横线。
4. **再处理账号状态**：1103 匿名初始化后即可访问详情和取流接口，无需伪造 VIP 或广告回调。
5. **核对章节键格式**：1144 要 `bookId_chapterId`，不是网页播放 ID 的拼写习惯。
6. **最后才考虑 native st1**：当前链路在正确协议与匿名账号下不依赖 st1。libdzst 的静态逆向结果留作备用，不再阻塞主流程。
7. **不要手动强制 `Accept-Encoding: gzip`**：早期 Python 排错脚本曾因压缩响应解码错误干扰判断；让客户端正常协商即可。

## 七、复现验证

```bash
cd /Volumes/vol1T/project/drama-hub
PORT=8795 OUTBOUND_PROXY=http://127.0.0.1:7897 node server/index.mjs

curl 'http://127.0.0.1:8795/api/detail?source=hema&id=41000115794'
curl 'http://127.0.0.1:8795/api/play?source=hema&id=41000115794%3A592904343%3A0'
curl 'http://127.0.0.1:8795/api/play?source=hema&id=41000115794%3A592904428%3A0'
```

对 `/api/play` 返回的 `url` 发起 Range 请求：

```bash
curl -H 'Range: bytes=0-31' -D - -o /tmp/hema.mp4 '<代理播放URL>'
xxd -l 16 /tmp/hema.mp4
```

期望：HTTP 206，且前 16 字节为：

```text
00000020 66747970 69736f6d 00000200
```

对应 ASCII 中的 `ftypisom`。

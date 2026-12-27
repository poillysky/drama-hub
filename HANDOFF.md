# drama-hub 交接文档

更新时间：2026-11-17  
项目目录：`/Volumes/vol1T/project/drama-hub`  
产品名称：聚合短剧

## 1. 产品定位

这是一个独立的短剧聚合服务，不是 RexHub 内部插件，也不依赖 hongguo-web 原项目。

- 网站/App 只负责通用展示、搜索、详情、选集和播放。
- 内容源是独立 JS 文件，可添加、启停、删除和探测。
- 内置源与用户源使用同一套糖葫芦 Spider 契约。
- 内容分「正经 / 私密」两级：`tier: "serious" | "private"`。
- 播放地址统一经后端令牌和 `/api/stream` 代理，支持 m3u8 重写、Range、Cookie、Referer、CDN 自定义头和出站代理。

## 2. 当前运行状态

当前最新版服务运行在：

```text
http://127.0.0.1:8795
```

启动命令：

```bash
cd /Volumes/vol1T/project/drama-hub
PORT=8795 OUTBOUND_PROXY=http://127.0.0.1:7897 node server/index.mjs
```

注意：本机同时残留 `8787` / `8788` / `8791` 三份旧进程。重启前若端口占用，用
`lsof -nP -iTCP:8795 -sTCP:LISTEN -t | xargs -r kill` 清掉监听者再起。

项目本体不内置任何源（`data/sources/`、`data/sources-archive/` 已从仓库移除并 gitignore），只做壳：
启动时 `registry.syncRepo()` 从配置的源仓库拉取源文件到 `data/sources/`，再 `scan()` 加载。
- 仓库配置：`SOURCE_REPO` 环境变量优先，其次 `data/settings.json` 的 `sources.repo`（当前指向 `https://raw.githubusercontent.com/poillysky/drama-hub/data/data/sources`）。
- 仓库结构：`main` 分支只放壳代码；源与插件放在同仓库 `data` 分支（`data/sources/`、`plugins/`），`main` 不跟踪任何 `.js` 数据源和插件文件（`.gitignore` 已忽略），运行时从 `data` 分支拉取。
- 支持地址：GitHub 仓库目录（raw 目录地址或 `github.com/<owner>/<repo>[/tree/<branch>/<dir>]`）或 `.json` 清单（元素可为文件名、URL 或 `{url,name}`）。
- 目录发现顺序：目录内 `index.json` 清单 → jsDelivr flat 列表（免 GitHub API 限流）→ GitHub contents API（可用 `GITHUB_TOKEN` 提额）。
- 拉取失败保留本地缓存；只清理「上次仓库下发、本轮仓库已移除」的源，用户手动导入的源不受影响；同步会把 `state.urls[id]` 绑定到仓库地址，单源「更新」也回源同一仓库。

插件同理不内置（`plugins/*.js` 已 gitignore）：启动时 `plugins.syncRepo()` 从 `PLUGIN_REPO` / `settings.plugins.repo`（当前为 `https://raw.githubusercontent.com/poillysky/drama-hub/data/plugins`）拉取单文件插件到 `plugins/`。
- 下载后先写临时 `.mjs` import 校验能否导出 `fetch`，失败保留本地旧文件；只清理上次仓库下发、本轮仓库已移除的托管插件，用户上传的插件保留。
- 列表接口每行带 `updateUrl`，`POST /api/plugins/:id/update` 回源更新并热替换（失败由 `install` 回滚旧版本）；`POST /api/plugins/sync` 手动全量同步。
- 源与插件共用 `server/kernel/repolist.mjs`（GitHub 目录发现并行探测 index.json 与 jsDelivr，文件下载有界并发 4）。

启动日志（当前状态）：

```text
[drama-hub] 已加载 0 个源：
[drama-hub] 已加载 1/1 个插件：worker-a
[drama-hub] 聚合短剧已启动 http://0.0.0.0:8795
```

> 六个历史内置源（黄果AI / 剧果 / 牛牛 / 七猫 / 西饭 / 星芽）已移到 `data/sources-archive/`；
> 百度（`baidu`）也已按用户要求归档到同目录。
> 注册表只扫 `server/builtin/` 与 `data/sources/`，归档目录不参与加载；需要恢复时把文件移回
> `server/builtin/` 重启即可。策略调整为「源在精不在多」，默认不预置源。

## 3. 目录结构

```text
drama-hub/
  server/
    kernel/
      sandbox/       worker / runtime / shims
      errors.mjs     错误码与对外消息
      net.mjs        网络安全
      http.mjs       通用 HTTP
      cache.mjs      缓存（旧版，已被 mediacache 取代，保留未删）
      mediacache.mjs 封面/分片双 LRU 缓存
      segqueue.mjs   分片信号量 + 同 URL 合并 + 预热
      m3u8ad.mjs     m3u8 广告过滤 + 预热目标提取
      settings.mjs   运行时设置持久化
      token.mjs      播放令牌
      playlist.mjs   m3u8 地址处理
      store.mjs      JSON 持久化
      health.mjs     源健康度
      proxy.mjs      CONNECT 隧道 Agent
    builtin/        内置源目录（当前为空，历史源已归档到 data/sources-archive/）
    sources.mjs      源注册、调用、健康度
    api.mjs          统一 API 与归一化
    stream.mjs       播放代理与 m3u8 重写
    cover.mjs        封面代取与图片缓存
    plugins.mjs      插件运行时（CF Worker 形态单文件脚本）
    index.mjs        服务入口
  plugins/           插件目录，每个插件一个 <id>.js（当前有 worker-a.js、cover-hgai.js）
  data/
    sources/         用户添加的 JS 源
    sources-archive/ 已下架的内置源备份（不参与加载）
    health.json
    sources.json
    plugins.json     插件启停与 KEY 配置
    plugins/         插件 KV 落盘（<id>.kv.json）
    settings.json    运行时设置
  web/
    index.html
    app.js
    style.css
    vendor/hls.light.min.js
  HANDOFF.md
```

## 4. JS 源契约

每个源文件最前面必须声明字面量 `meta`，运行时通过正则抓取：

```js
const meta = {
  id: "source-id",
  name: "源名称",
  version: "1.0.0",
  tier: "serious",       // serious / private
  content: "短剧",
  noDirect: false,       // true 时前端必须使用后端代理地址
  proxy: "",             // 可选，源专用出站代理
  description: "",
  author: "",
  type: "video",
  icon: "",
  features: ["search", "categories"],
  updateUrl: ""
};

var spider = {
  meta,
  init,
  home,
  category,
  detail,
  search,
  play
};
```

主要返回格式：

- `home()`：`{ class: [{ type_id, type_name }], filters, rankings }`
- 分页：`{ page, pagecount, hasMore, list }`
- 详情：`{ list: [{ vod_id, vod_name, vod_pic, vod_content, vod_play_from, vod_play_url }] }`
- 播放：`{ parse: 0, url, header }`
- `vod_play_url`：线路用 `$$$`，集用 `#`，单集为 `集名$集ID`

`/api/detail` 归一化后**不再丢线路**：

```text
{ id, source, name, pic, desc, remarks,
  flag,        // 首条线路名，兼容 play(flag, id) 的旧调用
  episodes,    // 首条线路的集数，兼容旧前端
  routes: [ { name, episodes: [ { name, id } ] } ]   // 全部线路，$$$ 切分后逐个解析
}
```

单线路源 `routes` 长度为 1，`flag === routes[0].name`、`episodes === routes[0].episodes`；
没有集数的空线路段会被丢弃，线路名缺失时回落为 `线路N`。

## 4.1 三能力契约（榜单 / 筛选 / 搜索）

新增站点必须同时具备三类能力，缺一不可：

1. **榜单**：`home().rankings` 独立于 `class`，形如 `[{ id, name }]`，`id` 可直接当 `category(tid)` 的 `tid` 用。
2. **筛选**：`home().filters` 形如 `[{ key, name, options: [{ value, name }] }]`，`key` 即上游真实参数名。
3. **搜索**：`search(keyword, quick, page)` 必须实现，返回标准分页结构。

`filters` 两种写法都兼容，`server/api.mjs` 的 `normalizeFilters()` 统一归一化：

```js
// 写法 A：数组（推荐，可带中文展示名）
filters: [{ key: "class2_ids", name: "类型", options: [{ value: "4", name: "都市" }] }]
// 写法 B：对象映射
filters: { class2_ids: [{ value: "4", name: "都市" }] }
```

**筛选参数协议**：前端把选中的筛选值拼成 `f_<key>[@<slot>]=<value>` 查询串，`/api/category` 用 `parseFilter()` 反解成对象，作为 `category(tid, page, filter, extend)` 的第 3 个参数透传给源。

```
GET /api/category?source=xingya&tid=1&page=1&f_class2_ids=4
  → category("1", 1, { class2_ids: "4" }, {})
```

`@<slot>` 用于**同一上游参数名对应多个展示维度**的情况（七猫 4 组全是 `tag_id`、西饭 5 组全是 `category`）。`parseFilter()` 剥掉 `@slot` 后按 `key` 归并，同一 `key` 只保留最后一个值；前端按槽位（分组下标）独立存值、独立高亮、独立清除，不再互相清空。

```
GET /api/category?source=qimao&tid=0&page=1&f_tag_id@0=1273&f_tag_id@1=... 
  → parseFilter → { tag_id: "<@1 的值>" }   // @0 被 @1 覆盖
```

约束与已知边界：

- 上游一次只吃一个同类参数，故后端 **单值语义**：同一 `key` 只保留最后一次选择。跨维度叠加在源侧物理上不可能，UI 层用独立高亮表达「选了什么」，实际生效的是最后一个维度。
- 没有独立榜单接口的源，用「默认排序 = 热播」做真实语义映射，**不伪造数据**，并在源内注释写明。

**维度划分原则（第 21 条落地）**：`class` 只留**导航级入口**，其余维度全部下沉到 `filters` 分组，避免同一批标签在 chip 行和筛选面板里重复出现：

| 源 | `class` | `filters` | `rankings` |
|---|---|---|---|
| 星芽 | `1` 剧场 / `3` 新剧 | `class2_ids` 17 项 | `2` 热播榜 / `7` 星选好剧（`RANK_ONLY` 不再进 class） |
| 七猫 | 第一组 tags（推荐/新剧） | `tag_id` 4 组 57 项 | `0` 热播榜 / `-1` 新剧榜 |
| 西饭 | 首个分类 `68@都市` | `category` 5 组 39 项 | `68@都市` 热播榜 |
| 牛牛 | `S1` 短剧（仅 L1） | `typeId` 30 个 L3 | `hot` 热播榜 |
| 剧果 | 剧量前 5 的干净短名 | `category` 135 项 | `hot` 热门榜 / `new` 最新榜 |
| 黄果 AI | `new` 最新 | `cate_id` 4 项 | `hot` 热门榜 |
| 黄豆 | 9 个频道（`navList`） | 无（频道内子 Tab 取 `navFilter` 首项） | `hot` 热播榜 / `new` 最新榜（`/drama/list` 排序映射） |
| 野果 | `theme:N` 主题（`contentOptions`） | `setting` / `background` / `time` 3 组 | `hot` 热播榜 / `new` 最新榜（`recommend=1/2` 排序映射） |

剧果的 `home()` 会丢弃 `dramaCount <= 0` 的分类，并用 `cleanCategoryName()` 按 `[,，、/|]` 截断上游逗号堆叠的脏名（如「赘婿,岳母,庶妹,…」→「赘婿」）。

### 6 源三能力矩阵（实测）

| 源 | 榜单 | 筛选 | 搜索 |
|---|---|---|---|
| **星芽** | `2` 热播榜 / `7` 星选好剧（独立池） | `class2_ids` 17 个（仅 `tid=1` 生效） | `POST /v3/search`，不分页 |
| **七猫** | `0` 热播榜 / `-1` 新剧榜（语义映射） | `tag_id` 4 组 57 个标签 | `next_id` 游标分页 |
| **西饭** | `68@都市` 热播榜（语义映射） | `category` 5 组 39 项 | 满页判定分页 |
| **牛牛** | `hot` 热播榜（默认 `playTotalNum` 降序） | `typeId` 30 个 `S` 码 | `POST /search/searchMovie` |
| **剧果** | `hot` 热门榜 / `new` 最新榜（真实排序位） | `category` 135 项（已清洗） | 支持 |
| **黄果 AI** | `hot` 热门榜（`/api/ranks/hot` 独立接口） | `cate_id` 4 项 | `/api/search` |
| **黄豆** | `hot` 热播榜 / `new` 最新榜（`/drama/list` `order` 真实排序） | 无（频道内子 Tab 走 `navFilter` 首项） | `/drama/list` `keywords` |
| **野果** | `hot` 热播榜 / `new` 最新榜（`exploreList` `recommend=1/2` 语义映射） | `setting` / `background` / `time` 3 组 | `/api/search/result` |
| **河马** | `rank:reco/new/pick` 短剧推荐/最新/精选（首页固定条数，不翻页） | `tid` 125 个题材（`typeThreeIds` 合并为 `a-b`） | `POST /seo/video/6007` `{sourceType:1,keyword,index}` |
| **围观** | `rank:1..5` 热播/飙升/新剧/好剧/好看（`rank/index`） | `tab` 3 频道（推荐/短剧库/互动，`home/tab`） | `POST home/searchV2` `{keyword,pageNo,pageSize}` |

实测口径（2026-11，重启后复测）：

```
niuniu  class=[S1] filters.typeId 30 项；S1 → 24 条；f_typeId=S5 → 内容全换
qimao   class=[0,-1] rankings=[0,-1] filters 4 组 tag_id(12/28/12/5)；tid=0 → 63 条
        @0=都市情感 → 15 条；@1=逆袭 → 15 条；@0+@1 叠加 → 只取 @1（15 条）
xifan   class=[68@都市] rankings=[68@都市] filters 5 组 category(3/17/9/7/3)
        无筛选 30 条；@1=亲情 30 条首条变；@2=萌宝 30 条首条变；@1+@2 只取 @2
xingya  class=[1 剧场,3 新剧] rankings=[2 热播榜,7 星选好剧]；tid=2 → 24 条
huangju class=成人/魔改/爱情/都市/玄幻（剧量前 5，脏名已截断）filters.category 135 项
huangguoai class=[new 最新] filters.cate_id 4 项
hema    class=30 个题材（typeThreeList 前 30）rankings=[rank:reco/new/pick] filters.tid 125 项
        tid=1129(都市) → 450 页；rank:reco → 24 条；rank:new → 17 条；
        search「逆袭」→ totalSize 1014，每页 10 条
weiguan rankings=[rank:1..5]；rank:1..5 各 30 条（会话签名后实测通过）
search  7 源关键词「逆袭」全部有结果（含河马）
```

河马源（`data/sources/hema.js` v2.0.0）说明：
- 首页/分类/榜单/搜索仍走官网 Next.js SSR 与 `POST /seo/video/6007`；详情和播放改走 App 协议。
- `1103` 匿名初始化并缓存 userId；`1131` 返回完整详情和章节；`1144` 以
  `bookChapterIds=["<bookId>_<chapterId>"]` 取单集播放地址，不再受网页前 5 集限制。
- 请求 body 是业务参数 JSON，header `datas` 是公共参数 JSON；包名字段为 `pname`，
  `sign=Base64(HMAC-SHA256(timestamp+"\n"+nonce+"\n"+body))`。明文模式另带 `wetruwtty`，
  加密响应使用 AES/CBC/PKCS5Padding 自动解密。完整协议和排错记录见
  `docs/hema-app-protocol.md`。
- 实测《绝命老父》91 集完整返回，第 6 集与第 91 集均获 720P MP4，经 `/api/stream`
  实测 206 + `ftyp isom`。1080P 仍标 `needVip=1`，默认使用可播放的 720P。


## 4.2 源管理（导入 / 分区 / 更新）

前端源管理页不再贴源码，导入入口收在标题栏左上角的「＋ 添加源」按钮，点击弹出导入面板，面板内只有两个入口：

- **导入文件**：选本地 `.js`，前端 `file.text()` 后 `POST /api/sources {"code": ...}`
- **从链接导入**：填源文件 URL，后端拉取后 `POST /api/sources {"url": ...}`，该 URL 同时成为此源的更新地址

管理页按 `meta.tier` 分两组展示：**正经源** / **私密源**，各带数量。

**一源一 URL 的更新模型**

- `data/sources.json` 结构：`{ "disabled": [], "urls": { "<源 id>": "<更新地址>" } }`
- 更新地址优先级：`state.urls[id]`（导入时记录） > `meta.updateUrl`（源内声明）
- `GET /api/sources` 每条记录带 `updateUrl`，为空则不显示「更新」按钮
- `POST /api/sources/:id/update` 流程：拉取 URL → `validateMeta` 校验 → **校验新版本 `meta.id` 与原 id 一致** → 写回本地 → 重置健康度 → 重扫 → 返回 `{ source, previous, updated }`
- `updated: false` 表示版本号未变（内容可能变化），前端提示「已是最新版本」

**内置源如何更新**：内置源文件在仓库内只读，更新时写入 `data/sources/<id>.js`。`scan()` 先扫用户目录再扫内置目录，同 id 时用户副本优先，因此更新后无需改动仓库文件，删除该用户副本即可回退到内置版本。

**拉取策略**：`fetchSourceCode()` 普通站点先直连、失败或非 2xx 且配置了全局代理时再走代理；GitHub 系域名（github.com / *.githubusercontent.com）直连易被黑洞，配了代理时**统一只走代理**（不回退直连），源导入、源/插件更新、仓库同步与片源图标下载共用同一条策略。

**仓库清单与运行时一致性**：`index.json` 清单带 cache-bust 查询串拉取，避免 raw CDN 刚推送后返回旧 hash；`fetchRepoVerified()` 下载内容与清单 hash 不一致时自动带 cache-bust 重下一次，仍不一致则报错不落盘。`scan()` 遇到源文件内容/路径变化或旧 `runtime.disposed` 时会释放并重建 worker，修复「更新源后下一次请求报源已释放」与同步后仍跑旧 code 的问题。

已知缺口：6 个内置源的 `updateUrl` 指向尚未创建的 GitHub 仓库，点击更新会返回 `UPSTREAM 下载源失败`。

## 5. 沙箱与基础设施

### 5.1 沙箱

- 每源一个 `worker_threads` Worker，内部用 `vm.createContext` 执行。
- 禁用字符串和 WASM 动态代码生成。
- 源内网络只能经 bridge 回主线程的 `safeFetch`，具备 SSRF 防护、DNS pinning 和响应大小限制。
- 默认资源限制：old space 64 MB、young space 16 MB、stack 4 MB。
- 调用默认超时 40 秒，VM 单次同步执行限制 5 秒。
- 模块级状态在 Worker 存续期间保留，因此源可以缓存镜像、会话和详情。
- 空闲回收：worker 无在途调用后空闲 10 分钟自动 terminate（`SOURCE_WORKER_IDLE_MS` 可调，最小 30s），下次调用按需重建并重新 `init`，避免按已启用源数量常驻多个 isolate 吃内存。
- 并发上限：同时存活 worker 默认 4 个（`SOURCE_WORKER_MAX_LIVE`），超出按最近最少使用淘汰空闲 worker（有在途调用的不淘汰）。
- 零拷贝桥接：主线程回传源 `fetch()` 响应时只保留一份原始字节，能独占 ArrayBuffer 时随 `postMessage` transfer 给 worker；文本/JSON 由 worker 按需解码，`res.body`、`text()`、`json()`、`arrayBuffer()` 共享同一份字节。

本轮新增标准 WebCrypto 能力：

- `crypto.subtle.generateKey/exportKey/importKey/deriveBits/deriveKey`
- `crypto.subtle/encrypt/decrypt/digest/sign/verify`
- `crypto.getRandomValues`

只包装标准 WebCrypto 运算，不向源暴露 Node `crypto`、`process` 或文件系统。黄果 AI 的 ECDH/HKDF/AES-GCM 播放握手依赖此能力。

同时新增标准 Web Streams 压缩能力（宿主侧用 Node `zlib` 同步完成，源脚本不接触 zlib）：

- `new CompressionStream("gzip")` / `new DecompressionStream("gzip")`
- 提供 `writable.getWriter()` 的 `write/close` 与 `readable.getReader()` 的 `read`

黄豆源的请求体与响应体都包成 `gzip(AES-256-CBC(json))`，依赖该能力。

### 5.2 健康度

- 第一次失败：冷却 30 分钟。
- 第二次失败：冷却 24 小时。
- 三次及以上：永久停用。
- 任一次成功清零。
- 调试时可调用 `POST /api/sources/:id/enable`，body `{"enabled":true}`，会重置健康度。

### 5.3 播放令牌

- 16 字节随机 hex。
- TTL 10 分钟。
- 保存源、目标 URL、Referer、Cookie、User-Agent、CDN 头、代理和主机白名单。
- 302 和 m3u8 子地址的新主机会逐层并入白名单，避免成为开放代理。

### 5.4 播放代理

- m3u8 请求不透传 Range，必须取得完整清单并重写。
- 媒体分片透传 Range，支持 206。
- 强制上游 `Accept-Encoding: identity`，避免压缩影响 Range。
- 被墙 CDN 可经代理回源，代理地址见 5.6「代理配置」。
- 黄果 AI 的 `x-cdn-auth`、`x-cdn-app` 已加入令牌并随上游请求发送。

### 5.4.1 代理配置

`kernel/proxy.mjs` 自实现隧道，不依赖第三方包：

| 能力 | 说明 |
| --- | --- |
| HTTP / HTTPS 代理 | `CONNECT` 隧道 + Basic 认证 |
| SOCKS5 / SOCKS5H | 自实现 greeting → 可选用户名密码认证 → CONNECT；域名交给代理解析（等价 socks5h） |
| 目标协议 | https 目标在隧道上再做 TLS（`TunnelHttpsAgent`），http 目标直接裸连接（`TunnelHttpAgent`） |
| Agent 缓存 | 按 `协议|代理地址` 缓存，上限 32 条，超出清 1/4 |

代理地址优先级（`SourceRegistry.proxyUrlFor`）：

```text
源内 meta.proxy（源作者写死）
  > 设置页 proxy.url
  > 环境变量 OUTBOUND_PROXY / HTTPS_PROXY / HTTP_PROXY
```

- 设置页 `proxy.enabled = false` 时全局一律直连，按源开关不生效。
- 按源开关存 `data/sources.json` 的 `proxy` 映射；**只有显式关闭才写 `false`，启用则删键**，未配置过的源默认走代理。
- 生效链路全覆盖：源脚本 `fetch()`（列表/详情/搜索）、播放 m3u8 与分片、封面代理、源文件下载与更新。
- `kernel/http.mjs` 的 `request(url, { proxy })` 直接用上面这套隧道 Agent，`requestVia` 只是它的薄封装；**全项目不再 spawn curl 子进程**，HTTP / HTTPS / SOCKS5 都由原生连接池处理。
- `SourceRuntime` 收的是 `proxyProvider` 回调而非快照，改设置/切开关**无需重建 worker**。
- 安全边界：走代理时域名由代理解析，`safeFetch` 跳过 pinned lookup，只保留「主机名不是内网」校验；直连路径仍用 `createPinnedLookup` 防 DNS Rebinding。

### 5.5 媒体缓存与分片调度

三个模块协同，全部可热更新，无需重启：

| 模块 | 作用 |
| --- | --- |
| `kernel/mediacache.mjs` | 两个 LRU：封面 600 条 / 64MB / 6h / 单张 1MB；分片 240 条 / 128MB / 30min / 单片 8MB（1GB 容器内总缓存预算控制在 192MB） |
| `kernel/segqueue.mjs` | 分片并发信号量（1..8，默认 3）、同 URL 合并（`flights`）、预热不排队 |
| `kernel/m3u8ad.mjs` | 三层广告过滤 + 从清单里提取预热目标 |

- 缓存淘汰按「条目数 + 总字节」双上限，命中后移到队尾维持 LRU。
- `GET /api/cache` 同时返回缓存/队列、`workers`（存活/上限/空闲回收时长）与 `memory`（rss、heapUsed、heapTotal、external、arrayBuffers，单位 MB）；设置页缓存卡片直接展示进程内存与存活源 worker。
- 封面响应带 `x-cache: HIT|MISS`，便于用 curl 直接判断命中。
- `isCacheableSegment()` 只看 URL 的 `pathname` 后缀和 content-type，**不因为带签名 query 就放弃缓存**。
- 分片预热：拉完清单后取前 `prefetchCount` 个分片，第一片同步等（6s 截止），其余按 150ms 间隔 `queue:false` 入队——没有空位就直接放弃，让位给正在播放的请求。
- 广告过滤三层：URL 特征（`/ad/`、`advert` 等）→ 分组时长/数量异常 → 片头累计时长超阈值。多分组等长封装不误杀。

### 5.6 运行时设置

`kernel/settings.mjs`，落盘 `data/settings.json`，300ms 合并写盘。五组共 21 项：

```text
playback  autoNext / rememberProgress / resumeThresholdSec / muteOnStartup /
          volume / rate / playbackFallback / adFilter / prefetch / prefetchCount
ui        theme(auto|dark|light) / density(comfortable|compact) / showRemarks
network   segConcurrency(1..8) / imageCacheMB / segmentCacheMB / segmentCacheTTLMin
proxy     url(代理地址，空=用环境变量) / enabled(总开关)
sources   order[] / hidden[]
```

- 读取时与默认值逐字段合并，缺字段不会变成 `undefined`。
- `ENUMS` 校验 theme/density，`RANGES` 对 8 个数值项做 clamp。
- `proxy.url` 额外用 `isProxyUrl` 校验协议，非法值直接丢弃回退默认，避免运行时才炸。
- 改动后 `applyRuntimeSettings()` 立即调 `configureCaches()` + `setConcurrency()`，缓存容量与并发热生效。

### 5.7 前端壳

零构建三件套：`web/index.html` + `web/style.css` + `web/app.js`，原生 DOM，无框架无打包，HLS 用本地 `vendor/hls.light.min.js`。

- 主题：`<html data-theme="dark|light" data-density="comfortable|compact">`，`ui.theme=auto` 时走 `matchMedia` 并监听变化；`#themeColor` meta 随主题改写。
- 设计 token：`--p-canvas / --p-bg / --p-s1..s4 / --p-on / --p-mut / --p-dim / --p-primary / --p-line`，浅色在 `html[data-theme="light"]` 整块覆盖；层级用 `--elev-1/2/3` 阴影而非分割线。
- 布局：顶部固定 `.topbar`（品牌 + 分区 + 搜索 + 源管理），底部 `#tabbar` 四视图（浏览 / 历史 / 收藏 / 设置）。
- 视图：`setView()` 分发；历史与收藏读 `dh_history` / `dh_favs`（上限 60 条）。
- **片源图标**：图标地址写在源脚本 `meta.icon`（GitHub 仓库 `web/brand/drama/<id>.png` 的 raw 地址）；前端 `brandLogo()` 请求 `/api/brand?id=<id>`，后端首次从远端拉取后写入内存 LRU + 磁盘 `data/brand-cache/`，之后依次命中，远端不可达时仍可用本地缓存；前端失败时回退本地 `/brand/drama/<id>.png`。
- **浏览页每个源两页**（第 20 条）：源 chip 行下方是 `.browse-bar` 内的 `.segmented` 分段控件，切换 `state.browseTab`：
  - **榜单页**（`shelf`）：`loadShelf()` 每个 `rankings` 拉首页 12 条，渲染成多行横向滚动货架（`.shelf` + `.shelf-head` + `.shelf-track`），`SHELF_SIZE=12`。榜单不足 `SHELF_MIN_ROWS=3` 个时用 `class` 补货架。每行「查看全部」跳筛选页并选中该行 tid。
  - **筛选页**（`filter`）：`class` 导航 chip（榜单 id 若被选中会临时插到行首）+ 折叠筛选面板 + 海报网格 + 「加载更多」。筛选值按槽位独立高亮、独立清除。
  - 搜索态不分页，两个 tab 都直接出结果网格。
- 播放器：`#playerOverlay` 全屏浮层，倍速 0.75/1/1.25/1.5/2 循环、静音、上/下集、`loadedmetadata` 续播（`resumeThresholdSec` + 距结尾 5 秒保护）、`ended` 自动连播、`timeupdate` 5 秒节流写历史、HLS fatal 时按 `playbackFallback` 切 `data.directUrl`。

### 5.8 插件运行时（Cloudflare Worker 形态）

`server/plugins.mjs` 让项目能直接跑「单文件 Worker 脚本」，与第 4 节的 `spider` 源契约**互不相干**，属于第二套接入形态。

- 目录约定：`plugins/<id>.js`，`export default { async fetch(request, env, ctx) }`；`id` 就是文件名去 `.js`。
- 挂载：`/plugin/<id>/<插件自己的路径>`。转发时**剥掉** `/plugin/<id>` 前缀，插件内看到的 `url.pathname` 与它原本预期一致。
  - `/plugin/worker-a/health` → 插件内 `/health`
  - `/plugin/worker-a/<KEY>/v1/rankings` → 插件内 `/<KEY>/v1/rankings`
- 宿主补的三件套（CF 专有、Node 没有的）：
  | 能力 | 实现 |
  | --- | --- |
  | `caches.default` | `MemoryCache`：内存 LRU 200 条 + 总量 64MB + 单条 8MB 上限，按响应 `cache-control: max-age` 计 TTL，缺省 1800s |
  | `env.HG_KV` | `KvStore`：落盘 `data/plugins/<id>.kv.json`，支持 `expirationTtl`，300ms 合并写 |
  | `ctx.waitUntil` | 收集 Promise，响应发出后继续跑，失败只记日志（对应 WorkerA 的下一窗预热） |
- `env.RELAY_KEY` 由 `data/plugins.json` 的 `keys.<id>` 注入，**改 KEY 不用改插件源码**；留空时插件回退到自己的默认 `SERVICE_KEY`。
- 状态文件 `data/plugins.json`：`{ "disabled": ["id"], "keys": { "id": "KEY" }, "names": { "id": "显示名" } }`；`names` 存上传时的文件名，列表展示用，不影响挂载路径。
- 加载失败不炸服务：`item.error` 记原因；**热加载失败时保留旧 handler 继续跑旧版本**，不会因为一次坏包把线上插件打死。
- `import` 带 `?v=<mtimeMs>`，改完插件文件**重启进程**即可拿到新版本（ESM 模块缓存按 URL 区分）。
- 更新插件不用重启：`POST /api/plugins/:id/reload` 用**自增序号**查询串强制重新 import（同一毫秒连续上传也不会命中缓存）；前端入口在「源管理」页底部的「插件」分组（状态 / 挂载地址 / 更新时间 / 上传更新 / 重新加载 / 启停）。
- 页面上传：`POST /api/plugins` body `{"id":"worker-a","name":"聚合短剧Worker-v1.1","code":"..."}`。行内「上传更新」固定用该行 `id`，**不管上传文件名/显示名叫什么，都覆盖 `plugins/<id>.js`**；`await` 返回时内存 handler 已替换。加载失败会把旧文件内容写回并继续跑旧版本，显示名也不改。新 id 即新增，不用重启。后端只做两条硬校验：必须含 `export default`、id 只允许 `[\w.\-]`。
- 请求/响应双向桥：Node `IncomingMessage` → Web `Request`（请求体上限 8MB），Web `Response` → `ServerResponse`（流式回写，自动补 `access-control-allow-origin: *`）。
- 宿主进程内调插件：`plugins.call(id, subPath, init)` 直接用已加载的 `handler.fetch`，**不走 HTTP**（避开私网抓取校验，也省回环）；`subPath` 是 KEY 之后的路径（如 `/play`），KEY 由宿主补进 pathname 并注入 `env.RELAY_KEY`（`data/plugins.json` 没配时用内部值 `local-call`）。
- `index.mjs` 里 `plugins.handle()` **必须排在 `serveStatic()` 之前**，否则 `/plugin/*` 会被当成静态文件 404。

已知边界：插件内 `fetch` 走 Node 原生直连，**不吃项目的代理设置**；插件若用 `new URL(req.url).origin` 拼回自己的地址（WorkerA 的 `rb-relay` 就是这么干的），拼出来的会是 `/<KEY>/rb` 而少了 `/plugin/<id>` 前缀，该分支在宿主下不可用。榜单 / 封面 / 播放中转等主要链路不受影响。


### 5.9 Rex 短剧模块（`server/rex.mjs`）

**参考**：MorePlay（catpaw 容器内 `/bridge/widget.js`、`/bridge/widgets.rex`）与 VigilRec 的 `relay_api.rs`（`/api/relay/rex.js`、`/api/relay/widgets.rex`）。

**接口**（均在 `/api` 下，Rex 拉模块时不带登录态）：

| 路由 | 说明 |
| --- | --- |
| `GET /api/rex/link` | 设置页使用，按请求 Host（含反代 `x-forwarded-proto`）返回 `url`、`collection_url`、已启用 `sources` |
| `GET /api/rex/widget.js` | 单文件 Rex 模块（`application/javascript`，开头 `var WidgetMetadata`），按已启用源动态生成 |
| `GET /api/rex/widgets.rex` | Rex 合集清单：`{title, description, widgets:[{id,title,version,requiredVersion,description,author,url}]}` |

**模块契约**（对齐 MorePlay 短剧模块）：

- 顶层 `id=app.dramahub.shortdrama`、`contentType="shortDrama"`、`continuousPlay=true`、`detailCacheDuration=300`；
- `globalParams`：`server`（默认导入地址，可覆盖）、`externalServer`（外网地址，可选；内网网络层不可达时自动回退，HTTP 业务错误不切换）、`accessCode`（私密区访问码，**不内嵌** `PRIVATE_ACCESS_CODE`）；
- 每个已启用源一个 module（`source_<id>`、`functionName=loadList`）：
  - `sourceId` constant；
  - `categoryId` enumeration = 源 `home().class` + `home().rankings`（榜单 tid 同样可直接分类查询，去重保序），带 `dynamicOptions` → `loadCategoryOptions` 实时刷新 `/api/home?source=<id>`；
  - 每个筛选组一个 `filter_<index>` enumeration，首项「全部」值 `__all__`，组内 `types` 转成 `belongTo.categoryId` 作用域；
  - `page` type page；`editActions.refreshList`。
- 另有 `loadResource`（type `stream`）与顶层 `search`（跨所有启用源并行 `/api/search?source=<id>`，单源失败忽略）。
- 模块 JS 只是薄客户端，运行时直接调用既有接口：`/api/category?source=&tid=&page=&f_<key>@<index>=`、`/api/search`、`/api/detail`、`/api/play`、`/api/home`；私密区访问通过 `x-access-code` 请求头。
- 链接编码：`dh:` + `encodeURIComponent(JSON)`；列表项 `{s,v,n,c,r}`；分集项 `{s,v,f,e,n,c,t}`（`f`=播放线路 flag，`e`=源侧分集 id）。`loadDetail` 返回 `episodeItems`（默认第一线路，与前端 `/api/detail` 归一化一致，详情与分集带 `playerType:"app"`），`loadResource` 以 `s/f/e` 调 `/api/play` 并返回 `{name,url,description,playerType:"app",customHeaders:{X-Forward-Skip-Redirect-Probe:1}}`；只拿到详情链接未选分集时自动播放第一集。
- 对外根地址优先级：`PUBLIC_URL` 环境变量 > 反代头（`X-Forwarded-Proto/Host`、`Forwarded`、`X-Original-Host`）> `Origin`/`Referer` > `Host`，对齐 VigilRec `base_url_from_headers`；未固定 `PUBLIC_URL` 时反代需透传外部域名。
- 目录缓存：按 `源 id@version` 指纹 + 5 分钟 TTL；源启停/更新后指纹变化立即重建；源首页拉取失败时仍保留该源模块，仅以「全部 (`__all__`)」分类兜底。
- 设置页「Rex 播放器」分组展示导入链接、合集链接与「下载 .js」按钮；复制在非 HTTPS 下用 textarea 兜底 `execCommand("copy")`。
- 1.0.8 修复：源顺序按 `settings.sources.order`（正经源在前、红果第一、私密源最下，顺序变化计入目录指纹）；列表/详情/分集项 `id` 统一为可解码 link、`mediaType` 统一 `tv`；`dhCover()` 补全源内相对封面；`loadDetail`/`loadResource` 兼容 `input.url`/`params.url`；设置页改为二级分区（主页 6 个入口：播放 / 界面 / 缓存与网络 / 代理 / Rex 播放器 / 数据）。

## 6. 已完成源

### 6.1 正经侧

#### 西饭 `xifan`

- Host：`https://xifan-api-cn.youlishipin.com`
- 分类、详情、播放已端到端验证。
- 播放 MP4 Range 返回 206。
- 三能力：8 个平铺 `duanjuCategory` 作 `class`（第 21 条后收敛为首项 `68@都市`，其余下沉）；`duanjuCategoryMapping` 的 5 组 `subCategories` 作 `filters`（推荐/情节/角色/主题/集数，39 项，实测全部生效）；无独立榜单接口，用首推分类 `68@都市` 映射热播榜。

#### 七猫 `qimao`

- Host：`https://api-store.qmplaylet.com` / `https://api-read.qmplaylet.com`
- 自带 MD5/Base64 签名。
- 分类、详情、m3u8、AES key、TS 分片已验证。
- 修复过 Range 导致清单只返回 206/截断的问题。
- 三能力：`tag_categories` 第一组（精选）作 `class`，其余 4 组（57 个标签）作 `filters`；无榜单接口，`tag_id=0` 热播 / `-1` 新剧做语义映射。
- **已知限制**：不支持多标签组合，一次只能一个 `tag_id`；`sort` 参数验签能过但结果无变化。

#### 星芽 `xingya`

- Host：`https://app.whjzjx.cn`
- 登录换 token，分类、详情和 MP4 播放已验证。
- 三能力：`/cloud/v2/theater/classes` 拉真实 4 个剧场；第 21 条后 `2` 热播剧 / `7` 星选好剧 只进 `rankings`（`RANK_ONLY`），`class` 只留 `1` 剧场 / `3` 新剧；`class2_ids` 标签（**仅 `theater_class_id=1` 生效**）。
- v1.1.1（2026-12）：上游分类树字段由 `alg_class` 改为 `da_class`（`[{title,list:[{id,class_name}]}]`），已兼容两代结构，`filters` 合并「频道 + 类型」共 19 项；Rex 模块同时把 `rankings` 合并进分类枚举。

#### 牛牛 `niuniu`（已下架，2026-12-25）

- Host：`https://new.tianjinzhitongdaohe.com`（已全局停服：所有端口拒绝连接，check-host 多节点均 Connection refused；App Store 评论确认停运，App 已转型为新的「智同道合·网络表演平台」）。
- 源已移至 `data/sources-archive/niuniu.js`，配置与健康度条目已清理，不再加载。
- 历史实现保留备查：播放使用穿山甲签名，源内含纯 JS AES/HMAC 实现；三能力：`screenType` 树形 L3 的 `S` 码 30 项下沉到 `filters.typeId`，`class` 只留 `S1` 短剧；无榜单接口，默认 `playTotalNum` 降序映射热播榜。
- **关键坑**：`condition.classify` 不生效，只能用 `condition.typeId`。

#### 红果 `hongguo`

- 元数据：官网 SSR 的 `_ROUTER_DATA`（分类 / 榜单 / 详情）+ 公开搜索 JSON；详情页 `seriesDetail.vid_list` 拿全部分集 vid。
- 播放（v1.1.0）：**App 加密流 + 宿主侧 CENC 解密**，不在源里解密。
  - 源 `play()` 只回 `{ local: true, vid, url: "/api/hg/stream?vid=<vid>" }`，不再探测公开 mp4（公开目录只有前几集、且大量空包）。
  - 宿主 `POST /api/play` 见 `local` 分支：URL 指到 `/api/hg/stream`，`noDirect: true`，档位由 `resolveHongguoTier` 从 worker model 推。
  - `/api/hg/stream`（`server/hongguo.mjs`）：`plugins.call("worker-a", "/play", {vids:[vid]})` 取 5 档 `video_list`（全 H.265 `bytevc1`，`encrypt_info.encrypt=true`）→ `spade_a` 派生 16B key → 下载加密 mp4 → 样本级 CENC-AES-CTR 解密 + `encv/enca → hvc1/avc1/mp4a`、删 `sinf/senc/saio/saiz/sgpd/sbgp`、重算 box 长度并左移 `stco/co64` → 落盘缓存按 Range 回吐。
  - 档位顺序：`quality_type` 升序（1=1080p 优先）→ 40=360p；某档下载失败 / 体积不符自动降到下一档，全失败才 502。高码率“空包”问题因此被绕开。
  - 缓存：`os.tmpdir()/drama-hub-hg/<vid>-<tier>.mp4`，按 mtime 保留最近 18 个；同集同档并发合并成一次任务。
  - 实测：ep1/ep95/ep96 都 206；明文 `ftyp/moov/free/mdat`，`moov` 在 `mdat` 前（可边下边播），无 `senc/encv/sinf`。
- 已知限制：没有 ffmpeg，全链路纯 JS；**5 档全是 H.265**，Chrome（尤其 Android）常不能解码，Safari / macOS 可播；公开目录没有 H.264 兜底。
  - 解密产物本身合法：`stsd` 为 `hvc1`、`hvcC` 含 VPS/SPS/PPS，视频样本 NAL 长度自洽，macOS `avconvert -p PresetHEVCHighestQuality` 可转码成功。
  - “一直加载中”的真因是前端：`video` 原先只监听 `canplay` 移除提示、**没有 `error` 监听**，浏览器拒绝解码 H.265 时提示永不消失。已在 `web/app.js` 补 `error` 处理 + 12s 看门狗，明确提示改用 Safari / 切档重试（暂不做服务端转码）。
- 因为解密在宿主，源侧 `play()` 不再发网络请求，**不会再把上游抖动记成健康度失败导致冷却**。
- **2026-12-27 App 7.4.9.32 新协议**（旧 `video_tab` + x-argus 链回 200 空包）：`server/hongguo-native.mjs` 改走 `/service/2/device_register/` 明文注册 → `/novel/player/video_model/v1/` POST（`X-Khronos / X-Helios / X-Medusa` 签名，`_rticket` 偏移命中 selector 12）；`server/hongguo-sign.mjs` 换新签名；匿名设备复用、失败换新设备重试。

#### 围观 `weiguan`

- 小米系（成都分享信息传播有限公司），包名 `com.fenxiang.storyline`；API `https://api.drama.9ddm.com/drama/`，播放 CDN `https://tv-video.cdn.drama.9ddm.com`。
- 逆向自正式 APK（Retrofit 注解 + 拦截器链）。**请求要点：所有请求 query 必须带 `deviceId` + `os_type=2` + `clientInfo=<deviceId>`**，否则服务端返回 403 / `code 1002 oaid不能为空`。UA 用 `okhttp/4.12.0` 即可，普通 H5 接口免签名；但 `rank/list` 仍需会话签名（v1.1.0）：`POST session/create` 经 RSA 加密客户端 ECDH 公钥协商会话，之后按参数排序拼 `key+value` + timestamp + nonce 做 HMAC-SHA256，带 `X-Session-Id/X-Sign/X-Timestamp/X-Nonce`。榜单 `rank:1..5` 已恢复，各返回 30 条。
- 三能力：
  - `class`：`recommend` 推荐 / `drama_library` 短剧库 / `homepage_interaction` 互动（`home/tab` 的 tab 值）。
  - `filters.tab` 同上；`rankings`：`rank:1..5` = 热播/飙升/新剧/好剧/好看（`rank/index`）。
  - `search`：`POST home/searchV2` `{keyword,pageNo,pageSize}`。
- 列表接口：`POST home/tab` `{deviceId,page,pageSize,tab,userId,refreshCount}` → `recommendDramaList[]`（字段 title/oneId/vertPoster/shortPlayTag/viewCount/episodeCount…）；`GET rank/list?rankType&page&pageSize` → `data[]`；`POST home/recommend/category`（需 `clientInfo`）→ `recommendDramaList[]`，但 `categoryType 2-8` 无数据，仅 `1` 有量，故未作主分类。
- 详情 + 播放**同用** `GET play/h5/detail?oneId&playOrder&os_type=2`：
  - 详情取 `episodeCount` 作为总集数（如《石匠的耳朵》94 集），元信息 title/description/vertPoster/contentTags/cpName。
  - 播放：每集用 `playOrder=1..N` 取 `h5PlayUrl`(Base64) + `h5PlayKey`(Base64)，**AES-128-CBC 解密**：`raw=base64(h5PlayUrl); iv=raw[:16]; ct=raw[16:]; key=base64(h5PlayKey); pt=AES-CBC-decrypt`，得到 `{super,normal,high}` 三档 MP4 直链。源内优先 `high`→`normal`→`super`。
  - 沙箱坑：`crypto.subtle.decrypt` 返回宿主 realm 的 ArrayBuffer，沙箱 `TextDecoder.decode` 只认本地 realm 的 ArrayBuffer/View，须 `new Uint8Array(plain)` 重新包一层再 decode，否则报 `TextDecoder.decode 参数必须是 ArrayBuffer 或 TypedArray`。
- CDN 直链**无 Referer 依赖**，`Range` 请求实测 `206 + video/mp4`（`ftypisom`），末集亦可用。
- 端到端验证：`/api/home`、`/api/category?tid=recommend`、`/api/category?tid=rank:1`、`/api/search?wd=重生`、`/api/detail`（94 集）、`/api/play`（ep1/ep50/ep94）、`/api/stream`（206+ftypisom）均通过。

#### 百度 `baidu`（已下架）

- 用户明确不再需要百度平台，源已移至 `data/sources-archive/baidu.js`，配置与前端入口已清理。
- 历史协议复盘保留在 `docs/baidu-app-protocol.md`，仅作参考，不再加载。

### 6.2 私密侧

#### 剧果 `huangju`

- API：`https://api.huangju.net`
- 播放：`https://video.huangju.net`
- `tier: "private"`，`noDirect: true`。
- `/play/:episodeId` 返回 m3u8 和多条 CloudFront 签名 Cookie。
- 修复了 `Headers.forEach` 覆盖多个 Set-Cookie 的问题，runtime 改用 `getSetCookie()` 后以换行拼接。
- `video.huangju.net` 当前出口直连会 ECONNRESET，必须走 `OUTBOUND_PROXY=http://127.0.0.1:7897`。
- 首页 42 个分类、列表、7 集详情、播放、master/子清单和 TS 分片均已验证。
- 三能力（第 21 条后）：`class` 取 `dramaCount` 前 5 的干净短名；`filters.category` 135 项（已丢弃 0 剧量分类、按 `[,，、/|]` 截断逗号堆叠脏名）；`hot` 热门榜 / `new` 最新榜是真实排序位。

#### 黄果 AI `huangguoai`（v2.0.1，2026-12 重构）

- `tier: "private"`，`content: "AI 短剧"`，`noDirect: true`。
- 镜像（2026-12-25 更新）：`https://huangguoai.io`（主，可直连）→ `https://d15c5e.sugkkcrg.cc`（地址发布页备用线路，会更换）→ `https://d2f1636icqru0f.cloudfront.net` / `https://d2prlw64zv3q3a.cloudfront.net`（永久高速线路）→ `https://huang-guo.pages.dev`；`Promise.any` 探活后钉住。
- 旧主域名 `huangguoai.com` 与 `huangguoai.ai` 证书均已过期，已移出镜像列表，避免探活空等与「全部镜像无响应」误冷却。
- 站点已停用 `/api/edge/request`，改为直连官方 REST：
  - 列表 `GET /api/videos?page=&size=&sort=hot|new`（注意分页参数是 `size`，不是 `page_size`）
  - 频道 `GET /api/videos/category/{slug}?page=&size=&sort=`
  - 榜单 `GET /api/ranks/hot`、搜索 `GET /api/search?q=&page=&size=`
  - 详情 `GET /api/videos/{id}` → `episodes[{ep_num,title}]`
  - 播放 `POST /api/videos/{id}/episodes/{ep}/playback` body `{}` → `streams.main` m3u8 + `cdn.{authValue,app}`
- 旧 `/api/videos/{id}/play?ep=N` 持续返回空 `video_url`，不能再用。
- 封面在 `pic.bnghgs.cn`（旧域名 `pic.hfdqcn.cn`，均为 AES-128-CBC，key/iv 与 `cover.mjs` 一致）。新 CDN 不在宿主 `/api/cover` 白名单内，源内改写为 `/plugin/cover-hgai/cover?u=...`，由随 `plugins/` 挂载的 `plugins/cover-hgai.js` 解密输出（按「主机+路径」缓存，`auth_key` 轮换也能命中）；NAS 只需更新插件与源文件，无需重建镜像。封面 URL 自带短时 `auth_key`，每次列表请求会刷新。
- 三能力不变：`class` 只留 `new` 最新；`filters.cate_id` 4 项；`hot` 走 `/api/ranks/hot` 独立热门榜。
- 实测：热门榜 20 条、AI 短剧频道 24 条/页、搜索 20 条/页、详情 18 集、播放 m3u8、`/api/stream` 200、Range 分片 206。

#### 黄豆 `huangdou`（2026-12 接入）

- `tier: "private"`，`content: "成人短剧"`，`noDirect: false`。
- 线路池：`lzlukvca.cc` / `psfxhhox.top` / `sxqirtho.top` / `qicuknlj.top` / `hddj05.com` 等 8 条；逐条重试并记住可用线路。
- 协议（Forward Widget v3 加密请求）：
  - `POST {host}/api{path}`，body = `IV(16) + AES-256-CBC(gzip(JSON{token, deviceId, data}), key, iv)`
  - `key = HMAC-SHA256(platform_key, hex(requestId))`
  - `sign = MD5("Dart|{sessionId}|{rid}|{ts}|{host}/api{path}") + "-" + ts`
  - 响应同 key 解密、gzip 解压；偶发节点返回无法解密的包，靠多线路重试恢复。
- 接口：`/login/device` 取 `token_user_id`；`/drama/navList` 9 个频道；`/drama/list`（`order=hot|new`、`keywords`）；频道内 `navFilter` 首项有 `tab` 时走 `navBlock`（单页 137 条，page=2 为空），否则 `/drama/list?cat_id=...`；`/drama/detail`；`/drama/play` 返回 `lines[{name:"free", url}]` 签名 m3u8。
- 封面为 CloudFront 明文图，无需解密。
- 沙箱依赖：`CompressionStream` / `DecompressionStream("gzip")`（见 §5.1）。

#### 野果 `yeguo`（v1.0.1，2026-12 接入）

- `tier: "private"`，`content: "成人短剧"`，`noDirect: false`。
- 线路池（2026-12-25 更新）：`https://ygdj39.com/api.php`（主，直连可用）→ `https://api1.ldlmkzcq.cc/api.php`（备用，部分网络需代理）→ `https://adviser.tjecfkte.cc/api.php`（备用，Cloudflare，需代理）；成功线路置顶。
- 旧线路 `www.yeguodj.com` / `yeguodj.com` 证书已过期，`analyze.buxefaex.cc` 已解析到 `0.0.0.0`，均已移除；`SITE`/Referer 同步改为 `https://ygdj39.com`。
- 协议：公共表单字段（`bundleId=com.pwa.mater` 等）拼在 URL 或表单；响应 `{errcode, data}`，`data` 为 Base64(AES-128-CBC)，key/iv 是 16 字节 ASCII 串 `2acf7e91e9864673` / `1c29882d3ddfcfd6`（不是 hex 解码）。
- 接口：`GET /api/home/contentOptions` 取 `video_filter.{theme,setting,background,time}`；`POST /api/theater/exploreList`（`theme` / `recommend=1|2` / `setting` / `background` / `time`）；`POST /api/search/result`；`POST /api/playlet/detail`（分集 `id` 是 episode_id）；`POST /api/playlet/play` → `video_url` m3u8。
- 封面在 `pic.biacea.cn`（AES-128-CBC，同 `cover.mjs` key/iv），宿主 `/api/cover` 解密输出。
- 实测：主题 8 个、筛选 3 组、搜索 20 条/页、详情 6 集、播放 m3u8、`/api/stream` 200、Range 分片 206。

### 6.3 待接入源（B哥短剧合集 2026-11-16）

来源：B哥的短剧合集（更新 2026-11-16），模块作者 Merlin、Bolinxxlin，模块地址 `https://t.me/c/4406303336/50946`（Telegram 私有频道，需登录，无法直接抓取）。

- **正经影视模块 v1.1.38**（12 个平台）：河马、七猫、星芽、围观、百度、薏米、山海、好看、西饭、星星、五一、喜福；再加红果（共 13 个源 / 13 个榜单）。
- **NSFW 成人模块 v1.1.38**（7 个）：禁果、狂飙、麻豆、野果、黄剧、黄果、五一。

对照现状（完整平台清单、别名去重与接入顺序见 `docs/platforms.md`）：

| 站点 | 状态 |
| --- | --- |
| 红果 | 已接入并启用（`data/sources/hongguo.js` v1.3.0，原生 App 搜索/分集/首页/分类/榜单 + 原生 1080P 取流解密，官网 360P 仅兜底） |
| 河马 | 已接入（`data/sources/hema.js` v2.0.0，App 协议全集） |
| 围观 | 已接入（`data/sources/weiguan.js` v1.1.0，App/H5 接口全集，榜单会话签名，AES 解密直链） |
| 百度 | 用户确认不再需要，已下架归档到 `data/sources-archive/baidu.js` |
| 牛牛 | 上游已全局停服（App 停运），无法修复，已归档到 `data/sources-archive/niuniu.js` |
| 七猫 / 星芽 / 西饭 | 已从归档恢复并实测通过（`data/sources/{qimao,xingya,xifan}.js`；星芽改为随机设备号自动注册，避免共享设备被禁用） |
| 黄豆 / 黄果 AI / 黄果旧版 / 野果 | 已接入私密区（全部 App / 官方接口实现，播放走宿主代理，不依赖网页抓取） |
| 剧果 / 禁果 / 禁果短剧 | 已去重下线到 `data/sources-archive/`：剧果与黄果系同源、禁果短剧与黄豆同平台、禁果旧接口正片基本需会员且点播易报错 |
| 帝果 | Veyra 参考为 HTML 苹果 CMS 站且直连超时，未接入（按「不要 Web 降级」暂缓） |
| 薏米、山海、好看、星星、五一、喜福 | 正经侧待新增（暂无可用 App 源） |
| 狂飙、麻豆、黄剧 | 私密侧待新增（暂无可用 App 源） |

待确认：`五一` 在正经与成人两个模块都出现，需确认是同一站点还是同名不同站；当前启用私密源为黄豆、黄果 AI、黄果旧版、野果，完整去重依据见 `docs/platforms.md`。

## 7. 本轮关键修改文件

### 7.1 后端新增

- `server/kernel/settings.mjs`：运行时设置持久化，五组 21 项，落盘 `data/settings.json`，300ms 合并写。
- `server/kernel/mediacache.mjs`：封面 / 分片双 LRU，支持双上限淘汰、TTL、`configure()` 热更新、`stats()`。
- `server/kernel/segqueue.mjs`：分片并发信号量、同 URL 合并、预热（第一片同步、其余不排队）。
- `server/kernel/m3u8ad.mjs`：三层广告过滤 `stripAdGroups()`、预热目标提取 `collectSegmentTargets()`、`isVodPlaylist()`。

### 7.2 后端改动

- `server/api.mjs`：新增 `/api/settings`（GET/PATCH/POST，POST 支持 `{reset:true}`）与 `/api/cache`（GET 返回 `{cache,queue}`，POST 支持 `{which}`）；`applyRuntimeSettings()` 联动缓存与并发；`parseFilter()` 支持 `f_<key>@<slot>`，剥槽位后按 key 归并取最后一个。
- `server/stream.mjs`：分流 `serveCached` / `servePlaylist` / `serveSegmentWithCache` / `pipeMedia`；新增 `normalizeMediaType()` 纠正上游错误 MIME；`MAX_PLAYLIST_BYTES=4MB`、`MAX_SEGMENT_BYTES=8MB`。
- `server/cover.mjs`：接入 `imageCache`，响应带 `x-cache: HIT|MISS`。
- `server/index.mjs`：启动时 `initSettings()` + `configureCaches()` + `setConcurrency()`。

### 7.3 前端

- `web/index.html`：`data-theme` / `data-density` 双属性、`#themeColor` 动态 meta、顶栏 + 底部四视图 tabbar、详情/播放器/设置三容器。
- `web/style.css`：`--p-*` 五层语义 token（canvas/bg/s1..s4）+ 深浅双主题全量覆盖 + `--elev-1/2/3` 阴影层级 + `--glass` 毛玻璃 + `--ink` 视频浮层固定色。
- `web/app.js`：设置页「播放 7 项 + 2 个条件项 / 界面 3 项 / 缓存与网络 4 项 / 数据 5 项」+ 缓存统计面板 + 三个清理按钮；历史/收藏 localStorage；播放器倍速/静音/上下集/续播/自动连播/兜底直连；搜索分页修复；**浏览页两页制**（`browseTab: shelf|filter` + `loadShelf()` + `renderShelfPage()` / `renderFilterPage()` / `renderItemGrid()`）；筛选值按 `@slot` 独立维护。
- `web/style.css`：新增 `.browse-bar` / `.shelf` / `.shelf-head` / `.shelf-title` / `.shelf-more` / `.shelf-track` / `.shelf-skel` 货架样式。

### 7.4 源维度收敛（第 21 条）

- `server/builtin/huangju.js`：新增 `cleanCategoryName()`；`home()` 丢弃 `dramaCount<=0`、截断脏名、按剧量降序、`class` 取前 5。
- `server/builtin/xingya.js`：新增 `RANK_ONLY`，`2/7` 只进 `rankings` 不进 `class`。
- `server/builtin/niuniu.js`：`class` 收敛为 `[{S1, 短剧}]`，30 个 L3 下沉 `filters.typeId`。
- `server/builtin/huangguoai.js`：`class` 收敛为 `[{new, 最新}]`。
- `server/builtin/xifan.js`：`class` 收敛为首个分类。

**重要**：builtin 源在服务启动时加载进 worker，改完源码必须重启进程才生效。

### 7.5 代理配置（第 22 条）

- `server/kernel/proxy.mjs`：整体重写。新增 SOCKS5 握手（含用户名密码认证）、`TunnelHttpAgent`（http 目标裸隧道）、`proxyAgentFor(proxyUrl, protocol)`；`pickProxy()` 协议白名单放宽到 `http/https/socks5/socks5h/socks4/socks4a`。
- `server/kernel/net.mjs`：`requestOnce` 走代理时用 `proxyAgentFor()` 且跳过 pinned lookup；`safeFetch` 增加 `proxy` 参数并在重定向中透传。
- `server/kernel/sandbox/runtime.mjs`：`SourceRuntime` 接收 `proxyProvider` 回调，`handleFetch` 每次现取代理，源脚本 `fetch()` 终于能走代理。
- `server/kernel/settings.mjs`：新增 `proxy` 组（`url` / `enabled`）+ 字符串 coerce 分支 + `isProxyUrl()`。
- `server/sources.mjs`：`globalProxy()`（设置页 > 环境变量，总开关关闭返回空）、`proxyAllowed()`、`proxyUrlFor()`、`setProxy()`；`list()` 每行带 `proxyEnabled` / `proxy`；`update()` 也按该源代理下载。
- `server/api.mjs`：新增 `POST /api/sources/:id/proxy`；播放令牌的 `proxy` 改由 `registry.proxyUrlFor(source)` 统一解析。
- `server/stream.mjs`：http 目标也走隧道（原先只代理 https）。
- `server/kernel/http.mjs`：`request()` 增加 `proxy` 参数，直接复用 `proxyAgentFor()` 的隧道 Agent；删除 curl 子进程实现，`requestVia()` 退化为薄封装。源文件下载与更新不再依赖外部 curl。
- `server/cover.mjs`：封面拉取传 `proxy: globalProxy()`，加密封面也跟随代理设置。
- `web/app.js`：设置页新增「代理」组（总开关 + 地址输入框 `textRow()`）；源管理每行新增「走代理 / 直连」按钮。
- `web/style.css`：新增 `.text-input-row`。

### 7.6 聚合与播放基座（第 23 条）

**后端**

- `server/api.mjs`：`normalizeDetail()` 改为调用新增的 `parseRoutes()`，按 `$$$` 拆出全部线路写进 `routes[]`；`flag` 从「`vod_play_from` 原串」改为「首条线路名」，避免把 `$$$` 串当线路标识传给 `play()`。
- `server/api.mjs`：`/api/search` 支持 `source=all`（缺省同样视为聚合），新增 `searchAll()`：`Promise.allSettled` 并行问同一 tier 下所有启用源，单源失败记入 `errors[]` 不拖垮整体；只搜单一 tier，私密结果不会漏进公开页。

**前端**

- `web/app.js`：搜索页正经区分流到聚合接口并按源分组渲染（`renderSearchGroups()`），私密区仍走单源搜索。
- `web/app.js`：详情页新增线路 chips（多线路才显示）+ `dh_routes` 按源记忆上次选中线路；`saveRoutePref()` / `preferredRoute()`。
- `web/app.js`：播放器重写——`retryLater()` 指数退避重试（`1s/2s/4s`，`MAX_RETRY=3`）；超限后多线路自动换线路，单线路弹 `stage-error` 面板（重试 / 换线路）；`cleanupMedia()` 统一销毁 HLS 与 video；`playerGen` 代次守卫异步回调；工具条支持循环切线路；`playCache` 复用 4 分钟内的 `/api/play` 结果并预取下一集。
- `web/style.css`：新增 `.route-chips` / `.search-group` / `.search-count` / `.stage-error`。

**实测（2026-11-17，临时移回 qimao / xifan 两源）**

```text
GET /api/search?wd=                      → 400 {"code":"BAD_INPUT","error":"缺少搜索关键词"}
GET /api/search?source=all&tier=serious&wd=总裁
  → { scope:"all", groups:[{source:"qimao",...},{...}], errors:[] }
GET /api/detail?source=qimao&id=3793      → routes: ["七猫短剧"/68集]，flag=七猫短剧，episodes=68
GET /api/detail?source=xifan&id=...       → routes: ["西饭短剧"/89集]
GET /api/play?source=qimao&flag=七猫短剧   → url/directUrl 正常签发
GET /api/stream?t=...                     → 200，返回重写后的 m3u8
```

> 当前 6 个归档源均为单线路，多线路分支未拿到真实双线路源做端到端验证；`parseRoutes()` 逻辑已在单线路与空段场景下实测通过。

### 7.7 插件运行能力（第 24 条）

**新增**

- `server/plugins.mjs`：`PluginRegistry` + `KvStore` + `MemoryCache` + Node↔Web 请求桥，详见 5.8。
- `plugins/worker-a.js`：`聚合短剧WorkerA-v2.6.9.js` 原样拷贝（301591 字节），零改动。

**改动**

- `server/index.mjs`：引入并实例化 `PluginRegistry`（`dir=plugins/`，`dataDir=data/`）；`createApi({ registry, plugins })`；请求进来后 `/api/*` 之前不动、`serveStatic` **之前**插 `if (await plugins.handle(req, res, url)) return;`；启动日志补插件加载行。
- `server/api.mjs`：`createApi` 签名扩成 `{ registry, plugins }`；新增 `GET /api/plugins`、`POST /api/plugins`（上传）、`POST /api/plugins/:id/enable`、`POST /api/plugins/:id/reload`。
- `server/plugins.mjs`：加载逻辑抽成 `load(item, fresh)`，`reload(id)` 用 `Date.now()` 查询串绕开 ESM 缓存；`install(id, code)` 落盘后立即加载；`list()` 多返回 `mount`。
- `web/app.js`：`renderManage()` 并行拉 `/sources` 与 `/plugins`，底部新增「插件」分组（`renderPluginRow()`）：状态徽标（运行中 / 已停用 / 加载失败 / 未加载）、挂载地址、`上传更新`、`重新加载`、`停用/启用`；`openPluginUpload()` 提供顶部「＋ 上传插件」与行内「上传更新」两个入口。

**实测（2026-11-17，`PORT=8795`）**

```text
GET  /plugin/worker-a/health                          → 200 {"ok":true,"v":"2.6.9",...} 7ms
GET  /plugin/worker-a/__SERVICE_KEY__/v1/rankings?...  → 200 真实 10 条榜单
GET  /plugin/worker-a/__SERVICE_KEY__/poster?u=...     → 200 image/png 342KB 1.97s（首次）
                                                        200 342KB 1.3ms（二次，caches.default 命中）
POST /plugin/worker-a/__SERVICE_KEY__/play             → 200 {"ok":false,"kind":"empty","regs":6}（上游回空包，同裸跑）
POST /api/plugins/worker-a/enable {"enabled":false}    → 404 停用生效
POST /api/plugins/worker-a/enable {"enabled":true}     → 200 恢复
```

> `/play` 的 `empty` 与直接 `import` 裸跑结果完全一致，属插件自身取流链路（`hg multi_video_model` 上游回空包），非宿主问题。

### 7.8 红果加密播放（第 25 条）

**新增**

- `server/hongguo.mjs`：红果 CENC 解密全链路（`deriveKey` / `decryptMp4` / `ensurePlain` / `handleHongguoStream`），纯 JS（本机无 ffmpeg）。
- `plugins.call(id, subPath, init)`：宿主进程内直接调插件 handler，不经过 HTTP。

**改动**

- `server/api.mjs`：新增 `GET|HEAD /api/hg/stream` 与 `POST /api/hg/reset?vid=`；`buildPlay()` 改 async，新增 `data.local === true` 分支（指向本地流、`noDirect: true`、档位由 `resolveHongguoTier()` 补，`/api/play` 的 `tier` 参数会拼进本地流地址实现手动切档）。
- `server/hongguo.mjs`：新增 `resetHongguo(vid)`，清该集 `modelCache` 与该集所有 `<vid>-*.mp4` 明文缓存（手动重置降级）。
- `web/app.js` + `web/style.css`：清晰度角标可点击弹出菜单（自动 / 1080P / 720P / 540P / 480P / 360P / 重置降级）；切档重新取 `/api/play?...&tier=` 并重开播放，重置调 `POST /api/hg/reset`。
- `data/sources/hongguo.js` 升 1.1.0：`play()` 对纯数字分集 vid 回 `{ local: true, vid, url }`，删掉公开源 HEAD 探测（`probeTier` / `headOk` / `HI_TIERS` / `PROBE_TTL` 一并移除）。

**实测（2026-11-17，`PORT=8795`）**

```text
GET /api/play?source=hongguo&id=7706514645208534041
  → {"url":"http://127.0.0.1:8795/api/hg/stream?vid=7706514645208534041","quality":"1080p","noDirect":true,"degraded":false}
GET /api/hg/stream?vid=...&Range: bytes=0-1023   → 206 content-range: bytes 0-1023/21916043（0.8s，含下载+解密）
明文 head：ftyp:28 moov:152190 free:8 mdat:...，hvc1=true，senc/encv/sinf 全无
ep95 / ep96 首段同样 206
GET /api/play?...&tier=720p → quality:720p，url 带 &tier=720p；/api/hg/stream 206（12736848B）
POST /api/hg/reset?vid=...   → {"removed":2}（该集 1080p/720p 缓存同时删除）
```

> 默认 1080p（约 22MB/集），首次播放要下载+解密，之后命中临时目录缓存；想更快可改成 720p 起步（`orderedRows` 的默认 wanted）。


## 8. 易错点（回归必看）

1. **分片 / 预热不能因为 URL 带 `?` 就跳过**。短剧源分片普遍带签名 query，必须 `new URL(target).pathname` 后再测后缀。此前这个判断导致分片缓存恒 0 条、预热目标恒 0 个。
2. **上游会把 `.ts` 标成 `text/vnd.trolltech.linguist`**。Safari 因此拒绝 MSE，必须在响应头统一纠正为 `video/mp2t`。
3. **倍速文案统一 `String(rate) + "x"`**。`toFixed(2)` 会渲染出 `1.0x` / `2.0x`，与 `1.25x` 格式不一致。
4. **`openPlayer` 切集前必须 `hls.destroy()`**。否则旧实例继续拉流并占着 video 元素。
5. **端口被旧进程占用时 `node` 会静默失败**。用 `lsof -nP -iTCP:<port> -sTCP:LISTEN -t | xargs -r kill` 清掉再起。
6. **健康度冷却会把源锁死**。调试时 `rm -f data/health.json` 或 `POST /api/sources/:id/enable`。
7. **代理只对「该源允许」时生效**。排查「配了代理还连不上」先看 `/api/sources` 里 `proxyEnabled` 与 `proxy` 两个字段；`proxy` 为空串说明总开关关了或该源被单独关掉。
8. **走代理后不做 pinned lookup**。域名由代理侧解析（SOCKS5 等价 socks5h），因此内网地址防护只靠主机名字符串判断，不再校验解析结果。
9. **`vod_play_from` 绝不能整串当 `flag` 传**。它是 `$$$` 分隔的线路名列表，`play(flag, id)` 期望单条线路名；详情归一化必须拆 `routes[]`，`flag` 只取首条线路名。
10. **旧播放器异步回调会污染新播放器**。`openPlayer` 里的 HLS 回调和重试定时器都要用 `playerGen` 代次 + `isAlive()` 守卫，切集/换线路前先 `cleanupMedia()`。
11. **`/plugin/*` 必须先于 `serveStatic` 拦截**。顺序写反会被当静态文件 404，且不报任何错。
12. **`export default { fetch }` 的模块，`import mod from` 拿到的 `mod` 就是那个对象**。写 `mod.default.fetch` 会 `TypeError`，必须 `mod.fetch`。`plugins.mjs` 里用 `mod.default || mod` 兼容两种导出。
13. **插件路径是剥前缀后转发**。插件内部按 `/health`、`/<KEY>/v1/rankings` 判路由，宿主改动挂载路径时不能把 `/plugin/<id>` 带进去。
14. **CENC 的 counter block 是 `IV(8B) || BE64(块序号)`，块序号写最后 4 字节**。写成 `BE32(序号) || BE32(0)` 时第 0 块对、第 1 块起 keystream 全错，表现为「第 1 帧能解、后面花屏/解码失败」。`duanju-refs/Veyra/server/hongguo-decrypt.js` 的参考实现也犯了这个错（注释还写反了），不能照抄。校验方法：明文首样本的 VPS/SPS/PPS/SEI 应与 `hvcC` 里的参数集逐字节相同。

## 9. 用户提供的参考压缩包

原文件：

```text
/Users/poilly/Library/Mobile Documents/com~apple~CloudDocs/Downloads/短剧合集.zip
```

只读副本解到临时目录：

```text
/tmp/duanju-complete
```

包含：

- `聚合短剧正经通用版-v1.1.38-加密.js`
- `聚合短剧成人通用版-v1.1.38-加密.js`
- `Worker通用配置-v1.0.2-加密.js`
- `聚合短剧WorkerA-v2.6.9.js`
- `短剧图文教程-20261116.pdf`

前三份模块是 `REXENC` 密文，现有运行时也无法直接执行或解析，不能当作明文案源直接复制。`聚合短剧WorkerA-v2.6.9.js` 是明文，包含红果 PlayerSign、批量 model 中转、CENC/封面等大量可复用逻辑，后续移植红果时优先参考。

## 10. API 速查

```text
GET    /api/health
GET    /api/settings                返回 { settings: { playback, ui, network, proxy, sources } }
PATCH  /api/settings                部分更新，body 形如 {"ui":{"theme":"light"}}
POST   /api/settings                同上；body {"reset":true} 复位全部默认
GET    /api/cache                   返回 { cache: { image, segment }, queue }
POST   /api/cache                   body {"which":"image"|"segment"|"all"}
GET    /api/sources
POST   /api/sources                 body {"url":"https://..."} 从链接导入；或 {"code":"..."} 导入文件内容
POST   /api/sources/sync            立即从配置的源仓库同步并重扫，返回 { sync, sources }
DELETE /api/sources/:id             删除用户源
POST   /api/sources/:id/enable      启停源；启用时重置健康度
POST   /api/sources/:id/proxy       按源开关代理，body {"enabled":false} 表示该源直连
POST   /api/sources/:id/probe       探测 home
POST   /api/sources/:id/update      按该源绑定的 URL 拉取新版本，返回 { source, previous, updated }
GET    /api/home?tier=serious
GET    /api/home?tier=serious&source=xingya   单源，返回 class/filters/rankings
GET    /api/category?source=xifan&tid=...&page=1
GET    /api/category?source=xingya&tid=1&f_class2_ids=4   筛选走 f_<key>=<value>
GET    /api/category?source=qimao&tid=0&f_tag_id@0=1273&f_tag_id@1=...  同名 key 多维度用 @<slot>
GET    /api/search?source=qimao&wd=...&page=1
GET    /api/search?source=all&tier=serious&wd=...        聚合搜索，返回 { scope, wd, page, groups[], errors[] }
GET    /api/detail?source=huangguoai&id=huangguoai:12     返回含 routes[] 的全部线路
GET    /api/play?source=huangguoai&flag=线路名&id=huangguoai:12:1
GET    /api/stream?t=...&u=...
GET    /api/hg/stream?vid=<分集vid>&tier=<可选>   红果加密流：宿主解密后按 Range 回吐（GET/HEAD）
POST   /api/hg/reset?vid=<分集vid>                重置该集降级：清 worker 缓存 + 明文缓存
GET    /api/cover?t=...&u=...        封面代理，响应带 x-cache: HIT|MISS
GET    /api/plugins                  返回 { plugins: [{ id, enabled, loaded, error, key, updateUrl, mount }] }
POST   /api/plugins                  页面上传/覆盖插件，body {"id":"worker-a","code":"..."}
POST   /api/plugins/sync             立即从配置的插件仓库同步并重扫
POST   /api/plugins/:id/update       按该插件绑定的仓库地址拉取新版本并热替换
POST   /api/plugins/:id/enable       启停插件，body {"enabled":false}
POST   /api/plugins/:id/reload       重新读盘加载最新插件文件，不用重启进程
GET    /plugin/<id>/<path>           插件直通，<path> 原样交给插件
```

若设置了 `PRIVATE_ACCESS_CODE`，私密源请求必须带：

```text
x-access-code: 访问码
```

前端 `api()` 已自动注入该头，遇 401 会弹窗输码后重试一次；访问码可存 localStorage。

## 11. 下一步优先级

1. 前端人工走查：深浅主题三态、布局密度、底部四视图、设置页全部项回显、播放器全套交互；另外重点看本轮新增的线路 chips、聚合搜索分组、退避重试与换线路面板。
2. 找一条真实的双线路 CatPaw 源（`vod_play_from` 含 `$$$`）验证多线路端到端：详情 chips 切换、播放器自动换线路、`dh_routes` 记忆。
3. 处理 `8787` / `8788` / `8791` 残留进程，统一运行端口。
4. 联调 `PRIVATE_ACCESS_CODE` 真实场景（设置访问码后私密区行为）。
5. 移植红果官网 360P 通道；再参考明文 `WorkerA` 与 openhongguo 测试向量移植 App 全签名 1080P 通道。
6. 按「源在精不在多」重建源集合：内置源已全部归档，后续按需挑选少数高质量源重新导入（`data/sources/`），不要一次铺满。
7. 添加 Dockerfile 和 compose.yaml，并显式配置 `OUTBOUND_PROXY`（已无 curl 依赖）。
8. 编写 RexHub `/v1` 适配器，将 rankings/catalog/categories/search/series/episodes/stream 映射到 drama-hub。
9. GitHub 仓库 `poillysky/drama-aggregator` 尚未创建，当前内置源 `updateUrl` 会 404，只影响更新检查。
10. `server/kernel/cache.mjs` 已无调用方，确认无引用后可删除。
11. 插件侧待办：给 `plugins/*` 里的 `fetch` 接上项目代理（现在走 Node 直连，不吃 5.4.1 的代理设置）；前端设置页加插件列表与启停开关（后端 `/api/plugins` 已就绪，UI 未接）；WorkerA 的 `rb-relay` 因 origin 拼地址少 `/plugin/<id>` 前缀，在宿主下不可用。
12. WorkerA 的 `/<KEY>/cover`（野果/黄果加密封面）尚未实测，需要一张真实加密封面地址。

## 12. 验证原则

- 不使用模拟器截图、浏览器截图或自动化可视验证。
- 后端通过真实 API、播放地址、HTTP 状态、Content-Type、Range 和 m3u8 内容验证。
- 修改后简短汇报文件和结果，由老大进行最终界面与播放体验验证。
- GitHub 和必要下载优先走 `http://127.0.0.1:7897`，避免慢速直连。

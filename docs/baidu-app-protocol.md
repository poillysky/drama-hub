# 百度短剧（好看免费短剧 / com.baidu.hkvideo）接口接入复盘

日期：2026-11-17
落地源：`data/sources/baidu.js` v1.0.0（tier `serious`，noDirect `false`）

## 结果

百度短剧源已全链路打通：推荐位 / 四榜单 / 详情 / 全集播放直链。实测《岁月如金1983》（playlet_id `9070812852686768359`）：

- 详情 `getPlayletInfo` 报 70 集；`video/commonlist` 游标翻页拉全 70 集每集 vid。
- ep1 / ep70 均取得 1080p（蓝光）MP4 直链，经 drama-hub `/api/play` 与 `/api/stream` 代理返回 `206 Partial Content`、`Content-Type: video/mp4`。
- CDN（`vdN.bdstatic.com`）直链**无 Referer 依赖**，`Range` 请求直接 206。
- 搜索目前只能本地匹配（下沉说明见第六节）。

## 一、身份与站点

- 名称：好看免费短剧（HANDOFF 里另列的「好看」是**不同**站点，后续再做）。
- 厂商：百度；包名 `com.baidu.hkvideo`（v7.93.0.18 / versionCode 793001）。
- Application：`com.baidu.haokan.Application`（Titan 加固，常量与请求封装可读）。
- API host：`https://sv.baidu.com/haokan/`（`za/a.java` initApiHost），新接口 host：`https://sv.baidu.com/appui/`（initNewApiHost）。
- 播放/图片 CDN：`vdN.bdstatic.com` / `pic.rmb.bdstatic.com`。

## 二、反编译与请求要点

APK 从应用宝下载（`imtt.dd.qq.com`，须 Android UA + 代理）。JADX 全量反编译 `/tmp/bd_hk_src`。

**公共参数（query，每个请求必带）**：

```
log=vhk&cuid=0123456789abcdef0123456789abcdef&os=android&osbranch=a0
&ua=1080_2400_480&appv=7.93.0.18&version=793001&apiv=1&network=wifi
&oaid=&honor_oaid=&young_mode=0&score=0&network5g=0&cp_isbg=0
&is_playlet=1&from=1026138a
```

- UA：`okhttp/4.12.0`。业务参数放 **POST 表单**（x-www-form-urlencoded）；`cmd=` 风格接口走 GET，业务参数拼在 query。
- **关键坑：一定要用 POST 表单。** 早期把这些接口当 GET（或塞 `/haokan/api?cmd=`）全部回空壳/404；`qy.f.i()` 实际是 POST（`dz/m.java:40-45,113-119`、`dz/o.java:106-116`）。

## 三、接口清单

| 用途 | 方法 | 路径 | 参数 / 说明 |
|---|---|---|---|
| 推荐列表 | POST | `/haokan/ui-interact/playlet/pageList` | `pn,rn` → `data.my_collection.recommend_for_u.list`（固定推荐位，pn 翻页无效，仅首屏有效） |
| 四榜单 | POST | `/haokan/ui-interact/playlet/hotlist` | `pn,rn,tab_name,source=playlet`；tab_name=`hot/new/like/mustsee` → `data.list`（pn 翻页有效） |
| 详情 | POST | `/haokan/ui-video/getPlayletInfo` | `playlet_id` → `data.playlet_video_num`(总集数)/playlet_title/playlet_poster/is_free/playlet_tab_List(每10集区间) |
| **全集取流** | GET | `/appui/api?cmd=video/commonlist` | `id,vid,direction,type=playlet,from=episode_recommend,pn=1,rn=10,ctime=0` → `video/commonlist.data.results[].content` |
| 搜索（TALOS 卡） | POST | `/haokan/ui-interact/search/bigCard`（或 `ui-search/search/baidu_tab_card`，body `title`） | 需服务端命中 `isSupply=1` 的 TALOS 卡，命中率低 |

列表项字段：`playlet_id / title / poster / episodes_num / tags[] / hot_value / hot_value_num / is_end / description / scheme`。

## 四、全集取流（核心）

`GET https://sv.baidu.com/appui/api?cmd=video/commonlist&id=<playlet_id>&vid=<游标vid>&direction=0&type=playlet&from=episode_recommend&pn=1&rn=10&ctime=0&<公参>`

- `direction` 语义：`0`=往下翻（current 之后 10 集）；`1`=往上翻；`2`=邻近窗口（含当前集 ±3）；`3`=**仅当前集**。
- **拉全剧**：`vid` 传空串起步（`direction=0` 直接给第 1..11 集），再取每页最后一条 `content.vid` 当下一轮游标，循环到 `has_more=0`。
- **单集精确定位**：`vid=<目标集vid>&direction=3` 只回目标集；`direction=2` 兜底（含目标集）。
- `results[].content` 字段：`vid / title / video_src(540p) / clarityUrl[{key:1080p|540p,rank,title,url}] / duration / playcnt / cover_src / video_short_url`。
- 源内取值顺序：`clarityUrl` 里优先 `1080p`→`720p`→`540p`，再退 `video_src`。

## 五、CDN 可播性

`clarityUrl` 1080p 直链 `Range: bytes=0-1023` 实测：

```
HTTP/1.1 206 Partial Content
Content-Type: video/mp4
Content-Range: bytes 0-1023/28936962
Access-Control-Allow-Origin: *
```

无 Referer / Cookie 依赖，末集同 CDN 亦可播。

## 六、搜索现状（限制）

- 真搜索走大模型 TALOS 卡片（`search/bigCard`，body `query`；`baidu_tab_card` body `title`），服务端按 query 是否命中内容池返回 `isSupply=1` 的卡；实测多数 query 返回空 `data`（仅 `author_card` 有量，`playlet_card` 恒空）。
- 因此源内 `search()` 退化为：聚合四榜前 3 页 + 推荐位，做标题本地包含匹配。覆盖有限，但「逆袭」等高频题材词能命中若干条。后续若要真搜索，需进一步逆向 TALOS 卡请求签名/入参。

## 七、源结构（baidu.js）

- `home()`：`class=[recommend 推荐]`；`rankings=[rank:hot/new/like/mustsee]`；无 filters。
- `category(tid,page)`：`rank:*` → hotlist 翻页；其余 → pageList 推荐位（仅第 1 页有效）。
- `detail(id)`：`getPlayletInfo` 取总集数 → `video/commonlist` 空 vid 游标翻全每集 vid → 生成 `第N集$<playletId>:<vid>`。
- `play(flag,id)`：`id=<playletId>:<vid>`，`direction=3` 精确取该集直链，回退 `direction=2`、`0`。
- 缓存：`memo` TTL 10 分钟（推荐/榜单/详情/全集列表），`cache` 上限 128 条。

## 八、实测清单

- `/api/home?source=baidu` → class `[推荐]`、rankings 4 项。
- `/api/category?source=baidu&tid=rank:hot&page=1`、`rank:new&page=2` → 10 条、hasMore true。
- `/api/category?source=baidu&tid=recommend` → 3 条推荐。
- `/api/detail?...&id=9070812852686768359` → 70 集，每集 vid 齐全。
- `/api/play` ep1（vid `4771460933227454167`）/ ep70（vid `5650083737184971221`）→ 1080p 直链；`/api/stream` 206 + video/mp4。
- `/api/search?wd=逆袭` → 本地匹配命中若干。

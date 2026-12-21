/**
 * m3u8 广告分片过滤。
 *
 * 三层启发式，按可靠度依次执行：
 * 1. URL 特征中插段（adjump / advert / /ads/，任意位置）；
 * 2. 长正片段之间的超短插入段（纯时长型中插广告）；
 * 3. 片头无特征插入段（位置 + 短小，dytt 式采集站）；
 * 最后清掉首分片之前失去语义的 DISCONTINUITY。
 *
 * 全部判定都是保守的：宁可漏删广告，也不能误删正片。
 */

const AD_URL_PATTERN = /adjump|advert|\/ads?\//i;
const LEAD_AD_MAX_SECONDS = 90;
const LEAD_AD_MAX_SEGMENTS = 20;
const INTERSTITIAL_MAX_SECONDS = 30;
const INTERSTITIAL_NEIGHBOR_MIN_SECONDS = 120;

const isDisc = (line) => line.trim() === "#EXT-X-DISCONTINUITY";
const isSegment = (line) => {
  const text = line.trim();
  return text !== "" && !text.startsWith("#");
};
const isKeptMeta = (line) => {
  const text = line.trim();
  return text.startsWith("#EXT-X-KEY") || text.startsWith("#EXT-X-MAP");
};

/** 任意位置的 DISCONTINUITY 段，若段内全部分片 URL 都带广告特征，整段删除。 */
function stripMarkedAdGroups(content) {
  const lines = content.split("\n");
  const drop = new Array(lines.length).fill(false);
  let i = 0;
  while (i < lines.length) {
    if (!isDisc(lines[i])) {
      i += 1;
      continue;
    }
    let j = i + 1;
    let count = 0;
    let allAd = true;
    while (j < lines.length && !isDisc(lines[j])) {
      if (isSegment(lines[j])) {
        count += 1;
        if (!AD_URL_PATTERN.test(lines[j].trim())) allAd = false;
      }
      j += 1;
    }
    if (count > 0 && allAd) {
      drop[i] = true;
      for (let k = i + 1; k < j; k += 1) {
        if (!isKeptMeta(lines[k])) drop[k] = true;
      }
    }
    i = j;
  }
  if (!drop.some(Boolean)) return content;
  return lines.filter((_, index) => !drop[index]).join("\n");
}

function scanGroups(lines) {
  const discIdx = [];
  for (let i = 0; i < lines.length; i += 1) if (isDisc(lines[i])) discIdx.push(i);

  const groups = [];
  const bounds = [0, ...discIdx, lines.length];
  for (let k = 0; k < bounds.length - 1; k += 1) {
    const start = k === 0 ? 0 : bounds[k] + 1;
    const end = bounds[k + 1];
    let seconds = 0;
    let count = 0;
    for (let i = start; i < end; i += 1) {
      const match = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
      if (match) seconds += parseFloat(match[1]) || 0;
      else if (isSegment(lines[i])) count += 1;
    }
    groups.push({ start, end, discLine: k === 0 ? -1 : bounds[k], seconds, count });
  }
  return groups;
}

/** 两长夹一短：中间段 <= 30s 且前后都 >= 120s，判为插入广告。 */
function stripInterstitialAdGroups(content) {
  const lines = content.split("\n");
  const groups = scanGroups(lines);
  const drop = new Array(lines.length).fill(false);
  for (let k = 1; k < groups.length; k += 1) {
    const group = groups[k];
    const prev = groups[k - 1];
    const next = groups[k + 1];
    if (group.count === 0 || group.discLine < 0) continue;
    if (group.seconds <= 0 || group.seconds > INTERSTITIAL_MAX_SECONDS) continue;
    if (!prev || prev.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    if (!next || next.seconds < INTERSTITIAL_NEIGHBOR_MIN_SECONDS) continue;
    drop[group.discLine] = true;
    for (let i = group.start; i < group.end; i += 1) {
      if (!isKeptMeta(lines[i])) drop[i] = true;
    }
  }
  if (!drop.some(Boolean)) return content;
  return lines.filter((_, index) => !drop[index]).join("\n");
}

/**
 * 片头广告段。
 *
 * 关键反误杀：多分组封装（采集站按固定块切流、每个衔接都打 DISCONTINUITY）不是广告。
 * 首组片数与其余组中位数接近时直接放行 —— 任何启发式都无法区分这两种结构。
 */
function stripLeadAdGroup(content) {
  const lines = content.split("\n");
  const discIdx = [];
  for (let i = 0; i < lines.length; i += 1) if (isDisc(lines[i])) discIdx.push(i);

  if (discIdx.length >= 4) {
    const groupSize = (from, to) => {
      let seg = 0;
      for (let k = from; k < to; k += 1) if (isSegment(lines[k])) seg += 1;
      return seg;
    };
    const leadSize = groupSize(discIdx[0] + 1, discIdx[1]);
    const others = [];
    for (let g = 1; g < discIdx.length; g += 1) {
      others.push(groupSize(discIdx[g] + 1, g + 1 < discIdx.length ? discIdx[g + 1] : lines.length));
    }
    const sorted = [...others].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (Math.abs(leadSize - median) <= Math.max(3, median * 0.5)) return content;
  }

  const firstDisc = discIdx[0];
  if (firstDisc === undefined) return content;
  if (lines.slice(0, firstDisc).some(isSegment)) return content;

  const nextDisc = discIdx.slice(1).find((index) => index > firstDisc);
  if (nextDisc === undefined) return content;

  let seconds = 0;
  let count = 0;
  for (let i = firstDisc + 1; i < nextDisc; i += 1) {
    const match = lines[i].trim().match(/^#EXTINF:([\d.]+)/);
    if (match) seconds += parseFloat(match[1]) || 0;
    else if (isSegment(lines[i])) count += 1;
  }
  if (count === 0 || count > LEAD_AD_MAX_SEGMENTS) return content;
  if (seconds <= 0 || seconds > LEAD_AD_MAX_SECONDS) return content;

  const kept = lines.filter((line, index) => {
    if (index < firstDisc || index >= nextDisc) return true;
    return isKeptMeta(line);
  });
  const out = [];
  let seenSegment = false;
  for (const line of kept) {
    if (!seenSegment && isDisc(line)) continue;
    if (isSegment(line)) seenSegment = true;
    out.push(line);
  }
  return out.join("\n");
}

/** 首分片之前的 DISCONTINUITY 前面没有媒体内容，标记无语义。 */
function stripLeadingDisc(content) {
  const lines = content.split("\n");
  const firstSeg = lines.findIndex(isSegment);
  if (firstSeg <= 0) return content;
  const kept = lines.filter((line, index) => !(index < firstSeg && isDisc(line)));
  return kept.length === lines.length ? content : kept.join("\n");
}

export function stripAdGroups(content) {
  if (!content) return "";
  return stripLeadingDisc(stripLeadAdGroup(stripInterstitialAdGroups(stripMarkedAdGroups(content))));
}

/**
 * 从原始播放列表里按顺序挑出值得预热的分片地址。
 *
 * 只认行首裸 URI（EXT-X-KEY 的 URI="..." 不占额度）。
 * 短剧源分片普遍带签名 query，所以不能因为「有 ?」就跳过；
 * 先解析成绝对地址，再看 pathname 后缀，签名参数原样保留。
 */
export function collectSegmentTargets(text, baseUrl, count) {
  const targets = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let absolute;
    try {
      absolute = new URL(line, baseUrl);
    } catch {
      continue;
    }
    if (!/\.(ts|m4s|mp4|aac)$/i.test(absolute.pathname)) continue;
    targets.push(absolute.toString());
    if (targets.length >= count) break;
  }
  return targets;
}

export function isVodPlaylist(text) {
  return /#EXT-X-ENDLIST/.test(text) || /#EXT-X-PLAYLIST-TYPE:\s*VOD/i.test(text);
}

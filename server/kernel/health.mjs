import { readJson, writeJson } from "./store.mjs";

/**
 * 源健康度阶梯（照搬 jxtvbox 的策略，实测够稳）：
 *   连续失败 1 次 → 冷却 30 分钟
 *   连续失败 2 次 → 冷却 24 小时
 *   连续失败 ≥3 次 → 永久停用，等人为干预
 * 任何一次成功立即清零。
 */
export const HEALTH_LADDER_MS = [30 * 60 * 1000, 24 * 60 * 60 * 1000];

export class HealthBook {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.writeTimer = null;
  }

  async load() {
    const raw = await readJson(this.file, {});
    this.data = raw && typeof raw === "object" ? raw : {};
  }

  state(id) {
    const row = this.data[id];
    if (!row) return { state: "ok", failures: 0 };
    if (row.disabledForever) {
      return { state: "dead", failures: row.failures || 0, lastError: row.lastError || "" };
    }
    if (Number(row.until) > Date.now()) {
      return {
        state: "cooling",
        failures: row.failures || 0,
        until: row.until,
        lastError: row.lastError || "",
      };
    }
    return { state: "ok", failures: row.failures || 0 };
  }

  ok(id, latency) {
    const row = this.data[id];
    this.data[id] = {
      failures: 0,
      lastOk: Date.now(),
      latency: Number(latency) || 0,
      lastError: row && row.lastError ? row.lastError : "",
    };
    this.schedule();
  }

  fail(id, error) {
    const row = this.data[id] || { failures: 0 };
    const failures = (Number(row.failures) || 0) + 1;
    const step = HEALTH_LADDER_MS[Math.min(failures, HEALTH_LADDER_MS.length) - 1];
    this.data[id] = {
      failures,
      lastFail: Date.now(),
      lastError: String((error && error.message) || error || "").slice(0, 200),
      until: failures >= HEALTH_LADDER_MS.length + 1 ? 0 : Date.now() + (step || 0),
      disabledForever: failures >= HEALTH_LADDER_MS.length + 1,
    };
    this.schedule();
  }

  reset(id) {
    delete this.data[id];
    this.schedule();
  }

  // 写盘合并到 2 秒一次，避免每次请求都碰磁盘
  schedule() {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      writeJson(this.file, this.data).catch(() => {});
    }, 2000);
    this.writeTimer.unref?.();
  }
}

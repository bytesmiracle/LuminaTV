import os from 'node:os';

export interface CpuTicks {
  idle: number;
  total: number;
}

export interface SystemIdleSnapshot {
  /** 系统总体 CPU 使用率（0-100，整数） */
  cpuUsagePct: number;
  /** 系统内存使用率（0-100，整数） */
  memUsedPct: number;
  /** CPU 与内存均处于闲置状态，适合托盘后台温和预热 */
  cpuIdle: boolean;
  /** CPU 处于高负载状态，即使前台也应暂停后台预热让路 */
  cpuBusy: boolean;
  /** 是否已完成至少两次采样差值（首次调用尚未有历史基线时为 false） */
  sampled: boolean;
}

/** 托盘后台执行预热的 CPU 阈值（<=35% 视为闲置） */
export const TRAY_CPU_IDLE_MAX_PCT = 35;
/** 前台暂停预热的 CPU 阈值（>=65% 视为繁忙） */
export const FOREGROUND_CPU_BUSY_MIN_PCT = 65;
/** 内存超过 90% 时暂缓后台缓存预热 */
export const MEM_USED_MAX_PCT = 90;

export function aggregateCpuTicks(cpus: ReadonlyArray<{ times: { user: number; nice: number; sys: number; idle: number; irq: number } }>): CpuTicks {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

export function computeCpuUsagePct(prev: CpuTicks, curr: CpuTicks): number | null {
  const totalDelta = curr.total - prev.total;
  const idleDelta = curr.idle - prev.idle;
  if (!Number.isFinite(totalDelta) || totalDelta <= 0) return null;
  const busy = Math.max(0, totalDelta - Math.max(0, idleDelta));
  return Math.min(100, Math.max(0, Math.round((busy / totalDelta) * 100)));
}

export function evaluateSystemIdle(cpuUsagePct: number, memUsedPct: number, sampled: boolean): SystemIdleSnapshot {
  const safeCpu = Math.min(100, Math.max(0, Math.round(cpuUsagePct)));
  const safeMem = Math.min(100, Math.max(0, Math.round(memUsedPct)));
  return {
    cpuUsagePct: safeCpu,
    memUsedPct: safeMem,
    cpuIdle: safeCpu <= TRAY_CPU_IDLE_MAX_PCT && safeMem <= MEM_USED_MAX_PCT,
    cpuBusy: safeCpu >= FOREGROUND_CPU_BUSY_MIN_PCT || safeMem > MEM_USED_MAX_PCT,
    sampled,
  };
}

let lastTicks: CpuTicks | null = null;
let lastSampleAt = 0;
let cachedSnapshot: SystemIdleSnapshot | null = null;

/** 3 秒内复用同一份 CPU 采样结果，避免多标签/频繁轮询带来无谓开销 */
const SAMPLE_CACHE_MS = 3_000;

export function sampleSystemIdle(now = Date.now()): SystemIdleSnapshot {
  if (cachedSnapshot && now - lastSampleAt < SAMPLE_CACHE_MS) {
    return cachedSnapshot;
  }

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const memUsedPct = totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : 0;
  const curr = aggregateCpuTicks(os.cpus());

  if (!lastTicks) {
    lastTicks = curr;
    lastSampleAt = now;
    // 首次请求尚无时间窗差值：在内存充裕时先给温和放行信号，下一次（>=3s 后）即输出真实差值
    cachedSnapshot = evaluateSystemIdle(20, memUsedPct, false);
    return cachedSnapshot;
  }

  const pct = computeCpuUsagePct(lastTicks, curr);
  lastTicks = curr;
  lastSampleAt = now;
  const effectivePct = pct ?? (cachedSnapshot?.cpuUsagePct ?? 20);
  cachedSnapshot = evaluateSystemIdle(effectivePct, memUsedPct, pct !== null);
  return cachedSnapshot;
}

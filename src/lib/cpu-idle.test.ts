import { describe, expect, it } from 'vitest';
import {
  aggregateCpuTicks,
  computeCpuUsagePct,
  evaluateSystemIdle,
} from './cpu-idle';

describe('cpu-idle', () => {
  it('正确聚合多核 CPU ticks 并计算使用率百分比', () => {
    const prev = aggregateCpuTicks([
      { times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
      { times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } },
    ]);
    const curr = aggregateCpuTicks([
      { times: { user: 120, nice: 0, sys: 60, idle: 920, irq: 0 } },
      { times: { user: 120, nice: 0, sys: 60, idle: 920, irq: 0 } },
    ]);
    // 每核 delta: busy=30, idle=70, total=100 → 30%
    expect(computeCpuUsagePct(prev, curr)).toBe(30);
  });

  it('无增量或时钟倒退时返回 null 而非 NaN', () => {
    expect(computeCpuUsagePct({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull();
    expect(computeCpuUsagePct({ idle: 100, total: 300 }, { idle: 90, total: 250 })).toBeNull();
  });

  it('根据 CPU 与内存阈值正确区分闲置/中等/高负载', () => {
    expect(evaluateSystemIdle(18, 60, true)).toMatchObject({ cpuIdle: true, cpuBusy: false });
    expect(evaluateSystemIdle(50, 60, true)).toMatchObject({ cpuIdle: false, cpuBusy: false });
    expect(evaluateSystemIdle(78, 60, true)).toMatchObject({ cpuIdle: false, cpuBusy: true });
    // 内存超过 90% 时即使 CPU 低也应暂缓预热
    expect(evaluateSystemIdle(12, 94, true)).toMatchObject({ cpuIdle: false, cpuBusy: true });
  });
});

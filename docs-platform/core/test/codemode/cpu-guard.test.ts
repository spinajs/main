import { describe, expect, it } from 'vitest';

import { cpuClockGuard, hookCountGuard } from '../../src/codemode/cpu-guard.ts';

describe('cpuClockGuard', () => {
  it('interrupts once the CPU clock passes the budget and stays interrupted', () => {
    let now = 50;
    const guard = cpuClockGuard(() => now)(100);
    now = 150;
    expect(guard.shouldInterrupt()).toBe(false);
    now = 151;
    expect(guard.shouldInterrupt()).toBe(true);
    now = 0;
    expect(guard.shouldInterrupt()).toBe(true);
    expect(guard.exceeded).toBe(true);
  });
});

describe('hookCountGuard', () => {
  it('interrupts after callsPerCpuMs x cpuMs hook calls', () => {
    const guard = hookCountGuard(2)(3);
    const answers = Array.from({ length: 7 }, () => guard.shouldInterrupt());
    expect(answers).toEqual([false, false, false, false, false, false, true]);
    expect(guard.exceeded).toBe(true);
  });
});

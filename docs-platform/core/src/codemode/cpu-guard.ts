export interface CpuGuard {
  /** The engine's interrupt hook; true stops the running code. */
  shouldInterrupt(): boolean;
  readonly exceeded: boolean;
}

export type CpuGuardFactory = (cpuMs: number) => CpuGuard;

/** For hosts that can read the CPU time of the running thread, e.g. Node's threadCpuUsage(). */
export function cpuClockGuard(readCpuMs: () => number): CpuGuardFactory {
  return (cpuMs) => {
    const start = readCpuMs();
    let exceeded = false;
    return {
      shouldInterrupt() {
        exceeded ||= readCpuMs() - start > cpuMs;
        return exceeded;
      },
      get exceeded() {
        return exceeded;
      },
    };
  };
}

// Workers keep the clock still during CPU work, so there only the hook calls can be counted.
// The hook rate depends on the workload (Node 24: ~62 per ms in a plain loop, ~6 per ms
// inside a regular expression), so this is a rough budget, not a CPU measurement.
export function hookCountGuard(callsPerCpuMs: number): CpuGuardFactory {
  return (cpuMs) => {
    const maxCalls = cpuMs * callsPerCpuMs;
    let calls = 0;
    let exceeded = false;
    return {
      shouldInterrupt() {
        calls += 1;
        exceeded ||= calls > maxCalls;
        return exceeded;
      },
      get exceeded() {
        return exceeded;
      },
    };
  };
}

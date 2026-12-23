const replay = {
  replay: {
    maxChanges: 50_000,
    maxKeys: 5_000,
    maxDepth: 8,
    maxCalls: 10_000,
    timeoutMs: 15_000,
    concurrency: 2,
    clockSkewMs: 1_000,
    commitLagMs: 5_000,
  },
};

export default replay;

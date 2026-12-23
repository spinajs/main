// Config files concatenate arrays, so this provider is added to the ones the app configures.
const DEFAULT_FS_PROVIDER = "fs-log-default";

const log = {
  fs: {
    defaultProvider: DEFAULT_FS_PROVIDER,
    providers: [
      {
        name: DEFAULT_FS_PROVIDER,
        service: "fsNative",
        basePath: process.cwd(),
      },
    ],
  },
  logger: {
    exitOnUncaught: true,
    file: {
      fs: DEFAULT_FS_PROVIDER,
      compress: false,
      maxSize: 1048576,
      maxBufferSize: 100,
      maxQueueSize: 100000,
      flushInterval: 1000,
      archiveInterval: 60,
      archiveStrategy: "SizeLogArchiveStrategy",
      retentionStrategies: ["CountLogRetentionStrategy"],
      maxArchiveFiles: 5,
      maxAge: 604800,
    },
    perf: {
      enabled: true,
      thresholds: { "orm.query": 200, "http.request": 1000, default: 0 },
      overThresholdLevel: "warn",
      underThresholdLevel: "trace",
      logUnderThreshold: false,
      logCounters: false,
      sqlMaxLength: 2000,
    },
  },
};

export default log;

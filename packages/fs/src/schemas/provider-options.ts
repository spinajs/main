const nonEmpty = { type: 'string', minLength: 1 };

// fsService reads `provider` of every entry to order them, so an fsNative may name one too.
const provider = { ...nonEmpty, description: 'Name of the provider this one needs; fsService creates that one first' };

export const DEFAULT_CLEANUP_INTERVAL = 10 * 60 * 1000;

// No default for basePath: without one the provider is not sandboxed, and the directory it starts in is only known at run time.
export const FS_NATIVE_OPTIONS_SCHEMA = {
  type: 'object',
  properties: {
    provider,
    basePath: { ...nonEmpty, description: 'Root directory, absolute or relative to the working directory' },
  },
};

export const FS_READ_ONLY_OPTIONS_SCHEMA = {
  type: 'object',
  required: ['provider'],
  properties: { provider },
};

export const FS_TEMP_OPTIONS_SCHEMA = {
  type: 'object',
  required: ['provider'],
  properties: {
    provider,
    cleanup: { type: 'boolean', default: false },
    cleanupStrategy: { ...nonEmpty, default: 'MaxAgeTempCleanupStrategy', description: 'Class name of a registered TempCleanupStrategy' },
    // setInterval() runs every millisecond for a longer delay
    cleanupInterval: { type: 'integer', minimum: 1, maximum: 2 ** 31 - 1, default: DEFAULT_CLEANUP_INTERVAL, description: 'Milliseconds' },
    maxFileAge: { type: 'number', minimum: 0, default: 60 * 60, description: 'Seconds' },
    cleanupCronExpression: { ...nonEmpty, description: 'Schedule of CronTempCleanupStrategy, which requires it' },
  },
};

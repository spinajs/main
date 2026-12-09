// The string branch has parseDuration's grammar (durable/src/duration.ts) and comes first. Ajv coerces in place and anyOf
// stops at the first valid branch: a bare { type: 'string' } stored a number as a unit-less string, which parseDuration
// refuses. A number now fails the pattern and the integer branch coerces it back. Integer first would take null as 0.
// The integer branch also coerces a blank string to 0 (retention 0 purges everything), so allOf refuses one first; what
// that guard's `type` coerces, the anyOf coerces back.
const duration = {
  allOf: [
    { not: { type: 'string', pattern: '^\\s*$' } },
    { anyOf: [{ type: 'string', pattern: '^\\s*\\d+(\\.\\d+)?\\s*([mM][sS]|[sSmMhHdDwW])\\s*$' }, { type: 'integer', minimum: 0 }] },
  ],
};

export const SCHEDULER_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/scheduler.configuration.schema.json',
  $configurationModule: 'scheduler',
  description: 'Scheduler configuration validation',
  type: 'object',
  properties: {
    enabled: { type: 'boolean' },
    tick: { type: 'integer', minimum: 100 },
    leaseTtl: { type: 'integer', minimum: 3000 },
    shutdownGrace: { type: 'integer', minimum: 0 },
    progressFlush: { type: 'integer', minimum: 100 },
    runLogLimit: { type: 'integer', minimum: 0 },
    maxStepResultBytes: { type: 'integer', minimum: 0 },
    emitTimeout: duration,
    retention: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        schedule: { type: 'string' },
        runs: duration,
        logs: duration,
        errors: duration,
      },
    },
    events: { type: 'object', properties: { pollInterval: { type: 'integer', minimum: 100 } } },
    // read by @spinajs/scheduler-http; the `scheduler` module has this one schema
    http: {
      type: 'object',
      // a Node timer longer than 2^31-1 ms fires after 1 ms
      properties: { runWaitTimeout: { type: 'integer', minimum: 0, maximum: 2147483647 } },
    },
    cli: {
      type: 'object',
      properties: {
        http: {
          type: 'object',
          properties: {
            baseUrl: { type: 'string' },
            headers: { type: 'object', additionalProperties: { type: 'string' } },
          },
          required: ['baseUrl'],
        },
      },
    },
    tenancy: {
      type: 'object',
      properties: {
        reconcileInterval: { type: 'integer', minimum: 1000 },
        concurrency: { type: 'integer', minimum: 1 },
      },
    },
    schedules: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 128 },
          task: { type: 'string' },
          cron: { type: 'string' },
          every: duration,
          at: { type: 'string' },
          manual: { type: 'boolean' },
          timezone: { type: 'string' },
          jitter: duration,
          misfire: { type: 'string', pattern: '^(skip|run-once|catch-up\\(\\d+\\))$' },
          misfireThreshold: duration,
          overlap: { enum: ['skip', 'queue'] },
          runOn: { enum: ['leader', 'all'] },
          params: { type: 'object' },
          retry: {
            type: 'object',
            required: ['attempts'],
            properties: {
              attempts: { type: 'integer', minimum: 1 },
              backoff: { enum: ['fixed', 'exponential'] },
              delay: duration,
              maxDelay: duration,
            },
          },
          resumable: { type: 'boolean' },
          timeout: duration,
          pauseAfterFailures: { type: 'integer', minimum: 1 },
          enabled: { type: 'boolean' },
          tenancy: { enum: ['none', 'each'] },
        },
      },
    },
  },
};

export default SCHEDULER_CONFIGURATION_SCHEMA;

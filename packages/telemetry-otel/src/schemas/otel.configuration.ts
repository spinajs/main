// otel.metrics has its own schema, METRICS_CONFIGURATION_SCHEMA in perf-sink.ts.
export const OTEL_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/otel.configuration.schema.json',
  $configurationModule: 'otel',
  description: 'OtelTracing and LongSpanRegistry: span export over OTLP/HTTP (otel.*)',
  type: 'object',
  properties: {
    enabled: { type: 'boolean', default: false, description: 'Attach the OTLP span processor to the tracing hub of @spinajs/tracing' },
    // The OTLP exporters send every scheme but http: as HTTPS to the URL's host and port.
    endpoint: { type: 'string', pattern: '^https?://', description: 'Full OTLP/HTTP traces URL (http: or https:), path included; not set: the OTEL_EXPORTER_OTLP_* variables, then localhost' },
    longSpan: {
      type: 'object',
      default: {},
      properties: {
        maxAgeMs: { type: 'integer', minimum: 0, default: 30 * 60_000, description: 'A span open longer than this is force-closed as orphaned' },
        sweepIntervalMs: { type: 'integer', minimum: 1, default: 60_000, description: 'Milliseconds between two orphan sweeps' },
      },
    },
  },
};

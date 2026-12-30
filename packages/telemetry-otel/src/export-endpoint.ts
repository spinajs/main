/**
 * Where an OTLP exporter sends to, for log lines and their redaction only: without a `url` the exporter itself takes the
 * variables, in this order, and adds the path of the signal to the last two.
 */
export function exportEndpoint(configured: string | undefined, signal: 'TRACES' | 'METRICS'): string {
  return configured ?? (process.env[`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`] || process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318');
}

import { PERMISSION_PATTERN } from '@spinajs/authz';
import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

const name = { type: 'string', minLength: 1 };
const permission = { type: 'string', pattern: PERMISSION_PATTERN.source };
const policy = (value: string) => ({ ...name, default: value });
const permissions = { anyOf: [permission, { type: 'array', minItems: 1, items: permission }] };
const read = { ...permissions, default: 'telemetry:read' };
const flag = (value: boolean) => ({ type: 'boolean', default: value });
const count = (value: number) => ({ type: 'integer', minimum: 1, default: value });
const endpoint = { type: 'object', default: {}, properties: { enabled: flag(true) } };

export const TELEMETRY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/telemetry.configuration.schema.json',
  $configurationModule: 'telemetry',
  description: 'Telemetry configuration (telemetry.*)',
  type: 'object',
  properties: {
    auth: {
      type: 'object',
      default: {},
      properties: {
        token: { type: 'string', default: '', not: { pattern: '^[a-zA-Z0-9-]+://' }, description: 'Shared scrape token, read once at bootstrap: a change needs a restart. For several tokens list them in authz.http.services.' },
        skipInDevelopment: { ...flag(false), description: 'Skips the AccessPolicy slots, only while the loaded env names development and configuration.isProduction is not true.' },
        domain: { ...name, default: 'root' },
        policies: {
          type: 'object',
          default: {},
          properties: {
            metrics: policy('AccessPolicy'),
            stats: policy('AccessPolicy'),
            timeline: policy('AccessPolicy'),
            routes: policy('AccessPolicy'),
            perf: policy('AccessPolicy'),
            health: policy('PublicPolicy'),
            ready: policy('PublicPolicy'),
            probeDetail: { ...policy('AccessPolicy'), description: 'No route: who sees the process fields of /telemetry/health and data.error of /telemetry/ready.' },
          },
          additionalProperties: name,
        },
        permissions: {
          type: 'object',
          default: {},
          properties: { metrics: read, stats: read, timeline: read, routes: read, perf: read, probeDetail: read },
          additionalProperties: permissions,
        },
      },
    },
    collectDefaultMetrics: flag(true),
    http: { type: 'object', default: {}, properties: { enabled: flag(true) } },
    endpoints: {
      type: 'object',
      default: {},
      properties: { metrics: endpoint, stats: endpoint, timeline: endpoint, routes: endpoint, perf: endpoint, health: endpoint, ready: endpoint },
      additionalProperties: { type: 'object', properties: { enabled: { type: 'boolean' } } },
    },
    prefix: { type: 'string', pattern: '^[a-zA-Z_:][a-zA-Z0-9_:]*$', default: 'http' },
    buckets: { type: 'array', items: { type: 'number' }, default: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000] },
    apdexThresholdMs: { type: 'number', default: 25 },
    timeline: { type: 'object', default: {}, properties: { length: count(60), bucketMs: { type: 'number', default: 60_000 } } },
    routes: { type: 'object', default: {}, properties: { enabled: flag(true), maxEntries: count(500) } },
    perf: { type: 'object', default: {}, properties: { enabled: flag(true), maxNames: count(200) } },
    health: {
      type: 'object',
      default: {},
      properties: {
        timeoutMs: { type: 'number', default: 2000 },
        failOnDegraded: flag(false),
        version: { type: 'string', description: 'Reported by /telemetry/health to a caller that sees the probe detail; omitted when unset' },
      },
    },
  },
};

registerConfigurationSchemaAtImport(TELEMETRY_CONFIGURATION_SCHEMA);

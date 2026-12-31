import { registerConfigurationSchemaAtImport } from "@spinajs/configuration";

const LOKI_TARGET_OPTIONS = {
  host: { description: "Base URL of Loki; logs are pushed to `${host}/loki/api/v1/push`.", type: "string" },
  auth: {
    description: "Basic auth credentials. Not set: requests go without an Authorization header.",
    type: "object",
    properties: {
      username: { type: "string" },
      password: { type: "string", not: { pattern: "^[a-zA-Z0-9-]+://" } },
    },
  },
  labels: { description: "Stream labels added to every pushed stream, eg. `app`.", type: "object", additionalProperties: { type: "string" } },
  interval: { description: "Flush tick in milliseconds.", type: "integer", minimum: 1 },
  bufferSize: { description: "Entries buffered before a push.", type: "integer", minimum: 1 },
  maxBufferSize: { description: "Entries kept for retry; the oldest are dropped past it.", type: "integer", minimum: 1 },
  timeout: { description: "Per-request HTTP timeout in milliseconds; 0 waits without a limit.", type: "integer", minimum: 0 },
};

/**
 * Checks `GraphanaLogTarget` definitions in `logger.targets`, flat or nested under `options`. The defaults stay in the
 * target's constructor: a definition inside a wrapper target's options, or a target built in code, never passes this
 * schema.
 */
export const LOG_LOKI_CONFIGURATION_SCHEMA = {
  $id: "spinajs/log-source-graphana-loki.configuration.schema.json",
  $configurationModule: "logger",
  description: "GraphanaLogTarget options in logger.targets",
  type: "object",
  properties: {
    targets: {
      type: "array",
      items: {
        if: { type: "object", properties: { type: { const: "GraphanaLogTarget" } }, required: ["type"] },
        then: {
          type: "object",
          properties: {
            ...LOKI_TARGET_OPTIONS,
            options: { type: "object", properties: LOKI_TARGET_OPTIONS },
          },
        },
      },
    },
  },
};

registerConfigurationSchemaAtImport(LOG_LOKI_CONFIGURATION_SCHEMA);

import { registerConfigurationSchemaAtImport } from "@spinajs/configuration";

const OTLP_TARGET_OPTIONS = {
  endpoint: { description: "Base URL of the OTLP/HTTP receiver; logs are posted to `${endpoint}/v1/logs`.", type: "string" },
  headers: { description: "Extra HTTP headers sent with every export.", type: "object", additionalProperties: { type: "string" } },
  // No type for the values: with coerceTypes a string / number / boolean union would rewrite some of them.
  resource: { description: "Resource attributes of the emitting service, eg. `service.name`.", type: "object" },
  scopeName: { description: "Instrumentation scope name on every `scopeLogs[].scope`.", type: "string" },
  interval: { description: "Flush tick in milliseconds.", type: "integer", minimum: 1 },
  bufferSize: { description: "Records buffered before an export.", type: "integer", minimum: 1 },
  maxBufferSize: { description: "Records kept for retry; the oldest are dropped past it.", type: "integer", minimum: 1 },
  timeout: { description: "Per-request HTTP timeout in milliseconds; 0 waits without a limit.", type: "integer", minimum: 0 },
};

/**
 * Checks `OtlpLogTarget` definitions in `logger.targets`, flat or nested under `options`. The defaults stay in the
 * target's constructor: a definition inside a wrapper target's options, or a target built in code, never passes this
 * schema.
 */
export const LOG_OTLP_CONFIGURATION_SCHEMA = {
  $id: "spinajs/log-otlp.configuration.schema.json",
  $configurationModule: "logger",
  description: "OtlpLogTarget options in logger.targets",
  type: "object",
  properties: {
    targets: {
      type: "array",
      items: {
        if: { type: "object", properties: { type: { const: "OtlpLogTarget" } }, required: ["type"] },
        then: {
          type: "object",
          properties: {
            ...OTLP_TARGET_OPTIONS,
            options: { type: "object", properties: OTLP_TARGET_OPTIONS },
          },
        },
      },
    },
  },
};

registerConfigurationSchemaAtImport(LOG_OTLP_CONFIGURATION_SCHEMA);

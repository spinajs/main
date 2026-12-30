import { registerConfigurationSchemaAtImport } from "@spinajs/configuration";

const FILE_TARGET_OPTIONS = {
  path: {
    description:
      "Active log path, relative to the `fs` provider base path. Variables allowed.",
    type: "string",
  },
  archivePath: {
    description:
      "Archive directory, relative to the `archiveFs` provider base path. Variables allowed.",
    type: "string",
  },
  fs: {
    description:
      "Registered @spinajs/fs provider for the active log. Defaults to 'fs-log-default'.",
    type: "string",
  },
  archiveFs: {
    description:
      "Registered @spinajs/fs provider archives are moved to. Defaults to `fs`.",
    type: "string",
  },
  archiveStrategy: {
    description:
      "LogArchiveStrategy class name deciding WHEN to rotate. Default 'SizeLogArchiveStrategy'.",
    type: "string",
  },
  retentionStrategies: {
    description:
      "LogRetentionStrategy class names applied in order after rotation. Default ['CountLogRetentionStrategy'].",
    type: "array",
    items: {
      type: "string",
    },
  },
  maxSize: {
    description: "Max active log size in bytes before rotation.",
    type: "integer",
    minimum: 1,
  },
  compress: {
    description: "Zip the archived file when moved to the archive.",
    type: "boolean",
  },
  rotate: {
    description:
      "Cron expression for CronLogArchiveStrategy ( 6-field with seconds ).",
    type: "string",
  },
  maxBufferSize: {
    description: "Max buffered messages before a flush.",
    type: "integer",
    minimum: 1,
  },
  maxQueueSize: {
    description:
      "Hard cap on buffered messages; oldest are dropped past this so a down sink cannot OOM.",
    type: "integer",
    minimum: 1,
  },
  maxArchiveFiles: {
    description:
      "How many archives to keep ( CountLogRetentionStrategy ). Oldest are deleted.",
    type: "integer",
    minimum: 1,
  },
  maxAge: {
    description:
      "Max archive age in seconds ( AgeLogRetentionStrategy ).",
    type: "integer",
    minimum: 1,
  },
  archiveInterval: {
    description:
      "Interval in seconds SizeLogArchiveStrategy checks the active log size.",
    type: "integer",
    minimum: 1,
  },
  flushInterval: {
    description:
      "Periodic flush tick in milliseconds for a partially filled buffer.",
    type: "integer",
    minimum: 1,
  },
};

const CONFIGURATION_SCHEMA = {
  $id: "spinajs/log.configuration.schema.json",
  $configurationModule: "logger",
  description: "Logger configuration option validation",
  type: "object",
  properties: {
    targets: {
      description:
        "Log target, where log messages should be written to, and their options",
      type: "array",
      minItems: 1,
      uniqueItems: true,
      // Schema default only: config files concatenate arrays, so a shipped target would be added to the app's own.
      default: [{ name: "Console", type: "ConsoleTarget" }],
      items: {
        type: "object",
        properties: {
          layout: {
            type: "string",
          },
          name: {
            type: "string",
          },
          type: {
            type: "string",
          },
          enabled: {
            type: "boolean",
          },
          filters: {
            description:
              "Per-target filter pipeline, applied only when writing to THIS target ( after the logger-level filters ). Each item is { type, ...opts } where `type` is the DI name of a LogFilter. Any returning null drops the entry for this target only.",
            type: "array",
            items: {
              type: "object",
              properties: {
                type: {
                  description: "DI string name of the registered LogFilter.",
                  type: "string",
                },
              },
              required: ["type"],
            },
          },
          // Not `required: ["path"]`: every target type has `options`, and FileTarget checks its path itself, after merging
          // the `logger.file` defaults under it.
          options: {
            type: "object",
            properties: FILE_TARGET_OPTIONS,
          },
        },
        required: ["name", "type"],
      },
    },
    exitOnUncaught: {
      description:
        "After an uncaught exception or an unhandled rejection is logged at fatal, flush the targets ( at most 5 s ) and exit with 1. false keeps the process running with exit code 1, as before 4.0.",
      type: "boolean",
      default: true,
    },
    file: {
      description:
        "Default FileTarget options ( buffer / rotation / retention tunables ) merged UNDER every file target's own `options`.",
      type: "object",
      default: {},
      properties: {
        ...FILE_TARGET_OPTIONS,
        fs: { ...FILE_TARGET_OPTIONS.fs, default: "fs-log-default" },
        compress: { ...FILE_TARGET_OPTIONS.compress, default: false },
        maxSize: { ...FILE_TARGET_OPTIONS.maxSize, default: 1048576 },
        maxBufferSize: { ...FILE_TARGET_OPTIONS.maxBufferSize, default: 100 },
        maxQueueSize: { ...FILE_TARGET_OPTIONS.maxQueueSize, default: 100000 },
        flushInterval: { ...FILE_TARGET_OPTIONS.flushInterval, default: 1000 },
        archiveInterval: { ...FILE_TARGET_OPTIONS.archiveInterval, default: 60 },
        archiveStrategy: { ...FILE_TARGET_OPTIONS.archiveStrategy, default: "SizeLogArchiveStrategy" },
        retentionStrategies: { ...FILE_TARGET_OPTIONS.retentionStrategies, default: ["CountLogRetentionStrategy"] },
        maxArchiveFiles: { ...FILE_TARGET_OPTIONS.maxArchiveFiles, default: 5 },
        maxAge: { ...FILE_TARGET_OPTIONS.maxAge, default: 604800 },
      },
    },
    perf: {
      description: "Performance-instrumentation ( Perf facade ) options for the default LogMetricSink.",
      type: "object",
      default: {},
      properties: {
        enabled: { type: "boolean", default: true },
        thresholds: {
          description: "Per-metric-name slow threshold in ms. A name not present falls back to `default`; 0 means never slow.",
          type: "object",
          properties: {
            "orm.query": { type: "number", minimum: 0, default: 200 },
            "http.request": { type: "number", minimum: 0, default: 1000 },
            default: { type: "number", minimum: 0, default: 0 },
          },
          additionalProperties: { type: "number", minimum: 0 },
          default: {},
        },
        overThresholdLevel: { type: "string", enum: ["trace", "debug", "info", "warn", "error"], default: "warn" },
        underThresholdLevel: { type: "string", enum: ["trace", "debug", "info", "warn", "error"], default: "trace" },
        logUnderThreshold: {
          description: "Log spans under their threshold too: true for every metric, a list for the named metrics only.",
          oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }],
          default: false,
        },
        logCounters: { type: "boolean", default: false },
        sqlMaxLength: {
          description: "Max SQL characters rendered into a span's message.",
          type: "integer",
          minimum: 1,
          default: 2000,
        },
      },
    },
    filters: {
      description:
        "Composable per-logger filter pipeline. Each item is { type, ...opts } where `type` is the DI name of a LogFilter ( eg. LevelFilter, MatchFilter, RateLimitFilter, WhenRepeatedFilter ). Filters run in order in write(); any returning null drops the entry.",
      type: "array",
      default: [],
      items: {
        type: "object",
        properties: {
          type: {
            description: "DI string name of the registered LogFilter.",
            type: "string",
          },
        },
        required: ["type"],
      },
    },
    rules: {
      description: "Log rules, what log should be write where",
      type: "array",
      minItems: 1,
      uniqueItems: true,
      default: [{ name: "*", level: "trace", target: "Console" }],
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
          },
          level: {
            type: "string",
            enum: [
              "trace",
              "debug",
              "warn",
              "info",
              "error",
              "fatal",
              "security",
              "success",
            ],
          },
          maxLevel: {
            description:
              "Optional INCLUSIVE upper bound of the level window this rule routes. With `level` as the lower bound, only entries in [level, maxLevel] are routed. Defaults to the highest level ( security ).",
            type: "string",
            enum: [
              "trace",
              "debug",
              "warn",
              "info",
              "error",
              "fatal",
              "security",
              "success",
            ],
          },
          target: {
            $nameIn: "targets",
            oneOf: [
              {
                type: "string",
              },
              {
                type: "array",
                items: {
                  type: "string",
                },
              },
            ],
          },
          final: {
            description:
              "Stop evaluating further rules for a logger once this matching rule is applied ( NLog-style ). Earlier matched rules and this one still apply.",
            type: "boolean",
          },
        },
        required: ["name", "level", "target"],
      },
    },
  },
};

registerConfigurationSchemaAtImport(CONFIGURATION_SCHEMA);

export default CONFIGURATION_SCHEMA;

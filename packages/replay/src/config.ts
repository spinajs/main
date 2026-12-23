import { Configuration, registerConfigurationSchema, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { Bootstrapper, DI, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import type { Recording } from './contracts.js';
import type { ReplayWindow } from './history.js';

/** The hard ceiling of `maxChanges`, for the configuration and a caller's `ReplayRunOptions.maxChanges` alike. */
export const REPLAY_MAX_CHANGES_LIMIT = 500_000;

// A span in milliseconds: past it Node's timer fires after 1 ms (AbortSignal.timeout throws past 2^32 - 1), and a
// window this wide stays far inside the instants a Date holds.
const MAX_MS = 2_147_483_647;

export const REPLAY_DEFAULTS = { maxChanges: 50_000, maxKeys: 5_000, maxDepth: 8, maxCalls: 10_000, timeoutMs: 15_000, concurrency: 2, clockSkewMs: 1_000, commitLagMs: 5_000 } as const;

/**
 * The limits of one domain: `maxChanges` and `maxKeys` bound its history reads, `maxDepth` and `maxCalls` its
 * evaluator, `timeoutMs` its wall clock, `concurrency` its replays at once in a process, `clockSkewMs` and
 * `commitLagMs` its ambiguity window.
 */
export type ReplayLimits = { -readonly [K in keyof typeof REPLAY_DEFAULTS]: number };

interface IntegerSchema {
  readonly type: 'integer';
  readonly minimum: number;
  readonly maximum: number;
  readonly default?: number;
}

// Every key has a ceiling: the schema's integer type passes Infinity, which ReplayHistory refuses at the first replay.
const integer = (minimum: number, maximum: number, defaultValue?: number): IntegerSchema => ({ type: 'integer', minimum, maximum, ...(defaultValue === undefined ? {} : { default: defaultValue }) });

function limitSchemas(defaults?: ReplayLimits): Record<keyof ReplayLimits, IntegerSchema> {
  const safe = Number.MAX_SAFE_INTEGER;
  return {
    maxChanges: integer(1, REPLAY_MAX_CHANGES_LIMIT, defaults?.maxChanges),
    maxKeys: integer(1, safe, defaults?.maxKeys),
    maxDepth: integer(1, safe, defaults?.maxDepth),
    maxCalls: integer(1, safe, defaults?.maxCalls),
    timeoutMs: integer(1, MAX_MS, defaults?.timeoutMs),
    concurrency: integer(1, safe, defaults?.concurrency),
    // At least 1: the configuration coerces null and false to 0, and 0 would claim perfect clocks or instant commits.
    clockSkewMs: integer(1, MAX_MS, defaults?.clockSkewMs),
    commitLagMs: integer(1, MAX_MS, defaults?.commitLagMs),
  };
}

// propertyNames, not additionalProperties: false: the configuration's removeAdditional would drop a misspelt key silently.
const closed = (properties: Record<string, unknown>, extra: readonly string[] = []): Record<string, unknown> => ({ type: 'object', propertyNames: { enum: [...Object.keys(properties), ...extra] }, properties });

export const REPLAY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/replay.configuration.schema.json',
  $configurationModule: 'replay',
  description: 'Replay limits (replay.*), overridden per domain (replay.domains.<domain>.*)',
  // No defaults under domains: there they would hide replay.*. A tree built by hand may still tag the section with __file__.
  ...closed({ ...limitSchemas(REPLAY_DEFAULTS), domains: { type: 'object', propertyNames: { pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' }, additionalProperties: closed(limitSchemas()) } }, ['__file__']),
};

// At import as well: a CLI process resolves its Configuration before it imports a command that loads this package.
registerConfigurationSchemaAtImport(REPLAY_CONFIGURATION_SCHEMA);

@Injectable(Bootstrapper)
export class ReplayConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(REPLAY_CONFIGURATION_SCHEMA);
  }
}

const layered = (root: ReplayLimits, own: Partial<ReplayLimits> = {}): ReplayLimits => ({
  maxChanges: own.maxChanges ?? root.maxChanges,
  maxKeys: own.maxKeys ?? root.maxKeys,
  maxDepth: own.maxDepth ?? root.maxDepth,
  maxCalls: own.maxCalls ?? root.maxCalls,
  timeoutMs: own.timeoutMs ?? root.timeoutMs,
  concurrency: own.concurrency ?? root.concurrency,
  clockSkewMs: own.clockSkewMs ?? root.clockSkewMs,
  commitLagMs: own.commitLagMs ?? root.commitLagMs,
});

/**
 * `replay.domains.<domain>.*` over `replay.*`, which the schema defaults; `REPLAY_DEFAULTS` without a Configuration.
 *
 * @throws InvalidConfiguration when the schema refused the `replay` section
 */
export function replayLimits(domain?: string, container: IContainer = DI.RootContainer): ReplayLimits {
  const configuration = container.get(Configuration);
  if (!configuration) return { ...REPLAY_DEFAULTS };
  const root = layered(configuration.get<ReplayLimits>('replay'));
  return domain === undefined ? root : layered(root, configuration.get<Partial<ReplayLimits> | undefined>(['replay', 'domains', domain]));
}

/** The computation read its state up to `durationMs` before T, and commit lag hides only changes before T. */
export function replayWindow(recording: Pick<Recording, 'durationMs'>, limits: Pick<ReplayLimits, 'clockSkewMs' | 'commitLagMs'>): ReplayWindow {
  const duration = Number.isFinite(recording.durationMs) && recording.durationMs > 0 ? recording.durationMs : 0;
  return { beforeMs: duration + limits.clockSkewMs + limits.commitLagMs, afterMs: limits.clockSkewMs };
}

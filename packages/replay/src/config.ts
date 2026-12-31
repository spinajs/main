import { Configuration, registerConfigurationSchemaAtImport } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import type { Recording } from './contracts.js';
import type { ReplayWindow } from './history.js';

/** The hard ceiling of `maxChanges`, for the configuration and a caller's `ReplayRunOptions.maxChanges` alike. */
export const REPLAY_MAX_CHANGES_LIMIT = 500_000;

/**
 * The limits of one domain: `maxChanges` and `maxKeys` bound its history reads, `maxDepth` and `maxCalls` its
 * evaluator, `timeoutMs` its wall clock, `concurrency` its replays at once in a process, `clockSkewMs` and
 * `commitLagMs` its ambiguity window.
 */
export interface ReplayLimits {
  maxChanges: number;
  maxKeys: number;
  maxDepth: number;
  maxCalls: number;
  timeoutMs: number;
  concurrency: number;
  clockSkewMs: number;
  commitLagMs: number;
}

// The compiler reads the schema from the source, so its numbers are written out: it follows neither
// Number.MAX_SAFE_INTEGER nor a call. Every key has a maximum, because the integer type passes Infinity.
const COUNT = { type: 'integer', minimum: 1, maximum: 9_007_199_254_740_991 };
const CHANGES = { type: 'integer', minimum: 1, maximum: 500_000 };
// Milliseconds: past this maximum Node's timer fires after 1 ms. At least 1: the configuration coerces null and false
// to 0, and 0 would claim perfect clocks or instant commits.
const SPAN = { type: 'integer', minimum: 1, maximum: 2_147_483_647 };
const KEYS = ['maxChanges', 'maxKeys', 'maxDepth', 'maxCalls', 'timeoutMs', 'concurrency', 'clockSkewMs', 'commitLagMs'];

export const REPLAY_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/replay.configuration.schema.json',
  $configurationModule: 'replay',
  description: 'Replay limits (replay.*), overridden per domain (replay.domains.<domain>.*)',
  type: 'object',
  // propertyNames, not additionalProperties: false: the configuration's removeAdditional would drop a misspelt key silently.
  propertyNames: { enum: [...KEYS, 'domains'] },
  properties: {
    maxChanges: { ...CHANGES, default: 50_000 },
    maxKeys: { ...COUNT, default: 5_000 },
    maxDepth: { ...COUNT, default: 8 },
    maxCalls: { ...COUNT, default: 10_000 },
    timeoutMs: { ...SPAN, default: 15_000 },
    concurrency: { ...COUNT, default: 2 },
    clockSkewMs: { ...SPAN, default: 1_000 },
    commitLagMs: { ...SPAN, default: 5_000 },
    domains: {
      type: 'object',
      propertyNames: { pattern: '^[A-Za-z][A-Za-z0-9_-]{0,63}$' },
      additionalProperties: {
        type: 'object',
        propertyNames: { enum: KEYS },
        // No defaults here: they would hide replay.*.
        properties: { maxChanges: CHANGES, maxKeys: COUNT, maxDepth: COUNT, maxCalls: COUNT, timeoutMs: SPAN, concurrency: COUNT, clockSkewMs: SPAN, commitLagMs: SPAN },
      },
    },
  },
};

// At import as well: a CLI process resolves its Configuration before it imports a command that loads this package.
registerConfigurationSchemaAtImport(REPLAY_CONFIGURATION_SCHEMA);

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
 * `replay.domains.<domain>.*` over `replay.*`, which the schema defaults.
 *
 * @throws InvalidOperation while the container has no Configuration
 * @throws InvalidConfiguration when the schema refused the `replay` section
 */
export function replayLimits(domain?: string, container: IContainer = DI.RootContainer): ReplayLimits {
  const configuration = container.get(Configuration);
  if (!configuration) throw new InvalidOperation('replay: the limits are read from the configuration, which is not resolved');
  const root = layered(configuration.get<ReplayLimits>('replay'));
  return domain === undefined ? root : layered(root, configuration.get<Partial<ReplayLimits> | undefined>(['replay', 'domains', domain]));
}

/** The computation read its state up to `durationMs` before T, and commit lag hides only changes before T. */
export function replayWindow(recording: Pick<Recording, 'durationMs'>, limits: Pick<ReplayLimits, 'clockSkewMs' | 'commitLagMs'>): ReplayWindow {
  const duration = Number.isFinite(recording.durationMs) && recording.durationMs > 0 ? recording.durationMs : 0;
  return { beforeMs: duration + limits.clockSkewMs + limits.commitLagMs, afterMs: limits.clockSkewMs };
}

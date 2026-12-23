import { cfg as configured } from '@spinajs/configuration';

import './schema.js';
import type { AuditSealSection } from './schema.js';

export interface SealKey {
  readonly id: string;
  readonly secret: string;
}

/** Per table, the seq up to which its seals may be keyless: one for every connection, or one per connection name. */
export type KeylessUpTo = ReadonlyMap<string, number | ReadonlyMap<string, number>>;

export interface SealConfig {
  readonly settleMs: number;
  readonly batchSize: number;
  readonly maxSeals: number;
  /** The first signs, every one verifies. */
  readonly keys: readonly SealKey[];
  readonly keylessUpTo: KeylessUpTo;
}

/** The seq up to which the seals of `table` on `connection` may be keyless; undefined when the configuration names none. */
export function keylessUpToFor(cfg: SealConfig, connection: string, table: string): number | undefined {
  const entry = cfg.keylessUpTo.get(table);
  return typeof entry === 'number' ? entry : entry?.get(connection);
}

export function sealConfig(): SealConfig {
  const cfg = configured<AuditSealSection>('audit.seal');
  const keylessUpTo = Object.entries(cfg.keylessUpTo).map(([table, seq]): [string, number | Map<string, number>] => [table, typeof seq === 'number' ? seq : new Map(Object.entries(seq))]);
  return { settleMs: cfg.settleSeconds * 1000, batchSize: cfg.batchSize, maxSeals: cfg.maxSeals, keys: cfg.keys, keylessUpTo: new Map(keylessUpTo) };
}

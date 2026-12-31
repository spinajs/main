import { Configuration } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';

import shipped from './config/audit.js';

/** `audit.trails.<name>` as the schema accepts it. */
export interface TrailSection {
  readonly store?: string;
  readonly table?: string;
  readonly connection?: string;
  readonly onFailure?: 'continue' | 'reject';
  readonly retry?: { readonly attempts?: number; readonly delay?: number | string };
  readonly integrity?: 'none' | 'sealed';
  readonly omit?: readonly string[];
  readonly mask?: readonly string[];
  readonly hash?: readonly string[];
  readonly retentionDays?: number;
  readonly sink?: string;
  readonly reader?: string;
  readonly archiveConnection?: string;
}

/** The keys of `audit.*` this package owns, with the schema defaults filled in. */
export interface AuditSection {
  readonly trails: Readonly<Record<string, TrailSection>>;
  readonly confirmTimeoutMs: number;
  readonly hashKey: { readonly secret: string | null };
  readonly deferred: { readonly flushMs: number; readonly maxBatch: number; readonly maxBuffered: number; readonly timeoutMs: number; readonly blockCeilingMs?: number };
}

/** `audit.*` of the Configuration nearest to `container` in its lineage; in a lineage without one, the shipped defaults. */
export const auditSection = (container: IContainer): AuditSection => container.get(Configuration)?.get<AuditSection>(['audit']) ?? shipped.audit;

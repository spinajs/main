import { DecisionLogReader } from '@spinajs/authz';
import type { DecisionLogSummary, DecisionRecord } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceOptions, EvidenceSection, EvidenceWindow } from '../bundle.js';
import { FIRST, readFailed } from './trails.js';

export type DeniedRecord = Pick<DecisionRecord, 'id' | 'at' | 'domain' | 'principal' | 'permission' | 'resource' | 'policyHash'> & Partial<Pick<DecisionRecord, 'actor' | 'reason' | 'traceId' | 'tenant'>>;

export interface DenialsData {
  readonly summary: DecisionLogSummary;
  /** The first denied decisions of the window, by id (so by time), without their facts and captured inputs. */
  readonly first: readonly DeniedRecord[];
}

const denied = (r: DecisionRecord): DeniedRecord => ({
  id: r.id,
  at: r.at,
  domain: r.domain,
  principal: r.principal,
  ...(r.actor === undefined ? {} : { actor: r.actor }),
  permission: r.permission,
  resource: r.resource,
  ...(r.reason === undefined ? {} : { reason: r.reason }),
  ...(r.traceId === undefined ? {} : { traceId: r.traceId }),
  ...(r.tenant === undefined ? {} : { tenant: r.tenant }),
  policyHash: r.policyHash,
});

/** What was refused: the decision log's summary of the window and its first denied records. */
@Injectable(EvidenceSource)
export class DenialsSource extends EvidenceSource {
  public readonly id = 'denials';
  public readonly missing = 'no DecisionLogReader is registered (import @spinajs/authz-orm/audit with a database decision log)';

  public async collect(_manifest: unknown, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection<DenialsData> | undefined> {
    if (!DI.RootContainer.hasRegistered(DecisionLogReader)) return undefined;
    const reader = DI.resolve(DecisionLogReader);
    const scope = options.scope === 'all' ? { allScopes: true as const } : {};
    try {
      const summary = await reader.summary({ from: window.from, to: window.to, ...scope });
      const first = await reader.list({ from: window.from, to: window.to, allowed: false, limit: FIRST, ...scope });
      return { id: this.id, title: 'What was refused', data: { summary, first: first.map(denied) }, sources: ['decision-log'] };
    } catch (e) {
      return readFailed(this.id, options)(e);
    }
  }
}

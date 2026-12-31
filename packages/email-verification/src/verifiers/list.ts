import { Autoinject, Injectable } from '@spinajs/di';

import { DomainVerifier, UNKNOWN } from '../contracts.js';
import type { DomainVerdict } from '../contracts.js';
import { DomainLists } from '../lists.js';

@Injectable(DomainVerifier)
export class ListVerifier extends DomainVerifier {
  public readonly name = 'list';
  public readonly cacheable = false;

  @Autoinject(DomainLists)
  protected Lists: DomainLists;

  public async verify(domain: string): Promise<DomainVerdict> {
    const allowedBy = this.Lists.match('allow', domain);
    if (allowedBy !== undefined) return { result: 'allow', source: `list:${allowedBy}` };
    const blockedBy = this.Lists.match('block', domain);
    if (blockedBy !== undefined) return { result: 'refuse', reason: 'listed', source: `list:${blockedBy}` };
    return UNKNOWN;
  }

  public ttlFor(): number {
    return 0;
  }
}

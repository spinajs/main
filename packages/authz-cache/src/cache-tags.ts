import { AuthzCacheTags, AuthzDomains, DefaultAuthzDomains } from '@spinajs/authz';
import { DI, Injectable, Singleton } from '@spinajs/di';

import { MessageBusChangeBus } from './bus.js';
import { authzDecisionTag } from './tags.js';

/**
 * The tags of a cached value that rests on decisions of a domain: each decision tag under the domain, each of its
 * ancestors and `*`. A change of any of them reaches the domain, and MessageBusChangeBus sends a change's decision tags under
 * its own domain only.
 */
@Singleton()
@Injectable(AuthzCacheTags)
export class MessageBusCacheTags extends AuthzCacheTags {
  public render(domain: string, tags: readonly string[]): readonly string[] | undefined {
    if (!this.carried(domain)) return undefined;
    const domains: (string | undefined)[] = [...this.lineage(domain), undefined];
    return [...new Set(domains.flatMap((d) => tags.map((tag) => authzDecisionTag(d, tag))))];
  }

  /** The domains whose changes reach `domain`, root first. */
  protected lineage(domain: string): readonly string[] {
    return DI.resolve(AuthzDomains).lineage(domain);
  }

  /**
   * Only MessageBusChangeBus sends decision tags to the cache stores, and a domain's admin publishes on the bus its service
   * booted with: every domain whose changes reach `domain` must have booted with one.
   */
  protected carried(domain: string): boolean {
    const domains: unknown = DI.get(AuthzDomains);
    if (!(domains instanceof DefaultAuthzDomains)) return false;
    return this.lineage(domain).every((name) => domains.resolved(name) !== undefined && domains.bus(name) instanceof MessageBusChangeBus);
  }
}

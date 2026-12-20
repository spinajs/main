import { AuditNotSupported, audit, hasHashSecret, trailConfig, trailNames } from '@spinajs/audit';
import type { StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';

import { SubjectExportContributor } from '../export.js';
import { failed } from './recorder.js';

const OTHER = 'other';
const PAGE = 1000;

/** Whether a principal key on an event (`actor`, `onBehalfOf`) is the data subject's own. */
export abstract class SubjectPrincipalMatcher {
  public abstract isSubject(principal: string, dataSubject: string): boolean;
}

/** Recognises nobody: until the app registers its own matcher, every party of an exported event is 'other'. */
@Injectable(SubjectPrincipalMatcher)
export class NoSubjectPrincipalMatcher extends SubjectPrincipalMatcher {
  public isSubject(): boolean {
    return false;
  }
}

/** A stored event without `origin`; `actor` and `onBehalfOf` are 'other' unless they are the person's own principal. */
export type ExportedAuditEvent = Omit<StoredAuditEvent, 'origin'>;

export interface AuditExport {
  /** The events about the person, by trail, oldest first. */
  readonly trails: Readonly<Record<string, readonly ExportedAuditEvent[]>>;
  /** Trails that cannot be read by data subject. */
  readonly unavailable: readonly { readonly trail: string; readonly reason: string }[];
}

/**
 * The `audit` part of an export: the events about the person on every trail but `privacy.audit.keep`, read in the
 * async context of the export, so inside a tenant only that tenant's events.
 */
@Injectable(SubjectExportContributor)
export class AuditExportContributor extends SubjectExportContributor {
  public readonly name = 'audit';

  @Config('privacy.audit.keep', { defaultValue: [] })
  protected keep: readonly string[];

  @Autoinject(SubjectPrincipalMatcher)
  protected matcher: SubjectPrincipalMatcher;

  public async contribute(dataSubject: string): Promise<AuditExport> {
    const trails = new Map<string, readonly ExportedAuditEvent[]>();
    const unavailable: { trail: string; reason: string }[] = [];
    for (const name of trailNames().filter((n) => !this.keep.includes(n))) {
      let events: StoredAuditEvent[];
      try {
        const reason = this.unreadable(trailConfig(name));
        if (reason !== undefined) {
          unavailable.push({ trail: name, reason });
          continue;
        }
        events = await this.read(name, dataSubject);
      } catch (err) {
        if (!(err instanceof AuditNotSupported)) throw failed(name, 'cannot be read', err);
        unavailable.push({ trail: name, reason: err.message });
        continue;
      }
      trails.set(name, events.map((e) => this.exported(e, dataSubject)));
    }
    return { trails: Object.fromEntries(trails), unavailable };
  }

  /** Why the trail's configuration keeps it from being read by data subject, or undefined when it can be. */
  protected unreadable(trail: TrailConfig): string | undefined {
    if (trail.mask.includes('dataSubject') || trail.omit.includes('dataSubject')) return `audit: trail ${JSON.stringify(trail.name)} masks or omits dataSubject`;
    if (trail.hash.includes('dataSubject') && !hasHashSecret()) return `audit: trail ${JSON.stringify(trail.name)} hashes dataSubject without audit.hashKey.secret`;
    return undefined;
  }

  /** Every page of every connection the trail's reader walks, merged. */
  protected async read(trail: string, dataSubject: string): Promise<StoredAuditEvent[]> {
    const events: StoredAuditEvent[] = [];
    for await (const page of audit().trail(trail).aboutEach(dataSubject, { limit: PAGE })) events.push(...page.events);
    return events.sort((a, b) => a.at.getTime() - b.at.getTime() || a.seq - b.seq);
  }

  protected exported(event: StoredAuditEvent, dataSubject: string): ExportedAuditEvent {
    const { origin: _origin, actor, onBehalfOf, ...rest } = event;
    const party = (principal: string): string => (this.matcher.isSubject(principal, dataSubject) ? principal : OTHER);
    return { ...rest, actor: party(actor), ...(onBehalfOf === undefined ? {} : { onBehalfOf: party(onBehalfOf) }) };
  }
}

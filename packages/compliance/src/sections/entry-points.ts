import { Injectable } from '@spinajs/di';
import type { AuthzSection, Manifest, PolicyRef, SourceRef } from '@spinajs/manifest';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceSection } from '../bundle.js';

type EntryKind = AuthzSection['entryPoints'][number]['kind'];

export interface EntryPointRow {
  readonly kind: EntryKind;
  readonly id: string;
  /** OR between groups, AND inside, as the manifest records it. */
  readonly access: readonly (readonly PolicyRef[])[];
  /** Some group requires nothing (`Public`, `AllowAnonymous`), or the entry point declares no access at all. */
  readonly public: boolean;
  /** A caller without a principal reaches the handler (`public`) or an access policy that lets it in (`allowAnonymous`). */
  readonly anonymous: boolean;
  readonly system?: string;
  readonly source: SourceRef;
}

const OPEN = new Set(['Public', 'AllowAnonymous']);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// Groups are ORed: one group that requires nothing opens the entry point.
const open = (groups: readonly (readonly PolicyRef[])[]): boolean => groups.length === 0 || groups.some((g) => g.every((r) => OPEN.has(r.type)));
const letsAnonymousIn = (r: PolicyRef): boolean => (r.options ?? []).some((o) => isRecord(o) && o.allowAnonymous === true);

export function entryPointRows(section: AuthzSection): EntryPointRow[] {
  return section.entryPoints
    .map((e): EntryPointRow => {
      const isPublic = open(e.access);
      return { kind: e.kind, id: e.id, access: e.access, public: isPublic, anonymous: isPublic || e.access.some((g) => g.some(letsAnonymousIn)), ...(e.system === undefined ? {} : { system: e.system }), source: e.source };
    })
    .sort((a, b) => (a.kind === b.kind ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.kind < b.kind ? -1 : 1));
}

/** Every route, socket command and event, queue handler, schedule and CLI command, with the access it requires. */
@Injectable(EvidenceSource)
export class EntryPointsSource extends EvidenceSource {
  public readonly id = 'entry-points';
  public readonly missing = 'the manifest has no authz section: no package declares a resource, permission or entry point';

  public collect(manifest: Manifest): Promise<EvidenceSection<readonly EntryPointRow[]> | undefined> {
    if (manifest.authz === undefined) return Promise.resolve(undefined);
    return Promise.resolve({ id: this.id, title: 'Entry points and their access', data: entryPointRows(manifest.authz), sources: ['manifest'] });
  }
}

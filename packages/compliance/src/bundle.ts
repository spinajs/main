import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { compareStrings } from '@spinajs/util';
import type { Manifest } from '@spinajs/manifest';

export interface EvidenceWindow {
  readonly from: Date;
  readonly to: Date;
}

/**
 * `all` (default): every tenant's records, read with `allScopes`, which `@spinajs/tenancy-orm` refuses inside a tenant
 * scope; `current`: the records of the scope the call runs in.
 */
export interface EvidenceOptions {
  readonly scope: 'all' | 'current';
}

export type EvidenceOrigin = 'manifest' | 'decision-log' | 'audit-log';

export interface EvidenceSection<T = unknown> {
  readonly id: string;
  readonly title: string;
  readonly data: T;
  readonly sources: readonly EvidenceOrigin[];
}

export interface EvidenceBundle {
  readonly window: EvidenceWindow;
  readonly generatedAt: string;
  readonly manifestHash: string;
  readonly policyHash?: string;
  readonly sections: readonly EvidenceSection[];
  /** One line per section a source left out, saying why. */
  readonly notes: readonly string[];
}

/**
 * One section of the evidence bundle. Register an implementation with `@Injectable(EvidenceSource)`; `collectEvidence`
 * asks every registered source. `collect` returns `undefined` when its input is absent, and the bundle then carries
 * `missing` as a note instead of the section.
 */
export abstract class EvidenceSource {
  public abstract readonly id: string;
  /** Why the section can be absent, written as the bundle's note. */
  public readonly missing?: string;
  public abstract collect(manifest: Manifest, window: EvidenceWindow, options: EvidenceOptions): Promise<EvidenceSection | undefined>;
}

/** Every registered `EvidenceSource`, sorted by id; `generatedAt` is the time of the call. A source that throws fails the bundle. */
export async function collectEvidence(manifest: Manifest, window: EvidenceWindow, options: Partial<EvidenceOptions> = {}): Promise<EvidenceBundle> {
  if (Number.isNaN(window.from.getTime()) || Number.isNaN(window.to.getTime())) throw new InvalidArgument('the evidence window needs valid from and to dates');
  if (window.from > window.to) throw new InvalidArgument(`the evidence window starts (${window.from.toISOString()}) after it ends (${window.to.toISOString()})`);
  const generatedAt = new Date().toISOString();
  const sources = [...DI.resolve(Array.ofType(EvidenceSource))].sort((a, b) => compareStrings(a.id, b.id));
  const sections: EvidenceSection[] = [];
  const notes: string[] = [];
  const resolved: EvidenceOptions = { scope: options.scope ?? 'all' };
  for (const source of sources) {
    const section = await source.collect(manifest, window, resolved);
    if (section === undefined) notes.push(`${source.id}: ${source.missing ?? 'no input for this section'}`);
    else sections.push(section);
  }
  const policyHash = manifest.authz?.policyHash;
  return { window, generatedAt, manifestHash: manifest.hash, ...(policyHash === undefined ? {} : { policyHash }), sections, notes };
}

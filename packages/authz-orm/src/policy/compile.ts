import type { CompiledPolicy, IRFragment, IRFragmentSource, MergeConflict, PolicyService } from '@spinajs/authz-ir';
import { DI } from '@spinajs/di';

import { domainConfig } from '../host.js';
import { ormToIR } from '../ir.js';

/**
 * The policy IR of `domain`: its models, the `@AccessResource` relations, the fragment of every registered
 * `IRFragmentSource`, its `authz.combine` and its `authz.principals.companions`. The single producer of policy hashes.
 */
export async function compileDomainPolicy(domain: string, service: PolicyService, options: { stored?: 'include' | 'opaque' } = {}): Promise<CompiledPolicy> {
  // Lazy: an app that never compiles its policy does not load the IR package.
  const { compilePolicy, stableStringify } = await import('@spinajs/authz-ir');
  const sources = await registeredSources();
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  // Registration order differs between the CLI's model discovery and the app; a conflict must resolve the same way in
  // both, also between two fragments of one model name.
  const extra = [...ormToIR(), ...sources.map((s) => s.fragment())].sort((a: IRFragment, b: IRFragment) => order(a.model, b.model) || order(stableStringify(a), stableStringify(b)));
  const config = domainConfig(domain);
  return compilePolicy(service, { combine: config.combine, extra, stored: options.stored ?? 'opaque', principal: { companions: config.principals.companions } });
}

/**
 * The conflicts at a relation a registered `IRFragmentSource` declares. Such a relation states what a resource
 * adapter's refs are (the fs scope chain): defined otherwise, the IR no longer walks what the engine walks, so a
 * proof of `authz:verify` over it would not hold at runtime.
 */
export async function sourceConflicts(conflicts: readonly MergeConflict[]): Promise<MergeConflict[]> {
  const declared = new Set(
    (await registeredSources()).flatMap((s) => Object.entries(s.fragment().types ?? {}).flatMap(([type, def]) => Object.keys(def.relations).map((r) => `types.${type}.relations.${r}`))),
  );
  return conflicts.filter((c) => declared.has(c.path));
}

async function registeredSources(): Promise<IRFragmentSource[]> {
  const { IRFragmentSource } = await import('@spinajs/authz-ir');
  return DI.resolve(Array.ofType(IRFragmentSource)).filter((s) => s instanceof IRFragmentSource);
}

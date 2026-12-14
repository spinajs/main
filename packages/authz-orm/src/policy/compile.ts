import type { CompiledPolicy, IRFragment, PolicyService } from '@spinajs/authz-ir';
import { DI } from '@spinajs/di';

import { domainConfig } from '../host.js';
import { ormToIR } from '../ir.js';

/**
 * The policy IR of `domain`: its models, the `@AccessResource` relations, the fragment of every registered
 * `IRFragmentSource`, its `authz.combine` and its `authz.principals.companions`. The single producer of policy hashes.
 */
export async function compileDomainPolicy(domain: string, service: PolicyService, options: { stored?: 'include' | 'opaque' } = {}): Promise<CompiledPolicy> {
  // Lazy: an app that never compiles its policy does not load the IR package.
  const { IRFragmentSource, compilePolicy, stableStringify } = await import('@spinajs/authz-ir');
  const sources = DI.resolve(Array.ofType(IRFragmentSource)).filter((s) => s instanceof IRFragmentSource);
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  // Registration order differs between the CLI's model discovery and the app; a conflict must resolve the same way in
  // both, also between two fragments of one model name.
  const extra = [...ormToIR(), ...sources.map((s) => s.fragment())].sort((a: IRFragment, b: IRFragment) => order(a.model, b.model) || order(stableStringify(a), stableStringify(b)));
  const config = domainConfig(domain);
  return compilePolicy(service, { combine: config.combine, extra, stored: options.stored ?? 'opaque', principal: { companions: config.principals.companions } });
}

import type { CompiledPolicy, IRFragment, PolicyService } from '@spinajs/authz-ir';
import { DI } from '@spinajs/di';

import { domainConfig } from '../host.js';
import { ormToIR } from '../ir.js';

/**
 * The policy IR of `domain`: its models, the `@AccessResource` relations, the fragment of every registered
 * `IRFragmentSource` and its `authz.combine`. The single producer of policy hashes.
 */
export async function compileDomainPolicy(domain: string, service: PolicyService, options: { stored?: 'include' | 'opaque' } = {}): Promise<CompiledPolicy> {
  // Lazy: an app that never compiles its policy does not load the IR package.
  const { IRFragmentSource, compilePolicy } = await import('@spinajs/authz-ir');
  const sources = DI.resolve(Array.ofType(IRFragmentSource)).filter((s) => s instanceof IRFragmentSource);
  const byModel = (a: IRFragment, b: IRFragment): number => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0);
  // Registration order differs between the CLI's model discovery and the app; a conflict must resolve the same way in both.
  const extra = [...ormToIR(), ...sources.map((s) => s.fragment())].sort(byModel);
  return compilePolicy(service, { combine: domainConfig(domain).combine, extra, stored: options.stored ?? 'opaque' });
}

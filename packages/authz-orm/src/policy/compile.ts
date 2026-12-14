import type { CompiledPolicy, PolicyService } from '@spinajs/authz-ir';

import { domainConfig } from '../host.js';
import { ormToIR } from '../ir.js';

/** The policy IR of `domain`: its models, the `@AccessResource` relations, its `authz.combine` and its `authz.principals.companions`. The single producer of policy hashes. */
export async function compileDomainPolicy(domain: string, service: PolicyService, options: { stored?: 'include' | 'opaque' } = {}): Promise<CompiledPolicy> {
  // Lazy: an app that never compiles its policy does not load the IR package.
  const { compilePolicy } = await import('@spinajs/authz-ir');
  // Registration order differs between the CLI's model discovery and the app; a conflict must resolve the same way in both.
  const extra = ormToIR().sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
  const config = domainConfig(domain);
  return compilePolicy(service, { combine: config.combine, extra, stored: options.stored ?? 'opaque', principal: { companions: config.principals.companions } });
}

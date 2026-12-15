import { AuthzAdminFailure } from '@spinajs/authz';
import type { AuthzCommand, AuthzService, Principal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';

import { tenancyAuthzContainer } from './host.js';

/** `authz.admin.maxBatch` of the domain AuthzAdmin runs in; 100 is AuthzAdmin's own default. */
export async function maxBatch(): Promise<number> {
  const configuration = await (await tenancyAuthzContainer()).resolve<Configuration>(Configuration);
  const value = configuration.get<unknown>(['authz', 'admin', 'maxBatch']);
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 100;
}

/** Runs `commands` in batches of `maxBatch()`; the first refused command throws, the batches before it stay done. */
export async function executeAll(authz: AuthzService, actor: Principal, commands: readonly AuthzCommand[], reason: string): Promise<void> {
  const size = await maxBatch();
  for (let at = 0; at < commands.length; at += size) {
    for (const r of await authz.admin().execute(actor, commands.slice(at, at + size), { reason })) {
      if (!r.ok) throw new AuthzAdminFailure(r.error.code, r.error.message, r.error.field);
    }
  }
}

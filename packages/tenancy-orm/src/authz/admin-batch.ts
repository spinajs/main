import type { AuthzCommand, AuthzService, Principal } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { chunk } from '@spinajs/util';

import { tenancyAuthzContainer } from './host.js';

/** `authz.admin.maxBatch` of the domain AuthzAdmin runs in. */
export async function maxBatch(): Promise<number> {
  const configuration = await (await tenancyAuthzContainer()).resolve<Configuration>(Configuration);
  return configuration.get<number>(['authz', 'admin', 'maxBatch']);
}

/** Runs `commands` in batches of `maxBatch()`; the first refused command throws, the batches before it stay done. */
export async function executeAll(authz: AuthzService, actor: Principal, commands: readonly AuthzCommand[], reason: string): Promise<void> {
  const size = await maxBatch();
  for (const batch of chunk(commands, size)) {
    await authz.admin().executeOrThrow(actor, batch, { reason });
  }
}

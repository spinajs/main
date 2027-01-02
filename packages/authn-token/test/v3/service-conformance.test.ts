import 'mocha';
import { randomUUID } from 'node:crypto';
import { FakeIdentityStore, runTokenServiceConformance } from '@spinajs/authn-testing';
import { AuthnAudit } from '@spinajs/authn/audit';

import '../../src/generator.js';
import { NoTokenProfilesPolicy } from '../../src/service/index.js';
import type { TokenCacheConfig } from '../../src/service/index.js';
import { connection, insertUserRow, useTokenApp } from './app.js';
import { tokenServiceOver } from './services.js';

for (const [label, cache] of [
  ['validation cache on', { ttlSeconds: 10, maxEntries: 10_000 }],
  ['validation cache off', { ttlSeconds: 0, maxEntries: 10_000 }],
] as const satisfies readonly (readonly [string, TokenCacheConfig])[]) {
  describe(`DbTokenService conformance, ${label}`, function () {
    this.timeout(60000);

    useTokenApp({ authn: { token: { cache } } });

    runTokenServiceConformance(
      `token service conformance (sqlite, ${label})`,
      async () => {
        await connection().del().from('rbac_access_tokens').where(true);
        const identities = new FakeIdentityStore();
        const service = await tokenServiceOver({ identities, profiles: new NoTokenProfilesPolicy(), auditor: AuthnAudit.over([]) });
        return {
          service,
          owners: {
            make: async () => {
              const owner = identities.add({ login: randomUUID() });
              await insertUserRow(owner.id);
              return owner;
            },
          },
        };
      },
      { timeoutMs: 30000 },
    );
  });
}

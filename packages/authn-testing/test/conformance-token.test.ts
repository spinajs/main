import 'mocha';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AuthnContext, TokenService } from '@spinajs/authn/contracts';
import { runTokenServiceConformance } from '../src/conformance/index.js';
import { MemoryTokenService } from '../src/fakes/index.js';
import { runSuite } from './reference/conformance-support.js';

const subject = (service: TokenService) => async () => ({ service, owners: { make: async () => ({ type: 'user', id: randomUUID() }) } });

class AlwaysTouches extends MemoryTokenService {
  async touch(id: string, ctx: AuthnContext): Promise<boolean> {
    return super.touch(id, ctx, 0);
  }
}

class RevokesAnyId extends MemoryTokenService {
  async revokeById(id: string, ctx: AuthnContext): Promise<boolean> {
    return (await super.revokeById(id, ctx)) || true;
  }
}

class AcceptsAnyTenant extends MemoryTokenService {
  async revokeTenant(): Promise<number> {
    return 0;
  }
}

class CountsOnly extends MemoryTokenService {
  async deleteExpired(): Promise<number> {
    return 2;
  }
}

describe('token service conformance wrapper', () => {
  runTokenServiceConformance('MemoryTokenService conformance', async () => subject(new MemoryTokenService())());

  for (const [title, Broken] of [
    ['touch stamps', AlwaysTouches],
    ['revokeById ends', RevokesAnyId],
    ['revokeTenant refuses', AcceptsAnyTenant],
    ['deleteExpired deletes', CountsOnly],
  ] as const) {
    it(`${Broken.name} fails the case "${title} ..." and no other`, async () => {
      const results = await runSuite((bdd) => runTokenServiceConformance('broken', async () => subject(new Broken())(), { bdd }));
      assert.deepStrictEqual(results.filter((r) => r.status !== 'passed').map((r) => r.title.startsWith(title)), [true]);
    });
  }
});

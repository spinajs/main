import 'mocha';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FakeClock, generateKeyPair } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { KIT_AUDIENCE, keysParts, privateJwkOf } from './harness.js';

interface ProbeResult {
  readonly unsupported?: string;
  readonly packages: string[];
  readonly jws: string;
  readonly challenge: string;
}

/** Out of process and on the built package: this process has loaded the ORM already. */
function probe(...args: string[]): ProbeResult {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./support/signer-graph/probe.mjs', import.meta.url)), ...args], { encoding: 'utf8', timeout: 50_000 });
  assert.strictEqual(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const result = JSON.parse(run.stdout) as ProbeResult;
  assert.strictEqual(result.unsupported, undefined);
  return result;
}

describe('@spinajs/authn-keys/signer', function () {
  afterEach(disposeTestApps);

  this.timeout(60_000);

  for (const alg of ['EdDSA', 'ES256'] as const) {
    it(`signs an ${alg} assertion keys-jws accepts and a login challenge, without loading the ORM or the configuration`, async () => {
      const clock = new FakeClock();
      const { registry, strategies } = await keysParts({}, 'memory');
      const owner = { type: 'service', id: 'worker-1' } as const;
      const pair = generateKeyPair(alg);
      const registered = await registry.register({ owner, actor: { type: 'user', id: 'admin' }, jwk: pair.publicJwk }, clock.ctx());
      assert.ok(registered.ok);

      const jwk = JSON.stringify(privateJwkOf(pair, registered.key.kid));
      const login = await registry.challenge({ purpose: 'login', kid: registered.key.kid }, clock.ctx());
      assert.ok(login.ok);
      const { packages, jws, challenge } = probe(jwk, owner.id, KIT_AUDIENCE, String(Math.floor(clock.now().getTime() / 1000)), alg, login.challenge.nonce);

      assert.ok(packages.includes('@spinajs/authn'), 'the probe sees what the entry imports');
      assert.deepStrictEqual(
        packages.filter((p) => ['@spinajs/orm', '@spinajs/configuration'].includes(p)),
        [],
      );
      assert.deepStrictEqual(await strategies[0].verify({ kind: 'jws-assertion', jws }, clock.ctx({ purpose: 'request' })), { ok: true, identity: owner, method: 'jws' });
      assert.deepStrictEqual(await strategies[2].verify({ kind: 'key-challenge', keyId: registered.key.kid, challengeId: login.challenge.id, signature: challenge }, clock.ctx()), { ok: true, identity: owner, method: 'key-challenge' });
    });
  }
});

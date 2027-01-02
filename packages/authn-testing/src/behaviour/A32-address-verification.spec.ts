import type { ConfigOverrides } from '../harness/config.js';
import { ALICE, BOB, auth, expectFailure, expectSuccess, pw, seedUser } from './steps.js';
import { defineCase, defineRule } from './types.js';
import type { AuthnRule } from './types.js';

const REQUIRE_VERIFIED: ConfigOverrides = { authn: { login: { requireVerifiedAddress: true } } };

export const A32: AuthnRule = defineRule('A32', 'a login can require a verified address', [
  defineCase({
    name: 'A32 requireVerifiedAddress refuses a login only while the store reports the address unverified',
    facet: 'A32/core',
    needs: ['service', 'seed'],
    config: REQUIRE_VERIFIED,
    async run(h, k) {
      const a = await seedUser(h, ALICE, { addressVerified: false });
      await seedUser(h, BOB);
      expectFailure(await auth(h, k, pw(ALICE.login, ALICE.password)), 'unverified_address');
      expectSuccess(await auth(h, k, pw(BOB.login, BOB.password)), 'an address the store does not track is not refused');
      await h.seed.setStatus(a, { addressVerified: true });
      expectSuccess(await auth(h, k, pw(ALICE.login, ALICE.password)));
    },
  }),
  defineCase({
    name: 'A32 requireVerifiedAddress never tells a wrong password that the address is unverified',
    facet: 'A32/core',
    needs: ['service', 'seed'],
    config: REQUIRE_VERIFIED,
    async run(h, k) {
      await seedUser(h, ALICE, { addressVerified: false });
      expectFailure(await auth(h, k, pw(ALICE.login, 'Wrong-Pass-9876')), 'invalid_credentials');
    },
  }),
  defineCase({
    name: 'A32 without requireVerifiedAddress an unverified address logs in',
    facet: 'A32/core',
    needs: ['service', 'seed'],
    async run(h, k) {
      await seedUser(h, ALICE, { addressVerified: false });
      expectSuccess(await auth(h, k, pw(ALICE.login, ALICE.password)));
    },
  }),
]);

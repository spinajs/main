import 'mocha';
import { expect } from 'chai';
import { generateKeyPairSync } from 'node:crypto';
import type { JsonWebKey, KeyObject } from 'node:crypto';

import { IssuerKeys, usableJwk } from '../../src/support/issuer-keys.js';
import type { IssuerJwk, IssuerKeysOptions } from '../../src/support/issuer-keys.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const T0 = 1_800_000_000_000;

const jwk = (key: KeyObject, over: Record<string, unknown> = {}): JsonWebKey => ({ ...key.export({ format: 'jwk' }), ...over });
const ed = generateKeyPairSync('ed25519');
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });

const failure = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => new Error('nothing was thrown'),
    (err: Error) => err,
  );

/** Chooses by `kid`, with the error code of `createLocalJWKSet`. */
const byKid = ({ keys }: { keys: IssuerJwk[] }) => (header: { kid?: string }): Promise<IssuerJwk> => {
  const found = keys.find(({ kid }) => kid === header.kid);
  return found ? Promise.resolve(found) : Promise.reject(Object.assign(new Error('no key fits'), { code: 'ERR_JWKS_NO_MATCHING_KEY' }));
};

/** An issuer that publishes `kids`, or is down. */
class Issuer {
  public loads = 0;
  public down = false;
  public body: unknown;

  constructor(...kids: string[]) {
    this.publish(...kids);
  }

  public publish(...kids: string[]): void {
    this.body = { keys: kids.map((kid) => jwk(ed.publicKey, { kid })) };
  }

  public keys(over: Partial<IssuerKeysOptions<IssuerJwk>> = {}): IssuerKeys<IssuerJwk> {
    return new IssuerKeys({
      load: async () => {
        this.loads++;
        if (this.down) throw new Error('the issuer is down');
        return this.body;
      },
      select: byKid,
      maxAgeMs: HOUR,
      staleForMs: 0,
      ...over,
    });
  }
}

const asked = (kid: string) => ({ alg: 'EdDSA', kid });

describe('IssuerKeys', () => {
  it('loads the set once for callers that arrive together, and again once it is maxAgeMs old', async () => {
    const issuer = new Issuer('a', 'b');
    const keys = issuer.keys();

    const found = await Promise.all([keys.key(asked('a'), T0), keys.key(asked('b'), T0)]);
    await keys.key(asked('a'), T0 + HOUR - 1);

    expect(found.map(({ kid }) => kid)).to.deep.eq(['a', 'b']);
    expect(issuer.loads).to.eq(1);
    await keys.key(asked('a'), T0 + HOUR);
    expect(issuer.loads).to.eq(2);
  });

  it('an unknown kid loads the set again at most once a minute, and then finds a rotated key', async () => {
    const issuer = new Issuer('a');
    const keys = issuer.keys();
    await keys.key(asked('a'), T0);
    issuer.publish('a', 'rotated');

    expect(await failure(keys.key(asked('rotated'), T0 + MINUTE - 1))).to.have.property('code', 'ERR_JWKS_NO_MATCHING_KEY');
    expect(issuer.loads, 'within a minute of the first load').to.eq(1);

    expect(await keys.key(asked('rotated'), T0 + MINUTE)).to.have.property('kid', 'rotated');
    expect(issuer.loads).to.eq(2);
    await failure(keys.key(asked('other'), T0 + 2 * MINUTE - 1));
    expect(issuer.loads).to.eq(2);
  });

  it('another error of the selection loads nothing', async () => {
    const issuer = new Issuer('a');
    const several = Object.assign(new Error('several keys fit'), { code: 'ERR_JWKS_MULTIPLE_MATCHING_KEYS' });
    const keys = issuer.keys({ select: () => () => Promise.reject(several) });

    expect(await failure(keys.key(asked('a'), T0))).to.eq(several);
    expect(await failure(keys.key(asked('a'), T0 + MINUTE))).to.eq(several);
    expect(issuer.loads).to.eq(1);
  });

  it('a first load that fails is told once, and not tried again within a minute', async () => {
    const told: unknown[] = [];
    const issuer = new Issuer('a');
    issuer.down = true;
    const keys = issuer.keys({ onFailure: (err) => told.push(err) });

    const errors = await Promise.all([failure(keys.key(asked('a'), T0)), failure(keys.key(asked('a'), T0))]);
    issuer.down = false;
    const early = await failure(keys.key(asked('a'), T0 + MINUTE - 1));

    expect(errors.map(({ message }) => message)).to.deep.eq(['the issuer is down', 'the issuer is down']);
    expect(early.message).to.contain('less than a minute ago');
    expect(told).to.have.length(1);
    expect(issuer.loads).to.eq(1);
    expect(await keys.key(asked('a'), T0 + MINUTE)).to.have.property('kid', 'a');
  });

  it('keeps the last good set for staleForMs past its age while the issuer is down', async () => {
    const issuer = new Issuer('a');
    const keys = issuer.keys({ staleForMs: 4 * HOUR });
    await keys.key(asked('a'), T0);
    issuer.down = true;

    expect(await keys.key(asked('a'), T0 + 5 * HOUR - 1)).to.have.property('kid', 'a');
    expect((await failure(keys.key(asked('a'), T0 + 5 * HOUR))).message).to.contain('too old');
    expect(issuer.loads).to.eq(2);
  });

  it('with staleForMs 0, refuses a set of maxAgeMs while the issuer is down, also between two loads', async () => {
    const issuer = new Issuer('a');
    const keys = issuer.keys({ maxAgeMs: 10 * MINUTE });
    await keys.key(asked('a'), T0);
    issuer.down = true;
    await failure(keys.key(asked('unknown'), T0 + 10 * MINUTE - 5 * SECOND));

    expect(await keys.key(asked('a'), T0 + 10 * MINUTE - 1)).to.have.property('kid', 'a');
    expect((await failure(keys.key(asked('a'), T0 + 10 * MINUTE))).message).to.contain('too old');
    expect(issuer.loads, 'the load of the unknown kid holds the next one back').to.eq(2);

    issuer.down = false;
    expect(await keys.key(asked('a'), T0 + 11 * MINUTE)).to.have.property('kid', 'a');
  });

  it('asks only the usable keys of a set', async () => {
    const issuer = new Issuer();
    issuer.body = { keys: [jwk(ed.publicKey, { kid: 'enc', use: 'enc' }), jwk(ed.privateKey, { kid: 'private' }), 42, jwk(ed.publicKey, { kid: 'a' })] };
    const keys = issuer.keys();

    expect(await keys.key(asked('a'), T0)).to.have.property('kid', 'a');
    for (const kid of ['enc', 'private']) {
      expect(await failure(keys.key(asked(kid), T0)), kid).to.have.property('code', 'ERR_JWKS_NO_MATCHING_KEY');
    }
  });

  it('the kid of a refused key loads nothing and does not hold back a rotated key', async () => {
    const issuer = new Issuer();
    const set = [jwk(ed.publicKey, { kid: 'a' }), jwk(ed.publicKey, { kid: 'enc', use: 'enc' }), jwk(ed.publicKey, { use: 'enc' })];
    issuer.body = { keys: set };
    const keys = issuer.keys();
    await keys.key(asked('a'), T0);

    expect(await failure(keys.key(asked('enc'), T0 + MINUTE))).to.have.property('code', 'ERR_JWKS_NO_MATCHING_KEY');
    expect(issuer.loads).to.eq(1);

    issuer.body = { keys: [...set, jwk(ec.publicKey, { kid: 'rotated' })] };
    expect(await keys.key(asked('rotated'), T0 + MINUTE + SECOND)).to.have.property('kid', 'rotated');
    expect(issuer.loads).to.eq(2);
    await failure(keys.key({ alg: 'EdDSA' }, T0 + 3 * MINUTE));
    expect(issuer.loads, 'a header without a kid, beside a refused key without one').to.eq(3);
  });

  it('a body that is no key set is a failed load', async () => {
    for (const body of [null, [], { keys: 'x' }, { key: [] }]) {
      const told: unknown[] = [];
      const issuer = new Issuer();
      issuer.body = body;

      expect((await failure(issuer.keys({ onFailure: (err) => told.push(err) }).key(asked('a'), T0))).message, JSON.stringify(body)).to.contain('no JSON Web Key Set');
      expect(told).to.have.length(1);
    }
  });
});

describe('usableJwk', () => {
  const accepted: [string, unknown][] = [
    ['an Ed25519 key', jwk(ed.publicKey)],
    ['an EC key for signatures', jwk(ec.publicKey, { use: 'sig', key_ops: ['verify'], alg: 'ES256' })],
    ['an RSA key of 2048 bits', jwk(rsa.publicKey)],
  ];
  const refused: [string, unknown][] = [
    ['an EC private key', jwk(ec.privateKey)],
    ['an RSA private key', jwk(rsa.privateKey)],
    ['a public key with one private member', jwk(rsa.publicKey, { d: 'AQAB' })],
    ['a symmetric key', { kty: 'oct', k: 'c2VjcmV0' }],
    ['an encryption key', jwk(rsa.publicKey, { use: 'enc' })],
    ['a use in capitals', jwk(rsa.publicKey, { use: 'SIG' })],
    ['key_ops with sign', jwk(rsa.publicKey, { key_ops: ['sign', 'verify'] })],
    ['key_ops that are no list', jwk(rsa.publicKey, { key_ops: 'verify' })],
    ['an RSA key of 2047 bits', jwk(generateKeyPairSync('rsa', { modulusLength: 2047 }).publicKey)],
    ['a malformed key', { kty: 'EC', crv: 'P-256', x: 'AAAA', y: 'BBBB' }],
    ['an unknown key type', { kty: 'XYZ' }],
    ['a value that is no object', 'key'],
  ];
  for (const [what, value] of accepted) it(`accepts ${what}`, () => expect(usableJwk(value)).to.eq(true));
  for (const [what, value] of refused) it(`refuses ${what}`, () => expect(usableJwk(value)).to.eq(false));
});

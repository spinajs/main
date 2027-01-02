import 'mocha';
import { expect } from 'chai';
import { JwsSigner } from '@spinajs/authn/contracts';
import type { JwsKey, KeyAlgorithm } from '@spinajs/authn/contracts';
import { generateKeyPair } from '@spinajs/authn-testing';

import { AuthnJwksController } from '../../src/v3/controllers/AuthnJwksController.js';
import { bind, startHttpApp } from './app.js';
import type { HttpApp } from './app.js';

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'];
const PRIVATE_VALUE = 'private-member-value';

// A key whose jwk also carries private members, as a careless signer could hand over: the route must drop them.
function leakyKey(alg: KeyAlgorithm, kid: string): JwsKey {
  const pair = generateKeyPair(alg);
  return { alg, kid, jwk: { ...pair.publicJwk, d: PRIVATE_VALUE, p: PRIVATE_VALUE, k: PRIVATE_VALUE } } as unknown as JwsKey;
}

// Not the authn-keys signer: importing that package registers its models, whose tables this package's tests do not create.
class StubJwsSigner extends JwsSigner {
  constructor(private readonly keys: readonly JwsKey[]) {
    super();
  }

  public sign(): Promise<string> {
    return Promise.reject(new Error('the JWKS route never signs'));
  }

  public publicKeys(): Promise<readonly JwsKey[]> {
    return Promise.resolve(this.keys);
  }
}

/** The app with the JWKS route, over the signer when there is one: the route mounts at start. */
const startJwksApp = (signer?: JwsSigner): Promise<HttpApp> =>
  startHttpApp({
    controllers: [AuthnJwksController],
    register: (c) => {
      if (signer) bind(c, JwsSigner, 'JwksRouteSigner', signer);
    },
  });

describe('GET /.well-known/jwks.json', function () {
  this.timeout(30000);

  const keys = [leakyKey('EdDSA', 'k1'), leakyKey('ES256', 'k2')];
  let app: HttpApp;

  async function get(accept = '*/*') {
    const res = await app.send('/.well-known/jwks.json', { headers: { Accept: accept } });
    return { ...res, body: res.body as { detail?: string; keys: Record<string, unknown>[] } };
  }

  afterEach(() => app?.dispose());

  it('without a JwsSigner answers as a path no route serves, also to an anonymous caller', async () => {
    app = await startJwksApp();
    const res = await get('application/json');
    expect(res.status).to.eq(404);
    expect(res.body).to.not.have.property('error');
    expect(res.body.detail).to.match(/^Route not found/);
  });

  describe('with a JwsSigner', () => {
    beforeEach(async () => {
      app = await startJwksApp(new StubJwsSigner(keys));
    });

    it('answers 200 with the JWK Set media type and a five minute public cache', async () => {
      const res = await get();
      expect(res.status, res.text).to.eq(200);
      expect(res.headers['content-type']).to.eq('application/jwk-set+json');
      expect(res.headers['cache-control']).to.eq('public, max-age=300');
    });

    it('answers a client that accepts only the JWK Set type', async () => {
      const res = await get('application/jwk-set+json');
      expect(res.status).to.eq(200);
      expect(res.body.keys).to.have.length(2);
    });

    it('lists every public key of the signer as { keys: [...] }', async () => {
      const res = await get();
      const set = res.body;
      expect(Object.keys(set)).to.deep.eq(['keys']);
      expect(set.keys.map((k) => k.kid)).to.have.members(['k1', 'k2']);

      const byKid = new Map(set.keys.map((k) => [k.kid as string, k]));
      expect(byKid.get('k1')).to.deep.include({ kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', use: 'sig', x: keys[0].jwk.x });
      expect(byKid.get('k2')).to.deep.include({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig', x: keys[1].jwk.x, y: (keys[1].jwk as { y: string }).y });
    });

    it('never carries a private member or the private value', async () => {
      const res = await get();
      for (const key of res.body.keys) {
        for (const member of PRIVATE_MEMBERS) expect(key, `${key.kid as string}.${member}`).to.not.have.property(member);
      }
      expect(res.text).to.not.contain(PRIVATE_VALUE);
    });
  });
});

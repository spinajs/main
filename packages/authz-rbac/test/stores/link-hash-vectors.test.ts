import * as chai from 'chai';
import 'mocha';
import { bootConfiguration } from '@spinajs/authz-testing';
import type { IContainer } from '@spinajs/di';

import { AUTHZ_RBAC_CONFIGURATION_SCHEMA, DbLinkStore, linkTokenHash } from '../../src/index.js';

const expect = chai.expect;

class Probe extends DbLinkStore {
  public equal(stored: string, computed: string): boolean {
    return this.hashesEqual(stored, computed);
  }
}

describe('link token hash vectors', () => {
  const SECRET = '0123456789abcdef0123456789abcdef0123456789';

  it('linkTokenHash is the versioned HMAC-SHA256 hex of the token', () => {
    expect(linkTokenHash(SECRET, 'token-A')).to.equal('v1:b427e70e8bfc3c578b73b92d074c320838dbc537cdc2be8d4be1e0feac6fb5d0');
    expect(linkTokenHash(SECRET, 'zażółć-ж-😀')).to.equal('v1:32e1d6b15f209bcb58fdbf622160bc18be8d639861cca390860ffa576a018582');
    expect(linkTokenHash('another-secret-of-at-least-32-characters!', '')).to.equal('v1:ea11761bdd3be9acef938848e4a00e0858c9d24fa863f56bcd9f27cf0b3c89b9');
  });

  describe('hashesEqual', () => {
    let child: IContainer;
    let probe: Probe;

    before(async () => {
      ({ child } = await bootConfiguration({ authz: { rbac: { links: { secret: SECRET } } } }, [AUTHZ_RBAC_CONFIGURATION_SCHEMA]));
      probe = new Probe(child);
    });

    after(async () => {
      await child.dispose();
    });

    it('is true only for the same text', () => {
      const hash = linkTokenHash(SECRET, 'token-A');

      expect(probe.equal(hash, hash)).to.equal(true);
      expect(probe.equal(hash, linkTokenHash(SECRET, 'token-B'))).to.equal(false);
      expect(probe.equal(hash, hash.slice(0, -1))).to.equal(false);
      expect(probe.equal('', '')).to.equal(true);
      expect(probe.equal('ż', 'z')).to.equal(false);
    });
  });
});

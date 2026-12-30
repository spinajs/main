import * as chai from 'chai';
import 'mocha';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as authnContracts from '@spinajs/authn/contracts';
import * as principal from '@spinajs/principal';
import { SYSTEM, UNATTENDED, ceilingHash, parsePrincipalKey, principalAuthority, principalKey, principalRestrictions, sameRef } from '../src/index.js';
import type { AuthnFacts, Ceiling, IAuthnPrincipalStorage, Principal, PrincipalRef } from '../src/index.js';

const expect = chai.expect;

const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_EXPORTS = ['SYSTEM', 'UNATTENDED', 'principalKey', 'sameRef', 'ceilingHash'] as const;

describe('@spinajs/principal', () => {
  describe('principalKey', () => {
    it('joins type and id with a colon', () => {
      expect(principalKey({ type: 'user', id: '42' })).to.eq('user:42');
      expect(principalKey({ type: 'service', id: 'mailer' })).to.eq('service:mailer');
    });

    it('keeps the id unchanged, colons included', () => {
      expect(principalKey({ type: 'link', id: 'a:b%c' })).to.eq('link:a:b%c');
    });

    it('escapes % and : in the type part', () => {
      expect(principalKey({ type: 'a:b', id: 'c' })).to.eq('a%3Ab:c');
      expect(principalKey({ type: 'a%b', id: 'c' })).to.eq('a%25b:c');
      expect(principalKey({ type: '%3A', id: 'x' })).to.eq('%253A:x');
      expect(principalKey({ type: 'a:b%', id: 'c:d' })).to.eq('a%3Ab%25:c:d');
    });

    it('is injective on pairs that would collide without escaping', () => {
      const pairs: Array<[PrincipalRef, PrincipalRef]> = [
        [
          { type: 'a:b', id: 'c' },
          { type: 'a', id: 'b:c' },
        ],
        [
          { type: 'a%3Ab', id: 'c' },
          { type: 'a:b', id: 'c' },
        ],
        [
          { type: 'user', id: '' },
          { type: 'user:', id: '' },
        ],
      ];
      for (const [a, b] of pairs) expect(principalKey(a), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).to.not.eq(principalKey(b));
    });

    it('keys the singletons', () => {
      expect(principalKey(SYSTEM)).to.eq('system:system');
      expect(principalKey(UNATTENDED)).to.eq('unattended:unattended');
    });
  });

  describe('sameRef', () => {
    it('compares type and id only', () => {
      expect(sameRef({ type: 'user', id: '1' }, { ...SYSTEM, type: 'user', id: '1' })).to.eq(true);
      expect(sameRef({ type: 'user', id: '1' }, { type: 'service', id: '1' })).to.eq(false);
      expect(sameRef({ type: 'user', id: '1' }, { type: 'user', id: '2' })).to.eq(false);
    });
  });

  describe('ceilingHash', () => {
    it('keeps the serialization authn shipped', () => {
      expect(ceilingHash(undefined)).to.eq('');
      expect(ceilingHash({})).to.eq('[null,null,null,null,null]');
      expect(ceilingHash({ resources: [] })).to.eq('[null,null,[],null,null]');
      expect(ceilingHash({ expiresAt: new Date(NaN) })).to.eq('[null,null,null,"invalid",null]');
      expect(
        ceilingHash({
          roles: ['b', 'a', 'a'],
          permissions: [],
          resources: [{ type: 'f', id: '1' }, { type: 'f' }],
          expiresAt: new Date(5),
          reason: 'r',
        }),
      ).to.eq('[["a","b"],[],["[\\"f\\",\\"1\\"]","[\\"f\\",null]"],5,"r"]');
    });

    it('ignores order and duplicates, and tells absent from empty', () => {
      const a: Ceiling = { roles: ['admin', 'editor'], resources: [{ type: 'file', id: '1' }, { type: 'project' }] };
      const b: Ceiling = { roles: ['editor', 'admin', 'admin'], resources: [{ type: 'project' }, { type: 'file', id: '1' }] };
      expect(ceilingHash(a)).to.eq(ceilingHash(b));
      expect(ceilingHash({ roles: [] })).to.not.eq(ceilingHash({}));
      expect(ceilingHash({ roles: undefined, reason: undefined })).to.eq(ceilingHash({}));
    });
  });

  describe('SYSTEM and UNATTENDED', () => {
    it('have the documented shape', () => {
      expect(SYSTEM).to.deep.eq({ type: 'system', id: 'system', authenticated: true, source: 'runAs', attributes: {} });
      expect(UNATTENDED).to.deep.eq({ type: 'unattended', id: 'unattended', authenticated: false, source: 'unattended', attributes: {} });
    });

    it('are deep-frozen', () => {
      for (const p of [SYSTEM, UNATTENDED]) {
        expect(Object.isFrozen(p)).to.eq(true);
        expect(Object.isFrozen(p.attributes)).to.eq(true);
      }
    });
  });

  describe('IAuthnPrincipalStorage', () => {
    it('is the req.storage slot AuthnMiddleware writes', () => {
      const signedIn: IAuthnPrincipalStorage = { AuthnPrincipal: SYSTEM };
      signedIn.AuthnPrincipal = null;
      const none: IAuthnPrincipalStorage = {};
      expect([signedIn, none]).to.have.length(2);

      const source = readFileSync(join(PKG_ROOT, 'src', 'storage.ts'), 'utf8');
      expect(source).to.contain('AuthnMiddleware');
      expect(source).to.contain('null: no or pending credentials');
      expect(source).to.contain('AuthnPrincipalSource');
    });
  });

  describe('package', () => {
    it('depends on no other package', () => {
      const pkg = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
      expect(pkg.dependencies ?? {}).to.deep.eq({});
      expect(pkg.peerDependencies ?? {}).to.deep.eq({});
    });
  });

  describe('identity across @spinajs/authn/contracts', () => {
    it('authn re-exports the same runtime values', () => {
      for (const name of RUNTIME_EXPORTS) expect(authnContracts[name], name).to.eq(principal[name]);
    });
  });
});

describe('parsePrincipalKey', () => {
  it('reads back what principalKey wrote, also for types with ":" or "%" and ids with ":"', () => {
    for (const ref of [
      { type: 'user', id: 'u1' },
      { type: 'svc:a', id: 'x:y' },
      { type: '100%', id: '%3A' },
    ]) {
      expect(parsePrincipalKey(principalKey(ref))).to.deep.equal(ref);
    }
  });

  it('refuses an empty type or id and strings principalKey cannot have produced', () => {
    for (const key of ['', 'user', ':u1', 'user:', 'us%2er:u1']) expect(parsePrincipalKey(key)).to.equal(undefined);
  });
});

describe('the restrictions of a principal', () => {
  const user = (more: Partial<Principal> = {}): Principal => ({ type: 'user', id: 'u1', authenticated: true, source: 'test', attributes: {}, ...more });
  const authn: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(0) };
  const RESTRICTED = {
    ceiling: { ceiling: {} },
    delegation: { onBehalfOf: user({ id: 'u2' }) },
    impersonation: { authn: { ...authn, impersonator: { type: 'user', id: 'admin' } } },
    companions: { companions: [{ type: 'user', id: 'x' }] },
  };
  const partsOf = (principal: Principal): unknown[] => principalAuthority(principal, principalKey);

  it('names each one that is present, and all of them together', () => {
    for (const [name, fields] of Object.entries(RESTRICTED)) expect(principalRestrictions(user(fields))).to.deep.eq([name]);
    const all = user({ ...RESTRICTED.ceiling, ...RESTRICTED.delegation, ...RESTRICTED.impersonation, ...RESTRICTED.companions });
    expect(principalRestrictions(all)).to.deep.eq(Object.keys(RESTRICTED));
  });

  it('names none for a plain sign-in, an empty companion list, a field that is null, or delegation without a delegate', () => {
    const read = JSON.parse('{"ceiling":null,"onBehalfOf":null,"companions":null}') as Partial<Principal>;
    for (const plain of [user(), user({ authn }), user({ companions: [] }), user(read), user({ delegation: 'inherit' })]) {
      expect(principalRestrictions(plain)).to.deep.eq([]);
      expect(partsOf(plain)).to.deep.eq(['user:u1', '', null, null, null, null]);
    }
  });

  it('puts every one it names into the parts of a key', () => {
    const texts = [{}, ...Object.values(RESTRICTED)].map((fields) => JSON.stringify(partsOf(user(fields))));
    expect(new Set(texts).size).to.eq(texts.length);
    expect(partsOf(user({ ...RESTRICTED.delegation, companions: [{ type: 'user', id: 'y' }, { type: 'user', id: 'x' }] }))).to.deep.eq(['user:u1', '', 'user:u2', 'intersect', null, ['user:x', 'user:y']]);
  });
});

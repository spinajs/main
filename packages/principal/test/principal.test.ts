import * as chai from 'chai';
import 'mocha';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as authnContracts from '@spinajs/authn/contracts';
import * as principal from '@spinajs/principal';
import { SYSTEM, UNATTENDED, ceilingHash, parsePrincipalKey, principalAuthority, principalKey, sameRef } from '../src/index.js';
import type { AuthnFacts, Ceiling, IAuthnPrincipalStorage, Principal, PrincipalRef, ResourceRef } from '../src/index.js';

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
          { type: 'a%25', id: 'c' },
          { type: 'a%', id: 'c' },
        ],
        [
          { type: 'user', id: '' },
          { type: 'user:', id: '' },
        ],
        [
          { type: '', id: 'user:1' },
          { type: 'user', id: '1' },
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
      const a: Ceiling = { roles: ['admin', 'editor'], permissions: ['x:read', 'y:read'], resources: [{ type: 'file', id: '1' }, { type: 'project' }] };
      const b: Ceiling = { roles: ['editor', 'admin', 'admin'], permissions: ['y:read', 'x:read', 'x:read'], resources: [{ type: 'project' }, { type: 'file', id: '1' }, { type: 'project' }] };
      expect(ceilingHash(a)).to.eq(ceilingHash(b));
      expect(ceilingHash({ roles: [] })).to.not.eq(ceilingHash({}));
      expect(ceilingHash({ roles: undefined, reason: undefined })).to.eq(ceilingHash({}));
    });

    it('changes when any field changes', () => {
      const base: Ceiling = { roles: ['a'], permissions: ['x:read'], resources: [{ type: 'f', id: '1' }], expiresAt: new Date(1000), reason: 'ceiling' };
      // Typed by field: a new field of either type does not compile until it has a value here, and ceilingHash must encode that.
      const resource: Record<keyof ResourceRef, ResourceRef> = { type: { type: 'g', id: '1' }, id: { type: 'f', id: '2' } };
      const values: { [K in keyof Ceiling]-?: Ceiling[K][] } = {
        roles: [['b'], ['a', 'b'], undefined],
        permissions: [['x:write'], undefined],
        resources: [...Object.values(resource).map((r) => [r]), [{ type: 'f' }], undefined],
        expiresAt: [new Date(1001), undefined],
        reason: ['link_invalid', undefined],
      };
      const variants = Object.entries(values).flatMap(([field, list]) => list.map((value): Ceiling => ({ ...base, [field]: value })));
      expect(new Set([base, ...variants].map((c) => ceilingHash(c))).size).to.eq(variants.length + 1);
    });

    it('does not mix fields, separators, or an empty and an invalid value with an absent one', () => {
      const pairs: Array<[Ceiling, Ceiling]> = [
        [{ roles: ['x'] }, { permissions: ['x'] }],
        [{ roles: ['a,b'] }, { roles: ['a', 'b'] }],
        [{ reason: 'null' }, {}],
        [{ expiresAt: new Date(NaN) }, {}],
        [{ expiresAt: new Date(NaN) }, { expiresAt: new Date(0) }],
        [{ resources: [{ type: 'a' }] }, { resources: [{ type: 'a', id: '' }] }],
        [{ resources: [{ type: 'a:b', id: 'c' }] }, { resources: [{ type: 'a', id: 'b:c' }] }],
      ];
      for (const [a, b] of pairs) expect(ceilingHash(a), `${JSON.stringify(a)} vs ${JSON.stringify(b)}`).to.not.eq(ceilingHash(b));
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
  const RESTRICTED: Partial<Principal>[] = [
    { ceiling: {} },
    { onBehalfOf: user({ id: 'u2' }) },
    { authn: { ...authn, impersonator: { type: 'user', id: 'admin' } } },
    { companions: [{ type: 'user', id: 'x' }] },
  ];
  const partsOf = (principal: Principal): unknown[] => principalAuthority(principal, principalKey);

  it('leaves the parts empty for a plain sign-in, an empty companion list, a field that is null, or delegation without a delegate', () => {
    const read = JSON.parse('{"ceiling":null,"onBehalfOf":null,"companions":null}') as Partial<Principal>;
    for (const plain of [user(), user({ authn }), user({ companions: [] }), user(read), user({ delegation: 'inherit' })]) {
      expect(partsOf(plain)).to.deep.eq(['user:u1', '', null, null, null, null]);
    }
  });

  it('puts each one into the parts of a key', () => {
    const texts = [{}, ...RESTRICTED].map((fields) => JSON.stringify(partsOf(user(fields))));
    expect(new Set(texts).size).to.eq(texts.length);
    expect(partsOf(user({ onBehalfOf: user({ id: 'u2' }), companions: [{ type: 'user', id: 'y' }, { type: 'user', id: 'x' }] }))).to.deep.eq(['user:u1', '', 'user:u2', 'intersect', null, ['user:x', 'user:y']]);
  });
});

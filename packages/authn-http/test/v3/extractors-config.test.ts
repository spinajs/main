import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_HTTP_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { TokenStrategy } from '@spinajs/authn-token';
import type { Credentials, SignedRequest } from '@spinajs/authn/contracts';

import { ApiKeyHeaderExtractor, AuthorizationBearerExtractor } from '../../src/extractors/bearer.js';
import { HttpSignatureExtractor, publicOriginOf } from '../../src/extractors/signature.js';
import { configurationViolations, createTestApp, disposeTestApps, setPastSchema } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA];
const sreq = (headers: Record<string, string>, over: Partial<SignedRequest> = {}): SignedRequest => ({ method: 'GET', targetUri: '/x', headers, ...over });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwsOf = (typ: string) => `${b64({ alg: 'EdDSA', typ })}.${b64({ iss: 'k' })}.sig`;
const SIGNED = { signature: 'sig=:abc:', 'signature-input': 'sig=("@method");created=1' };

describe('credential extractors through @Config', () => {
  afterEach(disposeTestApps);

  describe('schema', () => {
    it('gives the extractors their defaults', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.token.prefix')).to.eq('spt_');
      expect(configuration.get('authn.token.headerName')).to.eq('x-api-key');
      expect(configuration.get('authn.keys.assertion.typ')).to.eq('spinajs-client+jwt');
      expect(configuration.get('authn.http.publicOrigin')).to.eq(undefined);
    });

    it('names a publicOrigin that is not an origin', async function () {
      this.timeout(20000);
      for (const value of ['app.example.com', 'https://app.example.com/app', 'https://user@app.example.com', 'https://*.example.com', 'https://app.example.com?x=1', '', 'null']) {
        expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { http: { publicOrigin: value } } } }), JSON.stringify(value)).to.include('authn.http.publicOrigin');
      }
      for (const value of ['https://app.example.com', 'http://localhost:3000', 'HTTPS://App.Example.com:443/']) {
        expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { http: { publicOrigin: value } } } }), value).to.deep.eq([]);
      }
    });

    it('names an empty prefix and header name', async () => {
      expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { token: { prefix: '' } } } })).to.include('authn.token.prefix');
      expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { token: { headerName: '' } } } })).to.include('authn.token.headerName');
    });
  });

  describe('AuthorizationBearerExtractor', () => {
    it('reads the default prefix and assertion typ', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const e = bindConfigurationContainer(new AuthorizationBearerExtractor(), child);
      expect(e.extract(sreq({ authorization: 'Bearer spt_a.b.c' }))).to.deep.eq({ kind: 'bearer', token: 'spt_a.b.c' });
      const assertion = jwsOf('spinajs-client+jwt');
      expect(e.extract(sreq({ authorization: `Bearer ${assertion}` }))).to.deep.eq({ kind: 'jws-assertion', jws: assertion });
      expect(e.extract(sreq({ authorization: 'Bearer opaque' }))).to.eq(null);
    });

    it('honours a configured prefix and typ', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { token: { prefix: 'tok_' }, keys: { assertion: { typ: 'custom+jwt' } } } } });
      const e = bindConfigurationContainer(new AuthorizationBearerExtractor(), child);
      expect(e.extract(sreq({ authorization: 'Bearer tok_x' }))).to.deep.eq({ kind: 'bearer', token: 'tok_x' });
      expect(e.extract(sreq({ authorization: 'Bearer spt_x' }))).to.eq(null);
      expect(e.extract(sreq({ authorization: `Bearer ${jwsOf('custom+jwt')}` }))?.kind).to.eq('jws-assertion');
      expect(e.extract(sreq({ authorization: `Bearer ${jwsOf('spinajs-client+jwt')}` }))?.kind).to.eq('bearer');
    });

    it('an empty prefix set at runtime reaches the strategy as a value it does not accept: no principal, nothing thrown', async () => {
      const { container: child, config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      setPastSchema(configuration, 'authn.token.prefix', '');
      const credentials = bindConfigurationContainer(new AuthorizationBearerExtractor(), child).extract(sreq({ authorization: 'Bearer opaque' }));
      expect(credentials).to.deep.eq({ kind: 'bearer', token: 'opaque' });
      expect(bindConfigurationContainer(new TokenStrategy(), child).accepts(credentials!)).to.eq(false);
    });

    it('reads the prefix at call time', async () => {
      const { container: child, config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const e = bindConfigurationContainer(new AuthorizationBearerExtractor(), child);
      configuration.set('authn.token.prefix', 'new_');
      expect(e.extract(sreq({ authorization: 'Bearer new_k' }))).to.deep.eq({ kind: 'bearer', token: 'new_k' });
    });
  });

  describe('ApiKeyHeaderExtractor', () => {
    it('reads the default header and prefix, and a configured header name', async () => {
      const def = bindConfigurationContainer(new ApiKeyHeaderExtractor(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).container);
      expect(def.extract(sreq({ 'x-api-key': 'spt_k' }))).to.deep.eq({ kind: 'bearer', token: 'spt_k' });
      expect(def.extract(sreq({ 'x-api-key': 'other_k' }))).to.eq(null);
      const named = bindConfigurationContainer(new ApiKeyHeaderExtractor(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { token: { headerName: 'X-Token' } } } })).container);
      expect(named.extract(sreq({ 'x-token': 'spt_k' }))).to.deep.eq({ kind: 'bearer', token: 'spt_k' });
      expect(named.extract(sreq({ 'x-api-key': 'spt_k' }))).to.eq(null);
    });
  });

  describe('V6 the header formats they accept (RFC 6750 b64token)', () => {
    const B64TOKEN = 'spt_AZaz09-._~+/==';

    it('AuthorizationBearerExtractor: b64token values only; a malformed value of ours is a failing bearer, any other gives nothing', async () => {
      const e = bindConfigurationContainer(new AuthorizationBearerExtractor(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).container);
      const of = (authorization: string) => e.extract(sreq({ authorization }));
      expect(of(`Bearer ${B64TOKEN}`)).to.deep.eq({ kind: 'bearer', token: B64TOKEN });
      expect(of('  bEaReR   spt_k  ')).to.deep.eq({ kind: 'bearer', token: 'spt_k' });
      for (const value of ['spt_a b', 'spt_a"b', 'spt_a=b', 'spt_ä', 'spt_a, Bearer spt_b']) expect(of(`Bearer ${value}`), value).to.deep.eq({ kind: 'bearer', token: value });
      for (const header of ['Bearer opaque"x', 'Bearer a=b.c.d', 'Bearer a b.c.d', 'Bearer a..b', 'Bearer ', 'Bearerspt_k', 'Basic spt_k', 'spt_k']) expect(of(header), header).to.eq(null);
    });

    it('ApiKeyHeaderExtractor: one b64token value with the prefix, trimmed; anything else gives nothing', async () => {
      const e = bindConfigurationContainer(new ApiKeyHeaderExtractor(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).container);
      const of = (value: string) => e.extract(sreq({ 'x-api-key': value }));
      expect(of(B64TOKEN)).to.deep.eq({ kind: 'bearer', token: B64TOKEN });
      expect(of('  spt_k  ')).to.deep.eq({ kind: 'bearer', token: 'spt_k' });
      for (const value of ['spt_a b', 'spt_a"b', 'spt_a=b', 'spt_ä', 'spt_a, spt_b', 'Bearer spt_k', '', 'spt']) expect(of(value), value).to.eq(null);
    });
  });

  describe('HttpSignatureExtractor', () => {
    const request =(e: HttpSignatureExtractor): Credentials | null => e.extract(sreq(SIGNED));

    it('prefixes the signed target with the normalised public origin', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { publicOrigin: 'HTTPS://App.Example.com:443/' } } } });
      expect(request(bindConfigurationContainer(new HttpSignatureExtractor(), child))).to.deep.include({ kind: 'http-signature' });
      expect((request(bindConfigurationContainer(new HttpSignatureExtractor(), child)) as { request: { targetUri: string } }).request.targetUri).to.eq('https://app.example.com/x');
    });

    it('gives nothing without a public origin, and honours a later set', async () => {
      const { container: child, config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const e = bindConfigurationContainer(new HttpSignatureExtractor(), child);
      expect(request(e)).to.eq(null);
      configuration.set('authn.http.publicOrigin', 'https://later.example.com');
      expect((request(e) as { request: { targetUri: string } }).request.targetUri).to.eq('https://later.example.com/x');
    });

    it('treats a null publicOrigin as unset: the boot succeeds and a signed request gets no principal', async () => {
      const { container: child, config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { publicOrigin: null } } } });
      expect(configuration.get('authn.http.publicOrigin')).to.eq(null);
      expect(request(bindConfigurationContainer(new HttpSignatureExtractor(), child))).to.eq(null);
    });

    it('still refuses an origin the pattern cannot judge', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { publicOrigin: 'https://app.example.com:99999' } } } });
      expect(() => request(bindConfigurationContainer(new HttpSignatureExtractor(), child))).to.throw(InvalidOption, 'authn.http.publicOrigin');
      expect(publicOriginOf(undefined)).to.eq(undefined);
      expect(publicOriginOf(null)).to.eq(undefined);
      expect(publicOriginOf('https://a.example.com/')).to.eq('https://a.example.com');
    });
  });
});

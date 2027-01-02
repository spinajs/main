import 'mocha';
import { expect } from 'chai';
import * as cs from 'cookie-signature';
import cookieParser from 'cookie-parser';
import { HTTP_CONFIGURATION_SCHEMA, HTTP_PUBLIC_COOKIE_SECRET } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import { InvalidOption } from '@spinajs/exceptions';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

import { SessionCookies } from '../../src/index.js';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const SECRET = 'unit-' + 'Zx8q'.repeat(10);
const ID = 'kQ7c1d0yYcH1m3S2bA9x_w';
const HANDLE = { id: ID, state: 'active' } as const;

describe('SessionCookies', () => {
  afterEach(disposeTestApps);

  async function cookiesOf(cookie: Record<string, unknown> = {}, env = 'production', secret = SECRET) {
    const { container } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, env, config: { http: { cookie: secret === '' ? {} : { secret } }, authn: { session: { cookie } } } });
    return container.resolve(SessionCookies);
  }

  /** As when nobody named the env and the configuration fell back to development on its own. */
  async function cookiesWithoutEnv(secret: string) {
    const { container, config } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, env: 'development', config: { http: { cookie: { secret } } } });
    expect(config.get('process.env.APP_ENV')).to.eq('development');
    Object.defineProperty(config, 'Env', { value: undefined });
    return container.resolve(SessionCookies);
  }

  /** A request after cookie-parser, with the secret or without one. */
  function requestOf(name: string, value: string | undefined, secret?: string): Request {
    const req = { headers: value === undefined ? {} : { cookie: `${name}=${encodeURIComponent(value)}` }, storage: { ClientIp: '10.0.0.1' } } as unknown as Request;
    cookieParser(secret)(req, {} as never, () => undefined);
    return req;
  }

  describe('reading', () => {
    const signed = cs.sign(ID, SECRET);
    const forged = cs.sign(ID, 'another-secret');
    const CASES: [label: string, value: string | undefined, id: string | null, warns: boolean][] = [
      ['the s: form', `s:${signed}`, ID, false],
      ['the raw form', signed, ID, false],
      ['a forged s: form', `s:${forged}`, null, true],
      ['a forged raw form', forged, null, true],
      ['an unsigned id', ID, null, true],
      ['a signed empty id', `s:${cs.sign('', SECRET)}`, null, false],
      ['a signed empty id in the raw form', cs.sign('', SECRET), null, false],
      ['an empty cookie', '', null, false],
      ['no cookie', undefined, null, false],
    ];

    for (const env of ['production', 'test']) {
      for (const [label, value, id, warns] of CASES) {
        it(`${env}, ${label}: ${id === null ? 'no session' : 'the id'}, the same for a request and a handshake`, async () => {
          const cookies = await cookiesOf({}, env);
          const lines: unknown[][] = [];
          Object.defineProperty(cookies, 'Log', { value: { warn: (...args: unknown[]) => lines.push(args) } });
          const { name } = cookies;
          const readers = {
            'request, parser with the secret': () => cookies.fromRequest(requestOf(name, value, SECRET)),
            ...(value?.startsWith('s:') ? {} : { 'request, parser without a secret': () => cookies.fromRequest(requestOf(name, value)) }),
            handshake: () => cookies.fromHandshake({ cookies: value === undefined ? {} : { [name]: value }, address: '10.0.0.1' }),
          };

          for (const [reader, read] of Object.entries(readers)) {
            lines.length = 0;
            expect(read(), reader).to.eq(id);
            expect(lines.length, reader).to.eq(warns ? 1 : 0);
            expect(JSON.stringify(lines), reader).to.not.contain(ID);
          }
        });
      }
    }

    it('refuses the s: form of a request whose cookie parser has no secret', async () => {
      const cookies = await cookiesOf();
      const warnings: unknown[] = [];
      Object.defineProperty(cookies, 'Log', { value: { warn: (...args: unknown[]) => warnings.push(args) } });
      expect(cookies.fromRequest(requestOf(cookies.name, `s:${signed}`))).to.eq(null);
      expect(warnings).to.have.length(1);
    });

    it('reads no cookie of another name', async () => {
      const cookies = await cookiesOf();
      expect(cookies.fromRequest(requestOf('ssid', `s:${signed}`, SECRET))).to.eq(null);
      expect(cookies.fromHandshake({ cookies: { ssid: signed }, address: '10.0.0.1' })).to.eq(null);
    });
  });

  describe('writing', () => {
    for (const [env, strict] of [
      ['production', true],
      ['staging', true],
      ['qa-eu-1', true],
      ['development', false],
      ['test', false],
    ] as const) {
      it(`${env}: ${strict ? '__Host-ssid, Secure' : 'ssid, not Secure'}, HttpOnly, SameSite=Strict, a browser-session cookie`, async () => {
        const cookies = await cookiesOf({}, env);
        const Name = strict ? '__Host-ssid' : 'ssid';
        const flags = { httpOnly: true, secure: strict, sameSite: 'strict', ...(strict ? { path: '/' } : {}) };
        expect(cookies.name).to.eq(Name);
        // maxAge is there and undefined: it must win over one of http.cookie.options
        expect(cookies.set(HANDLE)).to.deep.eq({ Name, Value: ID, Options: { ...flags, maxAge: undefined, signed: true } });
        expect(cookies.clear()).to.deep.eq({ Name, Value: '', Options: { ...flags, maxAge: 0, signed: false } });
      });
    }

    it('an env nobody named counts as production', async () => {
      expect((await cookiesWithoutEnv(SECRET)).set(HANDLE)).to.deep.include({ Name: '__Host-ssid' }).and.have.nested.property('Options.secure', true);
    });

    it('configuration cannot make the cookie readable to scripts, unsigned or longer-lived', async () => {
      const { Options } = (await cookiesOf({ httpOnly: false, signed: false, maxAge: 1000 })).set(HANDLE);
      expect(Options).to.include({ httpOnly: true, signed: true });
      expect(Options.maxAge).to.eq(undefined);
    });

    it('a __Host- cookie is Secure, for Path=/ and without a Domain, whatever is configured', async () => {
      for (const [hostPrefix, env] of [
        [true, 'development'],
        ['true', 'test'],
        ['auto', 'production'],
      ] as const) {
        const cookie = (await cookiesOf({ name: 'sid', hostPrefix, secure: false, domain: 'example.com', path: '/app' }, env)).set(HANDLE);
        expect(cookie.Name, String(hostPrefix)).to.eq('__Host-sid');
        expect(cookie.Options, String(hostPrefix)).to.include({ secure: true, path: '/' }).and.not.have.property('domain');
      }
    });

    it('takes relaxed flags and other cookie options as configured', async () => {
      for (const off of [false, 'false']) {
        const cookie = (await cookiesOf({ hostPrefix: off, secure: off, sameSite: 'lax', domain: 'example.com', path: '/app', priority: 'high' })).set(HANDLE);
        expect(cookie.Name).to.eq('ssid');
        expect(cookie.Options).to.include({ secure: false, sameSite: 'lax', domain: 'example.com', path: '/app', priority: 'high' }).and.not.have.any.keys('name', 'hostPrefix');
      }
      expect((await cookiesOf({ secure: true }, 'development')).set(HANDLE).Options.secure).to.eq(true);
    });

    it('knows both names and the SameSite it sends, for the CSRF guard', async () => {
      for (const env of ['production', 'test']) expect((await cookiesOf({ name: 'sid' }, env)).names).to.have.members(['sid', '__Host-sid']);
      for (const [sameSite, sent] of [
        ['None', 'none'],
        ['LAX', 'lax'],
        [true, 'strict'],
        [false, false],
        [undefined, 'strict'],
      ] as const) {
        expect((await cookiesOf(sameSite === undefined ? {} : { sameSite })).sameSite).to.eq(sent);
      }
    });
  });

  describe('the signing secret', () => {
    const refusal = async (env: string, secret: string) =>
      cookiesOf({}, env, secret).then(
        () => undefined,
        (err: unknown) => err,
      );

    it('refuses the public secret when nobody named the env', async () => {
      const refused = await cookiesWithoutEnv(HTTP_PUBLIC_COOKIE_SECRET).catch((err: unknown) => err);
      expect(refused).to.be.instanceOf(InvalidOption).with.property('message').that.contains('public default');
    });

    it('refuses a missing secret in any env, and the public one outside development and test', async () => {
      for (const env of ['production', 'test']) expect(await refusal(env, '')).to.be.instanceOf(InvalidOption).with.property('message').that.contains('http.cookie.secret is not set');
      for (const env of ['production', 'staging']) expect(await refusal(env, HTTP_PUBLIC_COOKIE_SECRET)).to.be.instanceOf(InvalidOption).with.property('message').that.contains('public default');
      for (const env of ['development', 'test']) expect(await refusal(env, HTTP_PUBLIC_COOKIE_SECRET)).to.eq(undefined);
    });
  });
});

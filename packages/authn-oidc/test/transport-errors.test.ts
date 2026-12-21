import { expect } from 'chai';
import 'mocha';
import { createServer } from 'node:net';
import type { Server } from 'node:net';
import { inspect } from 'node:util';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { OidcDiscovery } from '../src/discovery.js';
import { FetchOidcHttpClient, OIDC_HTTP_MAX_BODY_BYTES } from '../src/http/client.js';
import { FakeIdp } from './support/fake-idp.js';
import { LoopbackOidcHttpClient, closedOrigin, originOf, serveIdp } from './support/loopback-idp.js';
import { world } from './support/world.js';

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

const JSON_HEAD = 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n';
const TOKEN = '{"access_token":"secret"}';

/** What the raw server writes before it closes the connection; null resets it. */
const ANSWERS: Readonly<Record<string, string | null>> = {
  '/reset': null,
  '/not-http': `not HTTP\r\n${TOKEN}\r\n\r\n`,
  '/bad-chunk': `${JSON_HEAD}transfer-encoding: chunked\r\n\r\nzz\r\n${TOKEN}\r\n`,
  '/half': `${JSON_HEAD}content-length: 1000\r\n\r\n${TOKEN}`,
};

describe('authn-oidc transport errors', () => {
  describe('FetchOidcHttpClient', () => {
    const client = new FetchOidcHttpClient(true);
    let server: Server;
    let origin: string;
    let closed: string;

    before(async () => {
      server = createServer((socket) => {
        socket.on('error', () => undefined).on('data', (head: Buffer) => {
          const answer = ANSWERS[head.toString('latin1').split(/[ ?]/)[1]];
          if (answer === null) socket.resetAndDestroy();
          else if (answer !== undefined) socket.end(answer);
          else if (head.includes('/stall')) socket.write(`${JSON_HEAD}content-length: 1000\r\n\r\n${TOKEN}`);
          // '/silent' is never answered.
        });
      });
      origin = await originOf(server);
      closed = await closedOrigin();
    });

    after(() => void server.close());

    function expectClean(err: unknown, name: string, message: RegExp, cause: RegExp): void {
      expect(err).to.be.instanceOf(UnexpectedServerError);
      if (!(err instanceof UnexpectedServerError)) return;
      expect(err.name).to.eq(name);
      expect(err.message).to.match(message);
      const inner = err.cause as Error & { code?: string };
      expect(inner).to.be.instanceOf(Error);
      expect(inner.code ?? inner.name).to.match(cause);
      expect(Object.getOwnPropertyNames(inner).filter((p) => !['name', 'code', 'message', 'stack'].includes(p))).to.deep.eq([]);
      expect(inspect(err, { depth: 9, showHidden: true })).not.to.match(/secret|127\.0\.0\.1[:/]/);
    }

    const broken: [string, () => string, RegExp][] = [
      ['a refused connection', () => `${closed}/token`, /^ECONNREFUSED$/],
      ['a connection reset before the answer', () => `${origin}/reset`, /^(ECONNRESET|UND_ERR_SOCKET)$/],
      ['an answer that is not HTTP', () => `${origin}/not-http`, /^HTTPParserError$/],
      ['an answer with a malformed chunk', () => `${origin}/bad-chunk`, /^HTTPParserError$/],
      ['a connection that breaks in the body', () => `${origin}/half`, /^UND_ERR_SOCKET$/],
    ];
    for (const [what, url, cause] of broken) {
      it(`reports ${what} without the URL, the request or the answer`, async () => {
        const target = `${url()}?key=secret`;
        for (const send of [() => client.getJson(target, { authorization: 'Bearer secret' }), () => client.postForm(target, { refresh_token: 'secret' })]) {
          expectClean(await rejection(send()), 'OidcRequestFailed', /^authn-oidc: the request to 127\.0\.0\.1 failed \([A-Za-z_]+\)$/, cause);
        }
      });
    }

    for (const [when, path] of [
      ['before the answer', '/silent'],
      ['while the body arrives', '/stall'],
    ]) {
      it(`reports a timeout ${when} under a name of its own`, async () => {
        const real = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = () => real(200);
        try {
          expectClean(await rejection(client.getJson(`${origin}${path}?key=secret`)), 'OidcRequestTimeout', /^authn-oidc: 127\.0\.0\.1 did not answer within 5000 ms$/, /^TimeoutError$/);
        } finally {
          AbortSignal.timeout = real;
        }
      });
    }

    it('keeps its own error when cancelling a refused answer fails', async () => {
      const real = globalThis.fetch;
      const refused: [RegExp, ResponseInit][] = [
        [/answered a redirect/, { status: 302 }],
        [/without a JSON content type/, { headers: { 'content-type': 'text/html' } }],
        [/is too large/, { headers: { 'content-type': 'application/json' } }],
      ];
      try {
        for (const [message, init] of refused) {
          const body = new ReadableStream<Uint8Array>({
            start: (c) => c.enqueue(new Uint8Array(OIDC_HTTP_MAX_BODY_BYTES + 1)),
            cancel: () => Promise.reject(new TypeError('terminated: secret')),
          });
          globalThis.fetch = async () => new Response(body, init);
          const err = await rejection(client.getJson(origin));
          expect(err).to.be.instanceOf(UnexpectedServerError).and.have.property('message').that.matches(message);
        }
      } finally {
        globalThis.fetch = real;
      }
    });

    it('does not quote the credentials of a URL', async () => {
      const url = `${origin.replace('//', '//user:secret@')}/token`;
      expectClean(await rejection(client.getJson(url)), 'OidcRequestFailed', /^authn-oidc: the request to 127\.0\.0\.1 failed \(TypeError\)$/, /^TypeError$/);
    });

    it('does not quote a header that fetch refuses, which can be the access token of the provider', async () => {
      expectClean(await rejection(client.getJson(`${origin}/userinfo`, { authorization: 'Bearer secret\nx' })), 'OidcRequestFailed', /\(TypeError\)$/, /^TypeError$/);
    });
  });

  describe('the readers of the client', () => {
    let idp: FakeIdp;
    let served: Awaited<ReturnType<typeof serveIdp>>;

    beforeEach(async () => {
      idp = await FakeIdp.withSharedKeys();
      served = await serveIdp(idp);
    });

    afterEach(() => served.close());

    it('discovery that cannot connect is UnexpectedServerError, and is not asked again at once', async () => {
      const discovery = new OidcDiscovery(idp.issuer, new LoopbackOidcHttpClient(await closedOrigin()), false);
      const now = Date.now();
      expect(await rejection(discovery.metadata(now))).to.be.instanceOf(UnexpectedServerError).and.have.property('name', 'OidcRequestFailed');
      expect(await rejection(discovery.metadata(now + 1))).to.have.property('message', `authn-oidc: discovery of ${idp.issuer} failed recently`);
    });

    it('a login that cannot reach discovery answers the uniform failure and logs the error name only', async () => {
      const w = await world({ idp, http: new LoopbackOidcHttpClient(await closedOrigin()) });
      expect(await w.login.begin('corp', w.request())).to.deep.eq(await w.login.begin('unknown', w.request()));
      expect(w.logged).to.deep.eq(['authn-oidc: could not start a login with provider corp: OidcRequestFailed {"provider":"corp","errorName":"OidcRequestFailed"}']);
    });

    it('a login whose token, JWKS or userinfo endpoint resets the connection answers as one the provider refuses', async () => {
      const refused = await world({ idp, http: served.http });
      const expected = (await refused.roundTrip({ claims: { sub: 'kc-1' }, tamper: 'wrong-nonce' })).done;
      expect(expected.status).to.eq(401);
      for (const url of [idp.tokenUrl, idp.jwksUri, idp.userinfoUrl]) {
        const w = await world({ idp, http: served.http });
        await w.links.link(w.identities.add({ login: 'alice' }), { provider: 'oidc:corp', subject: 'kc-1' });
        served.resets.add(url);
        expect((await w.roundTrip({ claims: { sub: 'kc-1' } })).done, url).to.deep.eq(expected);
        expect(w.logged, url).to.deep.eq(refused.logged);
        served.resets.clear();
        // Back up, the login works again; only the JWKS waits a minute before it is asked again.
        expect((await w.roundTrip({ claims: { sub: 'kc-1' } })).done.status, `${url} back`).to.eq(url === idp.jwksUri ? 401 : 303);
      }
    });
  });
});

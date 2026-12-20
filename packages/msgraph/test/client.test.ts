import { expect } from 'chai';
import 'mocha';

import { GraphClient, GraphError, GraphForbidden, GraphNotFound, GraphThrottled, GraphTooLarge } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

const BASE = 'https://graph.microsoft.com/v1.0';

function client(t: FakeGraphTransport, slept: number[] = [], maxBytes?: number) {
  const tokens = new FakeGraphTokenSource();
  return { tokens, c: new GraphClient({ transport: t, tokens, sleep: async (ms) => void slept.push(ms), ...(maxBytes !== undefined ? { maxBytes } : {}) }) };
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('msgraph: GraphClient', () => {
  it('sends the bearer token for the request scopes and parses JSON', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ json: { id: 'u1' } }));
    const { tokens, c } = client(t);
    expect(await c.json({ method: 'GET', path: '/me', scopes: ['User.Read'] })).to.deep.eq({ id: 'u1' });
    expect(tokens.asked).to.deep.eq([['User.Read']]);
    expect(t.requests[0].headers.authorization).to.eq('Bearer graph-token-0');
  });

  it('encodes query values and JSON bodies', async () => {
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/sendMail`, () => ({ status: 202 }));
    await client(t).c.send({ method: 'POST', path: '/me/sendMail', scopes: ['Mail.Send'], json: { a: 1 }, query: { x: 'a b&c' } });
    expect(t.requests[0].url).to.eq(`${BASE}/me/sendMail?x=a+b%26c`);
    expect(t.requests[0].headers['content-type']).to.eq('application/json');
    expect(t.jsonOf(0)).to.deep.eq({ a: 1 });
  });

  it('retries a GET answered 429, 503 or 504 after Retry-After, at most three attempts', async () => {
    let n = 0;
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => (++n < 3 ? { status: n === 1 ? 429 : 503, headers: { 'retry-after': '2' } } : { json: { ok: true } }));
    const slept: number[] = [];
    expect(await client(t, slept).c.json({ method: 'GET', path: '/me', scopes: [] })).to.deep.eq({ ok: true });
    expect(slept).to.deep.eq([2000, 2000]);
  });

  it('sends a POST or PATCH answered 503 or 504 once: Graph may have done the work', async () => {
    for (const [method, status] of [['POST', 503], ['POST', 504], ['PATCH', 503]] as const) {
      const t = new FakeGraphTransport().on(method, `${BASE}/me/sendMail`, () => ({ status, headers: { 'retry-after': '1' }, json: { error: { code: 'serviceNotAvailable', message: 'm' } } }));
      const slept: number[] = [];
      const err = (await rejection(client(t, slept).c.send({ method, path: '/me/sendMail', scopes: ['Mail.Send'], json: {} }))) as GraphError;
      expect(err).to.be.instanceOf(GraphError);
      expect(err.details).to.deep.eq({ graph_code: 'serviceNotAvailable', graph_status: status });
      expect(t.requests).to.have.length(1);
      expect(slept).to.deep.eq([]);
    }
  });

  it('retries a POST answered 429, and a PUT or DELETE answered 503', async () => {
    for (const [method, status] of [['POST', 429], ['PUT', 503], ['DELETE', 504]] as const) {
      let n = 0;
      const t = new FakeGraphTransport().on(method, `${BASE}/x`, () => (++n === 1 ? { status, headers: { 'retry-after': '1' } } : { status: 204 }));
      expect((await client(t).c.send({ method, path: '/x', scopes: [] })).status).to.eq(204);
      expect(t.requests).to.have.length(2);
    }
  });

  it('sends once, whatever the method, when the transport throws, and passes the error on as it is', async () => {
    for (const thrown of [new GraphError(502, 'connectionFailed'), new GraphError(504, 'timeout'), new TypeError('a mistake in a transport')]) {
      for (const r of [{ method: 'GET' }, { method: 'POST', json: {} }, { method: 'PUT', body: new Uint8Array(1), once: true }, { method: 'PUT', body: new Uint8Array(1) }, { method: 'DELETE' }] as const) {
        const t = new FakeGraphTransport().on(r.method, `${BASE}/x`, () => thrown);
        const slept: number[] = [];
        const { tokens, c } = client(t, slept);
        expect(await rejection(c.send({ path: '/x', scopes: [], ...r })), r.method).to.eq(thrown);
        expect(t.requests, r.method).to.have.length(1);
        expect(slept).to.deep.eq([]);
        expect(tokens.forgotten).to.eq(0);
      }
    }
  });

  it('gives up as GraphThrottled after the attempts, and at once when Retry-After is over the cap', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 429, headers: { 'retry-after': '1' } }));
    const err = (await rejection(client(t).c.send({ method: 'GET', path: '/me', scopes: [] }))) as GraphThrottled;
    expect(err).to.be.instanceOf(GraphThrottled);
    expect(err.status).to.eq(503);
    expect(t.requests).to.have.length(3);
    const long = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 429, headers: { 'retry-after': '120' } }));
    const slept: number[] = [];
    const e2 = (await rejection(client(long, slept).c.send({ method: 'GET', path: '/me', scopes: [] }))) as GraphThrottled;
    expect(e2.details).to.deep.eq({ retry_after_seconds: 120 });
    expect(slept).to.deep.eq([]);
  });

  it('backs off exponentially without Retry-After', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 504 }));
    const slept: number[] = [];
    await rejection(client(t, slept).c.send({ method: 'GET', path: '/me', scopes: [] }));
    expect(slept).to.deep.eq([1000, 2000]);
  });

  it('backs off as without Retry-After when the header is neither whole seconds nor an HTTP date', async () => {
    for (const value of ['1.5', '-1', 'soon', '2020-01-01', '']) {
      const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 429, headers: { 'retry-after': value } }));
      const slept: number[] = [];
      await rejection(client(t, slept).c.send({ method: 'GET', path: '/me', scopes: [] }));
      expect(slept, value).to.deep.eq([1000, 2000]);
    }
    const date = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 429, headers: { 'retry-after': new Date(Date.now() + 600_000).toUTCString() } }));
    const err = (await rejection(client(date).c.send({ method: 'GET', path: '/me', scopes: [] }))) as GraphThrottled;
    expect(err.retryAfterSeconds).to.be.within(590, 600);
  });

  it('takes a 404 to a DELETE resent after 503 or 504 as done', async () => {
    for (const status of [503, 504]) {
      let n = 0;
      const t = new FakeGraphTransport().on('DELETE', `${BASE}/x`, () => ({ status: ++n === 1 ? status : 404 }));
      const res = await client(t).c.send({ method: 'DELETE', path: '/x', scopes: [] });
      expect(res.status).to.eq(204);
      expect(res.body).to.have.length(0);
    }
  });

  it('keeps a 404 as GraphNotFound for a first DELETE, one resent after 429, and a resent GET', async () => {
    for (const [method, first] of [['DELETE', 404], ['DELETE', 429], ['GET', 503]] as const) {
      let n = 0;
      const t = new FakeGraphTransport().on(method, `${BASE}/x`, () => ({ status: ++n === 1 ? first : 404 }));
      expect(await rejection(client(t).c.send({ method, path: '/x', scopes: [] }))).to.be.instanceOf(GraphNotFound);
    }
  });

  it('on 401 has the token forgotten, takes a fresh one and sends once more, any method', async () => {
    let n = 0;
    const t = new FakeGraphTransport().on('POST', `${BASE}/me/sendMail`, () => (++n === 1 ? { status: 401, json: { error: { code: 'InvalidAuthenticationToken', message: 'm' } } } : { status: 202 }));
    const { tokens, c } = client(t);
    expect((await c.send({ method: 'POST', path: '/me/sendMail', scopes: ['Mail.Send'], json: {} })).status).to.eq(202);
    expect(tokens.forgotten).to.eq(1);
    expect(t.requests.map((r) => r.headers.authorization)).to.deep.eq(['Bearer graph-token-0', 'Bearer graph-token-1']);
  });

  it('a second 401 is the refusal of the token source, and a 401 does not use up a retry attempt', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ status: 401 }));
    const { tokens, c } = client(t);
    expect(await rejection(c.send({ method: 'GET', path: '/me', scopes: ['User.Read'] }))).to.eq(tokens.refused);
    expect(t.requests).to.have.length(2);
    expect(tokens.forgotten).to.eq(1);
    let n = 0;
    const mixed = new FakeGraphTransport().on('GET', `${BASE}/me`, () => (++n === 1 ? { status: 401 } : n < 4 ? { status: 429, headers: { 'retry-after': '1' } } : { json: { ok: true } }));
    expect(await client(mixed).c.json({ method: 'GET', path: '/me', scopes: [] })).to.deep.eq({ ok: true });
  });

  it('leaves a 401 from a pre-authenticated URL alone', async () => {
    const t = new FakeGraphTransport().on('PUT', 'https://upload.example.sharepoint.com/session', () => ({ status: 401 }));
    const { tokens, c } = client(t);
    const err = (await rejection(c.send({ method: 'PUT', path: 'https://upload.example.sharepoint.com/session', scopes: [], auth: false, body: new Uint8Array([1]) }))) as GraphError;
    expect(err.details).to.deep.eq({ graph_code: 'unknown', graph_status: 401 });
    expect(tokens.forgotten).to.eq(0);
  });

  it('maps 404, 403 and other errors without copying Graph messages into the answer', async () => {
    const t = new FakeGraphTransport()
      .on('GET', `${BASE}/a`, () => ({ status: 404, json: { error: { code: 'itemNotFound', message: 'secret path /x' } } }))
      .on('GET', `${BASE}/b`, () => ({ status: 403, json: { error: { code: 'accessDenied', message: 'm' } } }))
      .on('GET', `${BASE}/c`, () => ({ status: 400, json: { error: { code: 'invalidRequest', message: 'm' } } }));
    const { c } = client(t);
    const nf = await rejection(c.send({ method: 'GET', path: '/a', scopes: [] }));
    expect(nf).to.be.instanceOf(GraphNotFound);
    expect(JSON.stringify(nf)).not.to.contain('secret');
    expect(((await rejection(c.send({ method: 'GET', path: '/b', scopes: [] }))) as GraphForbidden).details).to.deep.eq({ graph_code: 'accessDenied' });
    expect(((await rejection(c.send({ method: 'GET', path: '/c', scopes: [] }))) as GraphError).details).to.deep.eq({ graph_code: 'invalidRequest', graph_status: 400 });
  });

  it("does not take an error code of Graph for the transport's timeout or connectionFailed", async () => {
    for (const [status, code] of [[504, 'timeout'], [502, 'connectionFailed']] as const) {
      const t = new FakeGraphTransport().on('POST', `${BASE}/x`, () => ({ status, json: { error: { code, message: 'm' } } }));
      const err = (await rejection(client(t).c.send({ method: 'POST', path: '/x', scopes: [], json: {} }))) as GraphError;
      expect(err.message).to.eq('Microsoft Graph refused the request');
      expect(err.details).to.deep.eq({ graph_code: 'unknown', graph_status: status });
    }
  });

  it('sends no Authorization header when auth is false (upload session, copy monitor)', async () => {
    const t = new FakeGraphTransport().on('PUT', 'https://upload.example.sharepoint.com/session', () => ({ status: 202 }));
    await client(t).c.send({ method: 'PUT', path: 'https://upload.example.sharepoint.com/session', scopes: [], auth: false, body: new Uint8Array([1]) });
    expect(t.requests[0].headers.authorization).to.eq(undefined);
  });

  it('sends a token only to the Graph base', async () => {
    const { c } = client(new FakeGraphTransport());
    expect(await rejection(c.send({ method: 'GET', path: 'https://evil.example/v1.0/me', scopes: [] }))).to.have.property('name', 'InvalidArgument');
    expect(await rejection(c.send({ method: 'GET', path: 'https://graph.microsoft.com/beta/me', scopes: [] }))).to.have.property('name', 'InvalidArgument');
  });

  it('checks the parsed URL, not how the path is written, before it sends a token', async () => {
    const t = new FakeGraphTransport();
    const { tokens, c } = client(t);
    for (const path of ['http://evil.example/v1.0/me', 'HTTPS://evil.example/v1.0/me', '//evil.example/v1.0/me', '../beta/me', '/../beta/me']) {
      expect(await rejection(c.send({ method: 'GET', path, scopes: [] }))).to.have.property('name', 'InvalidArgument');
    }
    expect(tokens.asked).to.deep.eq([]);
    expect(t.requests).to.deep.eq([]);
  });

  it('refuses a URL that carries credentials', async () => {
    const t = new FakeGraphTransport();
    const { c } = client(t);
    const own = 'https://u:p@graph.microsoft.com/v1.0/me/x';
    for (const r of [{ path: own }, { path: 'https://u@upload.example.sharepoint.com/session', auth: false }]) {
      const err = await rejection(c.send({ method: 'GET', scopes: [], ...r }));
      expect(err).to.have.property('name', 'InvalidArgument');
      expect(String(err)).not.to.contain('u:p');
    }
    expect(() => c.nextLink(own, '/me/x')).to.throw('not a page of this collection');
    expect(t.requests).to.deep.eq([]);
  });

  it('does not quote a body that is not JSON in the error', async () => {
    const t = new FakeGraphTransport().on('GET', `${BASE}/me`, () => ({ body: Buffer.from('<html>secret page</html>') }));
    const err = await rejection(client(t).c.json({ method: 'GET', path: '/me', scopes: [] }));
    expect(err).to.have.property('name', 'UnexpectedServerError');
    expect(String(err)).not.to.contain('secret');
  });

  it('accepts a next link only for the collection the caller lists', () => {
    const { c } = client(new FakeGraphTransport());
    const own = '/me/drive/root/children';
    expect(c.nextLink(`${BASE}/me/drive/root/children?$skiptoken=abc`, own)).to.eq(`${BASE}/me/drive/root/children?$skiptoken=abc`);
    expect(c.nextLink(`${BASE}/drives/b%21x/items/1/children?$skiptoken=a`, '/drives/b!x/items/1/children')).to.contain('$skiptoken=a');
    expect(() => c.nextLink(`${BASE}/me/calendarView?startDateTime=2026-01-01T00:00:00Z`, own)).to.throw('not a page of this collection');
    expect(() => c.nextLink(`${BASE}/me/drive/root/children/../../../messages`, own)).to.throw('not a page of this collection');
    expect(() => c.nextLink(`${BASE}/me/drive/root%2Fchildren`, own)).to.throw('not a page of this collection');
    expect(() => c.nextLink('https://graph.microsoft.com.evil.example/v1.0/me/drive/root/children', own)).to.throw('not a page of this collection');
    expect(() => c.nextLink('https://graph.microsoft.com/beta/me/drive/root/children', own)).to.throw('not a page of this collection');
    expect(() => c.nextLink('no url', own)).to.throw('not a URL');
  });

  it('passes the size cap and the timeout to the transport and refuses a larger request body', async () => {
    const t = new FakeGraphTransport().on('PUT', `${BASE}/me/drive/root:/a.bin:/content`, () => ({ status: 201, json: { id: 1 } })).on('GET', `${BASE}/big`, () => ({ body: new Uint8Array(9) }));
    const { c } = client(t, [], 8);
    expect(c.maxBytes).to.eq(8);
    await c.send({ method: 'PUT', path: '/me/drive/root:/a.bin:/content', scopes: [], body: new Uint8Array(8) });
    expect(t.requests[0].maxBytes).to.eq(8);
    expect(t.requests[0].timeoutMs).to.eq(60000);
    expect(await rejection(c.send({ method: 'PUT', path: '/me/drive/root:/a.bin:/content', scopes: [], body: new Uint8Array(9) }))).to.be.instanceOf(GraphTooLarge);
    expect(t.requests).to.have.length(1);
    expect(await rejection(c.send({ method: 'GET', path: '/big', scopes: [] }))).to.be.instanceOf(GraphTooLarge);
  });
});

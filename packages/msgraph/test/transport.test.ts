import { expect } from 'chai';
import 'mocha';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Server as TcpServer } from 'node:net';
import { inspect } from 'node:util';
import { gzipSync } from 'node:zlib';

import { FetchGraphTransport, GraphClient, GraphError, GraphTooLarge } from '../src/index.js';
import { FakeGraphTokenSource, FakeGraphTransport } from '../src/testing/index.js';

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

async function hostOf(server: TcpServer): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the test server has no port');
  return `127.0.0.1:${address.port}`;
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  return { server, url: `http://${await hostOf(server)}` };
}

describe('msgraph: FetchGraphTransport', () => {
  const t = new FetchGraphTransport();
  const seen: (string | undefined)[] = [];
  let graph: { server: Server; url: string };
  let storage: { server: Server; url: string };

  before(async () => {
    storage = await listen((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(200).end('file');
    });
    graph = await listen((req, res) => {
      if (req.url === '/json') res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': 'r1' }).end('{"ok":true}');
      else if (req.url === '/declared') res.writeHead(200, { 'content-length': '64' }).end(Buffer.alloc(64));
      else if (req.url === '/chunked') {
        res.writeHead(200);
        res.write(Buffer.alloc(40));
        res.end(Buffer.alloc(40));
      } else if (req.url === '/content') res.writeHead(302, { location: `${storage.url}/blob` }).end();
      else if (req.url === '/stall') {
        res.writeHead(200, { 'content-length': '100' });
        res.write(Buffer.alloc(10));
      } else if (req.url === '/gzip') {
        const zipped = gzipSync(Buffer.alloc(1000));
        res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': String(zipped.byteLength) }).end(zipped);
      } else if (req.url === '/echo') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => res.writeHead(200).end(Buffer.concat(chunks)));
      }
      // '/silent' is never answered.
    });
  });

  after(() => {
    for (const s of [graph.server, storage.server]) {
      s.closeAllConnections();
      s.close();
    }
  });

  it('answers the status, lower-case header names and the body', async () => {
    const res = await t.send({ method: 'GET', url: `${graph.url}/json`, headers: {} });
    expect(res.status).to.eq(200);
    expect(res.headers['x-request-id']).to.eq('r1');
    expect(Buffer.from(res.body).toString('utf8')).to.eq('{"ok":true}');
  });

  it('refuses an answer whose declared length is over the cap', async () => {
    const err = (await rejection(t.send({ method: 'GET', url: `${graph.url}/declared`, headers: {}, maxBytes: 32 }))) as GraphTooLarge;
    expect(err).to.be.instanceOf(GraphTooLarge);
    expect(err.status).to.eq(413);
    expect(err.details).to.deep.eq({ max_bytes: 32 });
    expect((await t.send({ method: 'GET', url: `${graph.url}/declared`, headers: {}, maxBytes: 64 })).body.byteLength).to.eq(64);
  });

  it('refuses a body without a declared length once it grows over the cap', async () => {
    expect(await rejection(t.send({ method: 'GET', url: `${graph.url}/chunked`, headers: {}, maxBytes: 64 }))).to.be.instanceOf(GraphTooLarge);
  });

  it('reports a timeout as GraphError 504', async () => {
    const err = (await rejection(t.send({ method: 'GET', url: `${graph.url}/silent`, headers: {}, timeoutMs: 50 }))) as GraphError;
    expect(err).to.be.instanceOf(GraphError);
    expect(err.details).to.deep.eq({ graph_code: 'timeout', graph_status: 504 });
    expect(err.message).to.eq('Microsoft 365 did not answer in time');
  });

  it('reports a timeout while the body is arriving as GraphError 504', async () => {
    const err = (await rejection(t.send({ method: 'GET', url: `${graph.url}/stall`, headers: {}, timeoutMs: 200 }))) as GraphError;
    expect(err).to.be.instanceOf(GraphError);
    expect(err.details).to.deep.eq({ graph_code: 'timeout', graph_status: 504 });
  });

  it('refuses a compressed answer that is under the cap on the wire and over it once decoded', async () => {
    const err = (await rejection(t.send({ method: 'GET', url: `${graph.url}/gzip`, headers: {}, maxBytes: 500 }))) as GraphTooLarge;
    expect(err).to.be.instanceOf(GraphTooLarge);
    expect(err.details).to.deep.eq({ max_bytes: 500 });
    expect((await t.send({ method: 'GET', url: `${graph.url}/gzip`, headers: {}, maxBytes: 1000 })).body.byteLength).to.eq(1000);
  });

  it('answers a redirect itself when the request says manual', async () => {
    const before = seen.length;
    const res = await t.send({ method: 'GET', url: `${graph.url}/content`, headers: {}, redirect: 'manual' });
    expect(res.status).to.eq(302);
    expect(seen).to.have.length(before);
  });

  it('sends exactly the bytes of a byte body that is a view into a larger buffer', async () => {
    const body = Buffer.from('xxpayloadxx').subarray(2, 9);
    const res = await t.send({ method: 'PUT', url: `${graph.url}/echo`, headers: {}, body });
    expect(Buffer.from(res.body).toString('utf8')).to.eq('payload');
  });

  it('does not carry Authorization across a redirect to another origin', async () => {
    const res = await t.send({ method: 'GET', url: `${graph.url}/content`, headers: { authorization: 'Bearer graph-token' } });
    expect(Buffer.from(res.body).toString('utf8')).to.eq('file');
    expect(seen).to.deep.eq([undefined]);
  });
});

describe('msgraph: FetchGraphTransport over a broken connection', () => {
  const t = new FetchGraphTransport();
  const SECRET = '?sig=secret';
  let hits: string[] = [];
  let http: { server: Server; url: string };
  let tcp: TcpServer;
  let malformed: string;
  let closed: string;

  before(async () => {
    http = await listen((req, res) => {
      hits.push(String(req.method));
      if (req.url?.startsWith('/closed')) req.socket.destroy();
      else if (req.url?.startsWith('/reset')) req.socket.resetAndDestroy();
      else if (req.url?.startsWith('/body')) {
        if (!req.url.startsWith('/body-chunked')) res.setHeader('content-length', '100');
        res.writeHead(200);
        res.write(Buffer.alloc(10), () => setTimeout(() => req.socket.destroy(), 20));
      } else res.writeHead(204).end();
    });
    tcp = createTcpServer((socket) => {
      socket.on('error', () => undefined).on('data', (head: Buffer) => {
        const chunked = head.toString('latin1').startsWith('GET /chunk-size');
        socket.end(`${chunked ? 'HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\nzz' : 'not HTTP'}\r\n{"access_token":"secret"}\r\n\r\n`);
      });
    });
    malformed = `http://${await hostOf(tcp)}`;
    const gone = createTcpServer();
    closed = `http://${await hostOf(gone)}`;
    await new Promise((resolve) => gone.close(resolve));
  });

  beforeEach(() => {
    hits = [];
  });

  after(() => {
    http.server.closeAllConnections();
    http.server.close();
    tcp.close();
  });

  const broken: [string, () => string][] = [
    ['a refused connection', () => `${closed}/up`],
    ['a failed TLS handshake', () => `${http.url.replace('http:', 'https:')}/up`],
    ['a connection closed before the answer', () => `${http.url}/closed`],
    ['a connection reset before the answer', () => `${http.url}/reset`],
    ['a connection that does not speak HTTP', () => `${malformed}/up`],
    ['an answer with a malformed chunk', () => `${malformed}/chunk-size`],
    ['a connection that breaks in a body of known length', () => `${http.url}/body`],
    ['a connection that breaks in a chunked body', () => `${http.url}/body-chunked`],
  ];
  for (const [what, url] of broken) {
    it(`reports ${what} as GraphError connectionFailed with a cause of name and code only`, async () => {
      const err = (await rejection(t.send({ method: 'GET', url: url() + SECRET, headers: {} }))) as GraphError;
      expect(err).to.be.instanceOf(GraphError);
      expect(err.status).to.eq(502);
      expect(err.details).to.deep.eq({ graph_code: 'connectionFailed', graph_status: 502 });
      expect(err.message).to.eq('the connection to Microsoft 365 failed');
      const cause = err.cause as Error & { code?: string };
      expect(cause).to.be.instanceOf(Error);
      expect(cause.code ?? cause.name).to.match(/^(E[A-Z]+|UND_ERR_SOCKET|ERR_SSL_[A-Z_]+|HTTPParserError|HPE_[A-Z_]+)$/);
      expect(Object.getOwnPropertyNames(cause).filter((p) => !['name', 'code', 'message', 'stack'].includes(p))).to.deep.eq([]);
      expect(JSON.stringify(err)).not.to.match(/127\.0\.0\.1|cause|secret/);
      expect(inspect(err, { depth: 9, showHidden: true })).not.to.match(/127\.0\.0\.1|secret/);
    });
  }

  it('says that Graph refused only when Graph answered', () => {
    expect(new GraphError(400, 'invalidRequest').message).to.eq('Microsoft Graph refused the request');
    expect(new GraphError(400, 'constructor').message).to.eq('Microsoft Graph refused the request');
  });

  it('keeps a mistake of the caller a TypeError that names its kind and quotes neither header nor URL', async () => {
    const url = `${http.url}/ok${SECRET}`;
    const HEADER = 'msgraph: a request header is invalid';
    const mistakes = [
      [{ url, headers: { authorization: 'Bearer secret\nx' } }, HEADER],
      [{ url, headers: { authorization: 'Bearer secret\u0142' } }, HEADER],
      [{ url, headers: { 'content-length': '5' }, method: 'PUT', body: 'abc' }, 'msgraph: fetch refused the request (UND_ERR_REQ_CONTENT_LENGTH_MISMATCH)'],
      [{ url, headers: { 'transfer-encoding': 'gzip' } }, 'msgraph: fetch refused the request (UND_ERR_INVALID_ARG)'],
      [{ url, headers: { expect: '100-continue' } }, 'msgraph: fetch refused the request (UND_ERR_NOT_SUPPORTED)'],
      [{ url: `no url${SECRET}`, headers: {} }, 'msgraph: fetch refused the request (ERR_INVALID_URL)'],
      [{ url: `http://user:secret@${new URL(url).host}/ok`, headers: {} }, 'msgraph: fetch refused the request'],
      [{ url: `foo://graph.example/me${SECRET}`, headers: {} }, 'msgraph: fetch refused the request'],
    ] as const;
    for (const [r, message] of mistakes) {
      const err = await rejection(t.send({ method: 'GET', ...r }));
      expect(err, message).to.be.instanceOf(TypeError).and.have.property('message', message);
      expect(inspect(err, { depth: 9, showHidden: true })).not.to.contain('secret');
    }
    expect(hits).to.deep.eq([]);
  });

  it('a request of the client reaches the server once, whatever the method', async () => {
    const c = new GraphClient({ transport: t, tokens: new FakeGraphTokenSource(), baseUrl: http.url, sleep: async () => undefined });
    for (const path of ['/closed', '/body']) {
      for (const r of [{ method: 'GET' }, { method: 'POST', json: {} }, { method: 'PUT', body: new Uint8Array(1), once: true }] as const) {
        hits = [];
        const err = (await rejection(c.send({ path, scopes: [], ...r }))) as GraphError;
        expect(err.details, r.method).to.deep.eq({ graph_code: 'connectionFailed', graph_status: 502 });
        expect(hits).to.deep.eq([r.method]);
      }
    }
  });
});

describe('msgraph: FakeGraphTransport', () => {
  it('applies the cap of the request, as the real transport does', async () => {
    const fake = new FakeGraphTransport().on('GET', 'https://graph.microsoft.com/v1.0/big', () => ({ body: new Uint8Array(10) }));
    expect(await rejection(fake.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/big', headers: {}, maxBytes: 9 }))).to.be.instanceOf(GraphTooLarge);
    expect((await fake.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/big', headers: {}, maxBytes: 10 })).body.byteLength).to.eq(10);
  });
});

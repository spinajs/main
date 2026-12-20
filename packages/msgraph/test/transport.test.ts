import { expect } from 'chai';
import 'mocha';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';

import { FetchGraphTransport, GraphError, GraphTooLarge } from '../src/index.js';
import { FakeGraphTransport } from '../src/testing/index.js';

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the test server has no port');
  return { server, url: `http://127.0.0.1:${address.port}` };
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

describe('msgraph: FakeGraphTransport', () => {
  it('applies the cap of the request, as the real transport does', async () => {
    const fake = new FakeGraphTransport().on('GET', 'https://graph.microsoft.com/v1.0/big', () => ({ body: new Uint8Array(10) }));
    expect(await rejection(fake.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/big', headers: {}, maxBytes: 9 }))).to.be.instanceOf(GraphTooLarge);
    expect((await fake.send({ method: 'GET', url: 'https://graph.microsoft.com/v1.0/big', headers: {}, maxBytes: 10 })).body.byteLength).to.eq(10);
  });
});

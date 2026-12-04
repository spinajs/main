import 'mocha';
import { expect } from 'chai';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createTransport } from '../src/transport.js';

function serve(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/i/v0/e/` }));
  });
}

describe('usage transport', () => {
  let server: Server | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
  });

  it('posts the JSON body and answers true on 2xx', async () => {
    let received = '';
    let contentType: string | undefined;
    const s = await serve((req, res) => {
      contentType = req.headers['content-type'];
      req.on('data', (chunk: Buffer) => (received += chunk.toString()));
      req.on('end', () => res.writeHead(200).end('{}'));
    });
    server = s.server;
    expect(await createTransport()(s.url, '{"a":1}')).to.equal(true);
    expect(received).to.equal('{"a":1}');
    expect(contentType).to.equal('application/json');
  });

  it('answers false on a 5xx', async () => {
    const s = await serve((_req, res) => res.writeHead(500).end());
    server = s.server;
    expect(await createTransport()(s.url, '{}')).to.equal(false);
  });

  it('answers false when nothing listens', async () => {
    const s = await serve((_req, res) => res.end());
    const url = s.url;
    await new Promise((resolve) => s.server.close(resolve));
    expect(await createTransport()(url, '{}')).to.equal(false);
  });

  it('answers false when the server does not reply in time', async () => {
    const s = await serve(() => undefined);
    server = s.server;
    expect(await createTransport(100)(s.url, '{}')).to.equal(false);
  });
});

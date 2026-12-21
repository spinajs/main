import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Server } from 'node:net';

import { FetchOidcHttpClient } from '../../src/http/client.js';
import type { OidcHttpResponse } from '../../src/http/client.js';
import type { FakeIdp } from './fake-idp.js';

/** FetchOidcHttpClient with every request of the https provider sent to `target` on 127.0.0.1. */
export class LoopbackOidcHttpClient extends FetchOidcHttpClient {
  constructor(protected readonly target: string) {
    super(true);
  }

  protected async send(url: string, init: RequestInit): Promise<OidcHttpResponse> {
    const { pathname, search } = new URL(url);
    return super.send(`${this.target}${pathname}${search}`, init);
  }
}

export async function originOf(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the test server has no port');
  return `http://127.0.0.1:${address.port}`;
}

/** An origin on 127.0.0.1 where nobody listens. */
export async function closedOrigin(): Promise<string> {
  const server = createTcpServer();
  const origin = await originOf(server);
  await new Promise((resolve) => server.close(resolve));
  return origin;
}

async function textOf(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** `idp` behind a real server; a request to a URL in `resets` gets its connection reset. */
export async function serveIdp(idp: FakeIdp): Promise<{ http: LoopbackOidcHttpClient; resets: Set<string>; close: () => void }> {
  const resets = new Set<string>();
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', idp.issuer).toString();
    if (resets.has(url)) {
      req.socket.resetAndDestroy();
      return;
    }
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
    void textOf(req)
      .then((body) => (req.method === 'POST' ? idp.postForm(url, Object.fromEntries(new URLSearchParams(body)), headers) : idp.getJson(url, headers)))
      .then(({ status, json }) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(json)));
  });
  const http = new LoopbackOidcHttpClient(await originOf(server));
  return {
    http,
    resets,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

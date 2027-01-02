import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect } from 'chai';
import * as sinon from 'sinon';
import { InvalidArgument } from '@spinajs/exceptions';

import { postSignedWebhook, webhookOrigin } from '../src/crypto/index.js';

const SECRET = 's3cret';

describe('postSignedWebhook', () => {
  const servers: http.Server[] = [];

  async function receiver(respond: http.RequestListener) {
    const hits: { method?: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => (body += chunk));
      req.on('end', () => {
        hits.push({ method: req.method, headers: req.headers, body });
        respond(req, res);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`, hits };
  }

  afterEach(async () => {
    sinon.restore();
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('sends the body as JSON with a signature that does not change between releases', async () => {
    sinon.useFakeTimers({ now: 1_760_000_000_999, toFake: ['Date'] });
    const { url, hits } = await receiver((_req, res) => void res.writeHead(204).end());

    expect(await postSignedWebhook({ url, secret: SECRET, timeoutMs: 2000 }, '{"a":"é"}')).to.deep.eq({ ok: true, status: 204 });

    expect(hits).to.have.length(1);
    expect(hits[0]).to.deep.include({ method: 'POST', body: '{"a":"é"}' });
    expect(hits[0].headers).to.include({ 'content-type': 'application/json', 'spinajs-signature': 't=1760000000,v1=1015ab1fb787d8030df7ad1623a25aba54b0727bbd7a606e6b175dd7c4aebd04' });
  });

  it('answers the status of a redirect and does not follow it', async () => {
    const elsewhere = await receiver((_req, res) => void res.writeHead(204).end());
    const { url } = await receiver((_req, res) => void res.writeHead(307, { location: elsewhere.url }).end());

    expect(await postSignedWebhook({ url, secret: SECRET, timeoutMs: 2000 }, '{}')).to.deep.eq({ ok: false, status: 307 });
    expect(elsewhere.hits).to.have.length(0);
  });

  it('throws when the receiver does not answer within timeoutMs', async () => {
    const { url } = await receiver(() => undefined);

    const error = await postSignedWebhook({ url, secret: SECRET, timeoutMs: 50 }, '{}').catch((err: unknown) => err);

    expect(error).to.have.property('name', 'TimeoutError');
  });

  it('cancels the body of the answer', async () => {
    const response = new Response('a long answer', { status: 500 });
    const cancel = sinon.spy(response.body!, 'cancel');
    sinon.stub(globalThis, 'fetch').resolves(response);

    expect(await postSignedWebhook({ url: 'https://hooks.example.com', secret: SECRET, timeoutMs: 2000 }, '{}')).to.deep.eq({ ok: false, status: 500 });
    expect(cancel.callCount).to.eq(1);
  });

  it('sends nothing without a secret', async () => {
    const { url, hits } = await receiver((_req, res) => void res.writeHead(204).end());

    const error = await postSignedWebhook({ url, secret: '', timeoutMs: 2000 }, '{}').catch((err: unknown) => err);

    expect(error).to.be.instanceOf(InvalidArgument);
    expect(hits).to.have.length(0);
  });
});

describe('webhookOrigin', () => {
  it('leaves out credentials, path and query', () => {
    expect(webhookOrigin('https://user:pass@hooks.example.com:8443/T0KEN?key=abc#x')).to.eq('https://hooks.example.com:8443');
  });

  it('does not repeat a text that is no URL', () => {
    expect(webhookOrigin('hooks.example.com/T0KEN')).to.eq('invalid-url');
  });
});

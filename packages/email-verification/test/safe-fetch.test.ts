import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import { ResponseTooLarge, SafeFetch } from '../src/safe-fetch.js';
import { credentialUrl, dnsTripwire, errorText, leakedRuns, stubFetch, text } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const rejection = (work: Promise<unknown>) =>
  work.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as Error,
  );

describe('SafeFetch', () => {
  const http = new SafeFetch();
  let stub: ReturnType<typeof stubFetch> | undefined;
  afterEach(() => stub?.restore());

  it('refuses a URL that is not https without fetching', async () => {
    stub = stubFetch(() => text(200, 'x'));
    const err = await rejection(http.get('http://example.com/x?key=SECRET', { timeoutMs: 100, maxBytes: 10 }));
    expect(err.message).to.contain('only https').and.not.contain('SECRET');
    expect(stub.calls).to.have.length(0);
  });

  const userinfo = [
    { label: 'a user name and a password', parts: { user: true, password: true } },
    { label: 'only a user name', parts: { user: true } },
    { label: 'only a password', parts: { password: true } },
    { label: 'user info after an upper-case scheme', parts: { user: true, password: true }, scheme: 'HTTPS://' },
    { label: 'user info after backslashes', parts: { user: true, password: true }, scheme: 'https:\\\\' },
  ];
  for (const { label, parts, scheme } of userinfo) {
    it(`refuses a URL with ${label} without fetching or quoting it`, async () => {
      const { url, secrets } = credentialUrl(parts, scheme);
      stub = stubFetch(() => text(200, 'x'));
      const dnsCalls = dnsTripwire();
      let err: Error;
      try {
        err = await rejection(http.get(url, { timeoutMs: 100, maxBytes: 10 }));
      } finally {
        dnsCalls.restore();
      }
      expect(err).to.be.instanceOf(InvalidArgument);
      expect(err.message).to.eq('URLs with a user name or password are not fetched');
      expect(leakedRuns(errorText(err), secrets)).to.deep.eq([]);
      expect(stub.calls).to.have.length(0);
      expect(dnsCalls.calls).to.deep.eq([]);
    });
  }

  it('fetches a URL with an @ outside the user info', async () => {
    stub = stubFetch(() => text(200, 'x'));
    const dnsCalls = dnsTripwire();
    try {
      for (const url of ['https://lists.example/a@b/c', 'https://lists.example/x?who=a:b@c', 'https://lists.example/x#a:b@c']) {
        await http.get(url, { timeoutMs: 100, maxBytes: 10 });
      }
    } finally {
      dnsCalls.restore();
    }
    expect(stub.calls).to.have.length(3);
    expect(dnsCalls.calls).to.deep.eq([]);
  });

  it('sends manual redirects, the headers and a timeout signal', async () => {
    stub = stubFetch(() => text(200, 'ok'));
    const res = await http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10, headers: { accept: 'text/plain' } });
    expect(res.status).to.eq(200);
    expect(res.body).to.eq('ok');
    expect(stub.calls[0].init.redirect).to.eq('manual');
    expect(stub.calls[0].init.headers).to.deep.eq({ accept: 'text/plain' });
    expect(stub.calls[0].init.signal).to.be.instanceOf(AbortSignal);
  });

  it('returns a redirect as is', async () => {
    stub = stubFetch(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }));
    expect((await http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10 })).status).to.eq(302);
    expect(stub.calls).to.have.length(1);
  });

  it('throws ResponseTooLarge past maxBytes', async () => {
    stub = stubFetch(() => text(200, 'x'.repeat(11)));
    const err = await rejection(http.get('https://example.com/x?key=SECRET', { timeoutMs: 100, maxBytes: 10 }));
    expect(err).to.be.instanceOf(ResponseTooLarge);
    expect(err.message).to.not.contain('SECRET');
  });

  it('refuses a malformed URL without leaking it', async () => {
    stub = stubFetch(() => text(200, 'x'));
    const err = await rejection(http.get('https://exa mple.com/x?key=SECRET', { timeoutMs: 100, maxBytes: 10 }));
    expect(err).to.be.instanceOf(InvalidArgument);
    expect(err.message).to.not.contain('SECRET');
    expect(JSON.stringify(err)).to.not.contain('SECRET');
    expect(stub.calls).to.have.length(0);
  });

  it('refuses an invalid header value without leaking it', async () => {
    const err = await rejection(http.get('https://example.invalid/x', { timeoutMs: 1000, maxBytes: 10, headers: { 'x-key': 'SECRET\nx' } }));
    expect(err).to.be.instanceOf(InvalidArgument);
    expect(err.message).to.not.contain('SECRET');
    expect(JSON.stringify(err)).to.not.contain('SECRET');
  });

  it('accepts a body of exactly maxBytes', async () => {
    stub = stubFetch(() => text(200, 'x'.repeat(10)));
    expect((await http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10 })).body).to.have.length(10);
  });

  it('rejects a multi-chunk body crossing the cap and cancels the stream', async () => {
    let cancelled = false;
    let i = 0;
    stub = stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              if (i++ < 5) c.enqueue(new TextEncoder().encode('xxxx'));
              else c.close();
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    );
    await expect(http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10 })).to.be.rejectedWith(ResponseTooLarge);
    expect(cancelled).to.eq(true);
  });

  it('keeps ResponseTooLarge when cancel rejects', async () => {
    stub = stubFetch(
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(new TextEncoder().encode('x'.repeat(11)));
            },
            cancel() {
              throw new Error('cancel failed');
            },
          }),
        ),
    );
    await expect(http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10 })).to.be.rejectedWith(ResponseTooLarge);
  });

  it('reads a response without a body as an empty string', async () => {
    stub = stubFetch(() => new Response(null, { status: 204 }));
    expect((await http.get('https://example.com/x', { timeoutMs: 100, maxBytes: 10 })).body).to.eq('');
  });

  it('decodes a multi-byte character split across chunks and counts bytes, not characters', async () => {
    const bytes = new TextEncoder().encode('zażółć');
    const chunked = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(bytes.slice(0, 3));
            c.enqueue(bytes.slice(3));
            c.close();
          },
        }),
      );
    stub = stubFetch(chunked);
    expect((await http.get('https://example.com/x', { timeoutMs: 100, maxBytes: bytes.byteLength })).body).to.eq('zażółć');
    await expect(http.get('https://example.com/x', { timeoutMs: 100, maxBytes: bytes.byteLength - 1 })).to.be.rejectedWith(ResponseTooLarge, `response is larger than ${bytes.byteLength - 1} bytes`);
  });

  it('aborts after timeoutMs', async () => {
    stub = stubFetch((_, init) => new Promise<Response>((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error))));
    await expect(http.get('https://example.com/x', { timeoutMs: 20, maxBytes: 10 })).to.be.rejected.and.eventually.have.property('name', 'TimeoutError');
  });
});

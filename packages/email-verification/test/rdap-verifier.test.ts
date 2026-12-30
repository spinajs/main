import { mock } from 'node:test';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { SafeFetch } from '../src/safe-fetch.js';
import { RdapVerifier } from '../src/verifiers/rdap.js';
import { boot, errorText, json, shutdown, stubFetch, text } from './support.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const BOOTSTRAP = { services: [[['com'], ['https://rdap.example/com/v1/']], [['uk'], ['http://insecure.example/', 'https://rdap.example/uk']]] };
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const registered = (days: number) => json(200, { events: [{ eventAction: 'registration', eventDate: daysAgo(days) }] });

const verifier = (rdap: Record<string, unknown> = {}) => boot(RdapVerifier, { rdap }, [SafeFetch]);

describe('RdapVerifier', () => {
  let stub: ReturnType<typeof stubFetch> | undefined;
  afterEach(async () => {
    mock.timers.reset();
    stub?.restore();
    await shutdown();
  });

  const serve = (routes: Record<string, () => Response>) =>
    (stub = stubFetch((url) => (url === BOOTSTRAP_URL ? json(200, BOOTSTRAP) : (routes[url]?.() ?? text(404, '')))));

  it('refuses a domain registered fewer than minAgeDays ago', async () => {
    serve({ 'https://rdap.example/com/v1/domain/new.com': () => registered(2) });
    const v = await verifier();
    const got = await v.verify('new.com');
    expect(got).to.deep.eq({ result: 'refuse', reason: 'domain_too_new' });
    expect(v.ttlFor(got)).to.eq(3600);
  });

  it('answers a long-cached unknown for an old domain', async () => {
    serve({ 'https://rdap.example/com/v1/domain/old.com': () => registered(400) });
    const v = await verifier();
    const got = await v.verify('old.com');
    expect(got).to.deep.eq({ result: 'unknown', reason: 'registered' });
    expect(v.ttlFor(got)).to.eq(2592000);
  });

  it('walks up past 404s', async () => {
    serve({ 'https://rdap.example/com/v1/domain/old.com': () => registered(400) });
    expect((await (await verifier()).verify('mail.old.com')).reason).to.eq('registered');
    expect(stub!.calls.map((c) => c.url)).to.deep.eq([BOOTSTRAP_URL, 'https://rdap.example/com/v1/domain/mail.old.com', 'https://rdap.example/com/v1/domain/old.com']);
  });

  it('asks the first https server of the TLD, from the full domain up, stopping before the TLD', async () => {
    serve({});
    await (await verifier()).verify('a.foo.co.uk');
    expect(stub!.calls.map((c) => c.url)).to.deep.eq([BOOTSTRAP_URL, ...['a.foo.co.uk', 'foo.co.uk', 'co.uk'].map((d) => `https://rdap.example/uk/domain/${d}`)]);
  });

  it('refuses a bootstrap that is not JSON without quoting it', async () => {
    stub = stubFetch(() => text(200, '<html>secret'));
    const err: Error = await (await verifier()).verify('x.com').then(() => expect.fail('verify() resolved'), (e: Error) => e);
    expect(err.message).to.eq('invalid RDAP bootstrap');
    expect(errorText(err)).to.not.include('secret');
  });

  for (const body of ['{"events":[]}', '{}', 'not json']) {
    it(`answers unknown for an RDAP answer without a registration event: ${body}`, async () => {
      serve({ 'https://rdap.example/com/v1/domain/odd.com': () => text(200, body) });
      expect(await (await verifier()).verify('odd.com')).to.deep.eq({ result: 'unknown' });
    });
  }

  it('never refuses on 404', async () => {
    serve({});
    const v = await verifier();
    const got = await v.verify('nowhere.com');
    expect(got).to.deep.eq({ result: 'unknown' });
    expect(v.ttlFor(got)).to.eq(0);
  });

  it('caches a rate limit for rateLimitedTtlSeconds', async () => {
    serve({ 'https://rdap.example/com/v1/domain/busy.com': () => text(429, '') });
    const v = await verifier();
    const got = await v.verify('busy.com');
    expect(got).to.deep.eq({ result: 'unknown', reason: 'rate_limited' });
    expect(v.ttlFor(got)).to.eq(3600);
  });

  it('answers unknown when no server covers the TLD', async () => {
    serve({});
    expect(await (await verifier()).verify('x.zz')).to.deep.eq({ result: 'unknown' });
    expect(stub!.calls).to.have.length(1);
  });

  it('stops after maxLookups requests', async () => {
    serve({});
    await (await verifier({ maxLookups: 2 })).verify('a.b.c.foo.com');
    expect(stub!.calls).to.have.length(3);
  });

  it('loads the bootstrap once', async () => {
    serve({});
    const v = await verifier();
    await v.verify('one.com');
    await v.verify('two.com');
    expect(stub!.calls.filter((c) => c.url === BOOTSTRAP_URL)).to.have.length(1);
  });

  const bootstrapCalls = () => stub!.calls.filter((c) => c.url === BOOTSTRAP_URL).length;
  const nextDay = () => mock.timers.enable({ apis: ['Date'], now: Date.now() + 86_400_000 });

  it('keeps the last bootstrap when a refresh fails', async () => {
    serve({ 'https://rdap.example/com/v1/domain/old.com': () => registered(400) });
    const v = await verifier();
    await v.verify('old.com');
    nextDay();
    stub!.restore();
    stub = stubFetch((url) => (url === BOOTSTRAP_URL ? text(500, '') : registered(400)));
    expect((await v.verify('old.com')).reason).to.eq('registered');
    expect(bootstrapCalls()).to.eq(1);
  });

  it('does not retry a failed refresh within the backoff', async () => {
    serve({ 'https://rdap.example/com/v1/domain/old.com': () => registered(400) });
    const v = await verifier();
    await v.verify('old.com');
    nextDay();
    stub!.restore();
    stub = stubFetch((url) => (url === BOOTSTRAP_URL ? text(500, '') : registered(400)));
    await v.verify('old.com');
    await v.verify('old.com');
    expect(bootstrapCalls()).to.eq(1);
  });

  it('loads the bootstrap again after a day, and after the backoff of a failed refresh', async () => {
    serve({});
    const v = await verifier();
    await v.verify('one.com');
    nextDay();
    await v.verify('one.com');
    expect(bootstrapCalls()).to.eq(2);

    mock.timers.tick(86_400_000);
    stub!.restore();
    stub = stubFetch(() => text(500, ''));
    await v.verify('one.com');
    mock.timers.tick(5 * 60_000);
    await v.verify('one.com');
    expect(bootstrapCalls()).to.eq(2);
  });

  it('throws when the first bootstrap load fails', async () => {
    stub = stubFetch(() => text(500, ''));
    await expect((await verifier()).verify('x.com')).to.be.rejected;
  });

  it('does not retry a failed first load within the backoff', async () => {
    stub = stubFetch(() => text(500, ''));
    const v = await verifier();
    await expect(v.verify('x.com')).to.be.rejected;
    await expect(v.verify('x.com')).to.be.rejectedWith('RDAP bootstrap unavailable');
    expect(bootstrapCalls()).to.eq(1);
  });

  it('shares one bootstrap request between concurrent verifies', async () => {
    serve({});
    const v = await verifier();
    await Promise.all([v.verify('one.com'), v.verify('two.com')]);
    expect(bootstrapCalls()).to.eq(1);
  });

  it('does not replace a good bootstrap with an empty one', async () => {
    serve({ 'https://rdap.example/com/v1/domain/old.com': () => registered(400) });
    const v = await verifier();
    await v.verify('old.com');
    nextDay();
    stub!.restore();
    stub = stubFetch((url) => (url === BOOTSTRAP_URL ? json(200, { services: [] }) : registered(400)));
    expect((await v.verify('old.com')).reason).to.eq('registered');
  });

  it('prefers the earliest registration event over the first one', async () => {
    serve({
      'https://rdap.example/com/v1/domain/old.com': () =>
        json(200, {
          events: [
            { eventAction: 'registration', eventDate: daysAgo(1) },
            { eventAction: 'registration', eventDate: daysAgo(400) },
          ],
        }),
    });
    expect((await (await verifier()).verify('old.com')).reason).to.eq('registered');
  });

  it('answers unknown for a future registration date', async () => {
    serve({ 'https://rdap.example/com/v1/domain/odd.com': () => registered(-5) });
    expect(await (await verifier()).verify('odd.com')).to.deep.eq({ result: 'unknown' });
  });
});

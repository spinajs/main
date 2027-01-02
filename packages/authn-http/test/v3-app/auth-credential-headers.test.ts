import 'mocha';
import { expect } from 'chai';
import type { HttpResponse } from '@spinajs/authn-testing';

import { expectRefused } from './answers.js';
import { Client, fakeTokenOf, loggedIn, seedUser, startApp, stopApp, tokenStrategy, withToken } from './app.js';

// An array value makes Node write one header line per element.
const lines = (...values: string[]) => values as unknown as string;

/** The problem document of a CodedHttpException; the exact keys, so that an extra member fails. */
function expectRepeated(res: HttpResponse, header: string): void {
  expect(res.status).to.eq(400);
  expect(res.body, 'no stack, no other member').to.have.all.keys('type', 'title', 'status', 'detail', 'instance', 'code');
  expect(res.body).to.include({ type: 'about:blank', status: 400, instance: '/user/sessions', code: 'E_REPEATED_CREDENTIAL_HEADER', detail: `the ${header} header was sent more than once` });
}

describe('singleton credential headers over HTTP, with the real extractors (RFC 9110 §11.6.2)', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  it('a valid bearer sent once authenticates', async () => {
    const res = await withToken(fakeTokenOf((await seedUser()).ref)).get('/user/sessions');
    expectRefused(res, 403, 'session_required', 'a token principal, which this route refuses as session_required');
  });

  it('answers 400 for Authorization sent twice, even with the same valid token, before any strategy runs', async () => {
    const token = fakeTokenOf((await seedUser()).ref);
    const before = tokenStrategy.verifyCalls.length;
    const res = await new Client().get('/user/sessions', { Authorization: lines(`Bearer ${token}`, `Bearer ${token}`) });
    expectRepeated(res, 'authorization');
    expect(tokenStrategy.verifyCalls.length - before).to.eq(0);
  });

  it('answers 400 for a repeated non-prefixed bearer too: it no longer falls through to x-api-key', async () => {
    const res = await new Client().get('/user/sessions', { Authorization: lines('Bearer someone-else', 'Bearer other'), 'x-api-key': fakeTokenOf((await seedUser()).ref) });
    expectRepeated(res, 'authorization');
  });

  it('answers 400 for Proxy-Authorization and the authn.token.headerName header sent twice', async () => {
    const token = fakeTokenOf((await seedUser()).ref);
    const proxy = await new Client().get('/user/sessions', { 'Proxy-Authorization': lines('Basic a', 'Basic b'), Accept: 'text/html' });
    expectRepeated(proxy, 'proxy-authorization');
    const res = await new Client().get('/user/sessions', { 'X-Api-Key': lines(token, token) });
    expectRepeated(res, 'x-api-key');
  });

  it('leaves a request with an active session alone: the session ignores credential headers', async () => {
    const c = await loggedIn(await seedUser());
    expect((await c.get('/user/sessions', { Authorization: lines('Bearer a', 'Bearer b') })).status).to.eq(200);
  });
});

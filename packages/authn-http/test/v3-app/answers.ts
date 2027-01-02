import { expect } from 'chai';
import type { HttpResponse } from '@spinajs/authn-testing';

import { AUTHN_FAILURE_BODY } from '../../src/v3/index.js';

/** The one answer to a refused login, code or password (A02). Without `retryAfter` it must have no Retry-After. */
export function expectFailureBody(res: HttpResponse, { label = '', retryAfter }: { label?: string; retryAfter?: string } = {}): void {
  expect(res.status, `${label} ${JSON.stringify(res.body)}`).to.eq(401);
  expect(res.body, label).to.deep.eq(AUTHN_FAILURE_BODY);
  expect(res.headers['cache-control'], label).to.eq('no-store');
  expect(res.headers['retry-after'], label).to.eq(retryAfter);
}

export function expectRefused(res: HttpResponse, status: number, error: string, label = ''): void {
  expect(res.status, `${label} ${JSON.stringify(res.body)}`).to.eq(status);
  expect(res.body, label).to.have.property('error', error);
}

/** A 400 of the route itself, which is not cached. */
export function expectBadRequest(res: HttpResponse, error: string, label = ''): void {
  expectRefused(res, 400, error, label);
  expect(res.headers['cache-control'], label).to.eq('no-store');
}

/** The answer of a path no route serves, which a switched-off group gives: nothing in it names the group. */
export function expectNoRoute(res: HttpResponse): void {
  expect(res.status, JSON.stringify(res.body)).to.eq(404);
  expect(res.body).to.have.property('title', 'Resource Not Found');
  expect(res.body).to.not.have.property('error');
  expect(res.body).to.have.property('detail').that.matches(/^Route not found/);
}

export const rateLimitHeaders = (res: HttpResponse): string[] => Object.keys(res.headers).filter((h) => h.toLowerCase().startsWith('x-ratelimit'));

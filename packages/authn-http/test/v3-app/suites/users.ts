import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import type { IdentityRef } from '@spinajs/authn/contracts';
import type { Harness } from '@spinajs/authn-testing';

import { loggedIn } from '../app.js';
import type { Client, KitUser } from '../app.js';
import { ROUTES } from '../behaviour/harness.js';

const DAY = 86_400_000;

export async function newUser(h: Harness): Promise<KitUser> {
  const name = randomUUID();
  const u = { login: `${name}@example.test`, password: `Pass-${name}` };
  return { ...u, ref: await h.seed!.user(u) };
}

/** A token of `owner` for one day, made by the service and not the route. */
export async function tokenOf(h: Harness, owner: IdentityRef, over: { expiresAt?: Date; roles?: readonly string[]; profile?: string } = {}) {
  const t = await h.tokens!.create(owner, { name: 'minted', kind: 'pat', expiresAt: new Date(Date.now() + DAY), ...over }, { now: new Date(), purpose: 'request' });
  if (!t.ok) throw new Error(`token create: ${t.code}`);
  return t;
}

/** A session of `admin`, logged in with the second factor, that goes on as `target`. */
export async function impersonating(h: Harness, admin: KitUser, target: IdentityRef): Promise<Client> {
  await h.guard!.allowAll();
  await h.mfa!.enrol(admin.ref);
  const c = await loggedIn(admin);
  for (const req of [ROUTES.mfaVerify!(await h.mfa!.code(admin.ref)), ROUTES.impersonateStart!(target, admin.password)]) {
    const res = await c.send(req);
    expect(res.status, `${req.path} ${JSON.stringify(res.body)}`).to.eq(200);
  }
  return c;
}

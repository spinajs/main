/** The action hooks an OIDC login and a back-channel logout run through. */
import 'mocha';
import * as sinon from 'sinon';
import { expect } from 'chai';
import { SessionKeys } from '@spinajs/authn';
import { DefaultHooks } from '@spinajs/hooks';
import type { ActionHook } from '@spinajs/hooks';
import { RecordingActionHook, mutatingHook, refusingHook } from '@spinajs/hooks/testing';
import { disposeTestApps } from '@spinajs/testing';

import { OidcController } from '../src/controllers/OidcController.js';
import { BackchannelForm } from '../src/dto.js';
import { SESSION_COOKIE, world } from './support/world.js';
import type { World } from './support/world.js';

const STRATEGY = 'oidc:corp';
const IDP = { ip: '198.51.100.7' };

describe('authn-oidc action hooks', () => {
  afterEach(disposeTestApps);

  /** An app with `hooks` whose user alice is linked to the subject kc-1. */
  async function open(...hooks: ActionHook[]) {
    const w = await world({ hooks });
    const alice = w.identities.add({ login: 'alice' });
    await w.links.link(alice, { provider: STRATEGY, subject: 'kc-1' });
    return { w, alice };
  }

  async function backchannelLogout(w: World, sid: string) {
    const controller = await w.app.resolve(OidcController);
    return controller.backchannelLogout('corp', new BackchannelForm({ logout_token: await w.idp.logoutToken({ sid }) }), IDP);
  }

  it('a hook on authn.login.identified receives the mapped claims of an OIDC login, before the session starts', async () => {
    const recorder = new RecordingActionHook(['authn.login.identified', 'authn.session.start']);
    const { w, alice } = await open(recorder);
    const { done } = await w.roundTrip({ claims: { sub: 'kc-1', groups: ['eng', 'ops'] } });
    expect(done.statusCode).to.eq(303);
    const started = recorder.calls.filter((c) => c.phase === 'before');
    expect(started.map((c) => c.action)).to.deep.eq(['authn.login.identified', 'authn.session.start']);
    expect(started[0].input).to.have.property('identity').that.deep.eq(alice);
    expect(started[0].input).to.have.property('external').that.deep.include({ provider: STRATEGY, subject: 'kc-1' });
    expect(started[0].input).to.have.nested.property('external.claims.groups').that.deep.eq(['eng', 'ops']);
  });

  it('the OIDC callback runs authn.session.start: the ceiling a hook sets is the session ActiveRole', async () => {
    const recorder = new RecordingActionHook(['authn.session.start']);
    const { w } = await open(recorder, mutatingHook('authn.session.start', { ceiling: { roles: ['viewer'] } }));
    const { done } = await w.roundTrip({ claims: { sub: 'kc-1' } });
    expect(done.statusCode).to.eq(303);
    const cookie = done.cookies.find((c) => c.Name === SESSION_COOKIE);
    expect(cookie, 'the session cookie').to.not.eq(undefined);
    expect((await w.sessions.restore(cookie!.Value))?.data.get(SessionKeys.ActiveRole.name)).to.eq('viewer');
    expect(recorder.calls.map((c) => [c.phase, (c.input as { kind: string }).kind])).to.deep.eq([
      ['before', 'login'],
      ['after', 'login'],
    ]);
  });

  for (const action of ['authn.login.identified', 'authn.session.start'] as const) {
    it(`a refusal on ${action} fails the OIDC callback with its one failure answer, and no session lives on`, async () => {
      const { w } = await open(refusingHook(action, 'kit-refused'));
      const { done } = await w.roundTrip({ claims: { sub: 'kc-1' } });
      expect(done.statusCode).to.eq(401);
      expect(done.cookies.some((c) => c.Name === SESSION_COOKIE)).to.eq(false);
      expect(await w.sessions.storage.storedKeys()).to.deep.eq([]);
    });
  }

  it('a refusing hook on authn.logout.backchannel cannot keep the sessions: they are still revoked', async () => {
    const recorder = new RecordingActionHook(['authn.logout.backchannel']);
    const { w } = await open(refusingHook('authn.logout.backchannel', 'kit-keep-sessions'), recorder);
    const a1 = await w.signIn('kc-1', 'idp-1');
    const a2 = await w.signIn('kc-1', 'idp-2');
    expect((await backchannelLogout(w, 'idp-1')).statusCode).to.eq(200);
    expect(await w.sessions.restore(a1.id), 'the sid is logged out').to.eq(null);
    expect(await w.sessions.restore(a2.id), 'another sid stays').to.not.eq(null);
    expect(recorder.calls.map((c) => c.phase)).to.deep.eq(['before', 'after']);
    expect(recorder.calls[0].input).to.have.all.keys('ctx', 'provider', 'sid');
    expect(recorder.calls[0].input).to.include({ provider: STRATEGY, sid: 'idp-1' });
  });

  it('with no hook registered, the back-channel logout builds no hook context', async () => {
    const { w } = await open();
    const a1 = await w.signIn('kc-1', 'idp-1');
    const createContext = sinon.spy(DefaultHooks.prototype as unknown as { createContext: () => unknown }, 'createContext');
    try {
      expect((await backchannelLogout(w, 'idp-1')).statusCode).to.eq(200);
      expect(await w.sessions.restore(a1.id)).to.eq(null);
      expect(createContext.callCount).to.eq(0);
    } finally {
      createContext.restore();
    }
  });
});

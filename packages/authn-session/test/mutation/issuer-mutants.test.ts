import 'mocha';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { bites } from '@spinajs/authn-testing';
import type { HarnessFactory } from '@spinajs/authn-testing';
import type { Class } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import { DefaultSessionIssuer, MemorySessionStore, SessionProvider, UserSession, storageKeyOf } from '../../src/index.js';
import { sessionKitHarness } from '../kit-harness.js';

class ListedSessionStore extends MemorySessionStore {
  public async storedKeys(): Promise<readonly string[]> {
    return [...this.Sessions.keys()];
  }
}

/** A raw copy of every id lands in the store. */
class StoresRawId extends DefaultSessionIssuer {
  public override async issue(...args: Parameters<DefaultSessionIssuer['issue']>): Promise<SessionHandle> {
    const handle = await super.issue(...args);
    const row = await this.Store.restore(storageKeyOf(handle.id));
    await this.Store.save(new UserSession({ ...row, SessionId: handle.id }));
    return handle;
  }
}

/** `restore` also accepts the stored hash. */
class AcceptsHash extends DefaultSessionIssuer {
  private readonly ids = new Map<string, string>();

  public override async issue(...args: Parameters<DefaultSessionIssuer['issue']>): Promise<SessionHandle> {
    const handle = await super.issue(...args);
    this.ids.set(storageKeyOf(handle.id), handle.id);
    return handle;
  }

  public override restore(rawId: string) {
    return super.restore(this.ids.get(rawId) ?? rawId);
  }
}

/** `rotate` copies the session and leaves the old id alive. */
class RotateKeepsOld extends DefaultSessionIssuer {
  public override async rotate(h: SessionHandle): Promise<SessionHandle> {
    const session = (await this.restore(h.id))!;
    const next = await this.issue(session.identity, session.facts);
    for (const [key, value] of session.data) await this.set(next, key, value);
    return next;
  }
}

/** A move keeps the new session whether or not the old one still exists. */
class MovesEndedSession extends DefaultSessionIssuer {
  public override async rotate(h: SessionHandle): Promise<SessionHandle> {
    const session = (await this.restore(h.id))!;
    const next = await this.issue(session.identity, session.facts);
    await this.revoke(h);
    return next;
  }

  public override elevate(h: SessionHandle): Promise<SessionHandle> {
    return this.rotate(h);
  }
}

const over = (Issuer: Class<DefaultSessionIssuer>): HarnessFactory =>
  sessionKitHarness(ListedSessionStore.name, async (session) => {
    const app = await createTestApp({
      scope: 'child',
      bootstrap: false,
      config: { authn: { session }, logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } },
      register: (container) => container.register(ListedSessionStore).as(SessionProvider),
    });
    return { issuer: await app.resolve(Issuer), storage: await app.resolve(ListedSessionStore), dispose: () => app.dispose() };
  });

const good = over(DefaultSessionIssuer);

describe('session issuer mutation checks', function () {
  this.timeout(120_000);

  it('an issuer that stores the raw id fails its case', () => bites('A07 stores keep only a hash of the id', good, over(StoresRawId)));
  it('a stored hash that works as an id fails SR-18', () => bites('A07 SR-18 a stored hash never works as an id', good, over(AcceptsHash)));
  it('a rotation that keeps the old id alive fails its case', () => bites('A07 rotate gives a new id, keeps the data and kills the old id', good, over(RotateKeepsOld)));
  for (const move of ['rotates', 'is elevated']) {
    it(`a session that ${move} and outlives revokeAll fails its case`, () => bites(`A08 revokeAll ends a session that ${move} at the same moment`, good, over(MovesEndedSession)));
  }
});

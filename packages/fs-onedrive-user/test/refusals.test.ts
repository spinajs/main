import 'mocha';
import { once } from 'node:events';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { ConsentRequired, ProviderTokensRefused } from '@spinajs/authn-oidc';
import { DI } from '@spinajs/di';
import { InvalidOperation, InvalidOption, IOFail } from '@spinajs/exceptions';
import { getFs } from '@spinajs/fs';
import { fsUserOneDrive } from '../src/index.js';
import { as, drive, user, useWorld } from './support/boot.js';

chai.use(chaiAsPromised);

const facts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() } as const;

describe('fsUserOneDrive: refusals', function () {
  this.timeout(15000);
  const world = useWorld();

  const refusal = async (op: Promise<unknown>): Promise<ConsentRequired> => {
    const err: unknown = await op.then(
      () => undefined,
      (e: unknown) => e,
    );
    if (!(err instanceof ConsentRequired)) throw new Error(`expected ConsentRequired, got ${String(err)}`);
    return err;
  };

  describe('a caller without a user', () => {
    const callers = {
      'an anonymous request': user('anonymous', { type: 'anonymous', authenticated: false }),
      'a service': user('billing', { type: 'service' }),
      'a session that impersonates a user': user('alice', { authn: { ...facts, impersonator: { type: 'user', id: 'admin' } } }),
    };
    for (const [name, principal] of Object.entries(callers)) {
      it(`refuses ${name}`, async () => {
        for (const op of [() => drive().read('a.txt'), () => drive().write('a.txt', 'x'), () => drive().writeStream('a.txt'), () => drive().copy('a.txt', 'b.txt')]) {
          await expect(as<unknown>(principal, op)).to.be.rejectedWith(ProviderTokensRefused);
        }
        expect(world.tenant.seen).to.deep.equal([]);
      });
    }

    it('refuses a background job, also right after a user', async () => {
      await as('alice', () => drive().write('a.txt', 'x'));
      const before = world.tenant.seen.length;
      await expect(drive().read('a.txt')).to.be.rejectedWith(ProviderTokensRefused);
      expect(world.tenant.seen.length).to.equal(before);
    });
  });

  describe('a missing grant', () => {
    beforeEach(() => world.tokens.grant('reader', ['Files.Read']));

    it('of a user who never consented comes out as ConsentRequired on read', async () => {
      const err = await refusal(as('carol', () => drive().read('a.txt')));
      expect(err.details).to.deep.equal({ consent_url: '/auth/oidc/corp/consent?scopes=Files.Read', provider: 'corp', missing_scopes: ['Files.Read'] });
    });

    const changes: Record<string, () => Promise<unknown>> = {
      write: () => drive().write('a.txt', 'x'),
      'write through a session': () => drive().write('a.txt', 'x'.repeat(50)),
      append: () => drive().append('a.txt', 'x'),
      mkdir: () => drive().mkdir('dir'),
      rm: () => drive().rm('a.txt'),
      copy: () => drive().copy('a.txt', 'b.txt'),
      move: () => drive().move('a.txt', 'b.txt'),
    };
    for (const [name, op] of Object.entries(changes)) {
      it(`of Files.ReadWrite comes out as ConsentRequired on ${name}`, async () => {
        expect((await refusal(as('reader', op))).missingScopes).to.deep.equal(['Files.ReadWrite']);
      });
    }

    it('fails a write stream with ConsentRequired', async () => {
      await as('reader', async () => {
        const stream = await drive().writeStream('a.txt');
        const failed = once(stream, 'error');
        stream.end('x');
        expect((await failed)[0]).to.be.instanceOf(ConsentRequired);
      });
    });

    it('that appears in the middle of a move is not sent again', async () => {
      world.alice.addFile('a.txt', 'x');
      world.alice.interruptNext(
        (r) => r.method === 'PATCH',
        async () => {
          world.tokens.entra.consented.delete('alice');
          world.tokens.advance(2 * 3600);
        },
      );
      // The move itself fails in passing, and by the time it is repeated the grant is gone.
      world.alice.failNext((r) => r.method === 'PATCH', 500, 'internalServerError');

      await refusal(as('alice', () => drive().move('a.txt', 'b.txt')));

      expect(world.alice.requests.filter((r) => r.method === 'PATCH')).to.have.length(1);
      // Source, destination, parent and drive id, then the PATCH, its repeat and one look at where the source is.
      expect(world.tokens.asked).to.have.length(7);
      expect(world.alice.content('a.txt')).to.equal('x');
    });
  });

  describe('a missing grant when another provider writes into the drive', () => {
    const local = () => getFs('fs-sandbox');

    beforeEach(async () => {
      await world.tokens.grant('reader', ['Files.Read']);
      await local().write('source.txt', 'x');
      world.app.addFile('a.txt', 'x');
    });
    afterEach(() => local().rm('source.txt'));

    const starts: Record<string, () => Promise<unknown>> = {
      'copy from a local folder': () => local().copy('source.txt', 'b.txt', drive()),
      'move from a local folder': () => local().move('source.txt', 'b.txt', drive()),
      'copy from an application drive': () => getFs('app-drive').copy('a.txt', 'b.txt', drive()),
      'move from an application drive': () => getFs('app-drive').move('a.txt', 'b.txt', drive()),
    };
    for (const [name, op] of Object.entries(starts)) {
      it(`comes out as ConsentRequired on ${name}, and the source stays`, async () => {
        expect((await refusal(as('reader', op))).missingScopes).to.deep.equal(['Files.ReadWrite']);
        expect([await local().read('source.txt', 'utf8'), world.app.content('a.txt')]).to.deep.equal(['x', 'x']);
      });
    }

    it('fails a zip from a local folder with the ConsentRequired', async () => {
      const err: unknown = await as('reader', () => local().zip('source.txt', drive(), 'x.zip')).catch((e: unknown) => e);
      // zip() of an older @spinajs/fs wraps what the destination throws.
      expect(err instanceof IOFail ? err.inner : err).to.be.instanceOf(ConsentRequired);
    });
  });

  it('a login without any access block is named, not hidden in an IOFail', async () => {
    world.tokens.withoutAccess();
    await expect(as('alice', () => drive().read('a.txt'))).to.be.rejectedWith(InvalidOperation, 'access block');
  });

  describe('a token that Graph answers 401', () => {
    const PATHS = ['/v1.0/me/drive/root:/a.txt:/content', '/v1.0/me/drive/root:/a.txt:/content'];

    it('is dropped, and the request is sent once more with a fresh one', async () => {
      world.tenant.tokens.clear();
      await as('alice', () => drive().write('a.txt', 'x'));
      expect(world.alice.content('a.txt')).to.equal('x');
      expect(world.tenant.seen.map((s) => s.url.pathname)).to.deep.equal(PATHS);
      expect(new Set(world.tenant.seen.map((s) => s.token)).size).to.equal(2);
      expect(world.tenant.seen.some((s) => s.token?.includes(','))).to.equal(false);
    });

    it('ends in ConsentRequired when the grant is gone at Microsoft', async () => {
      world.tenant.tokens.clear();
      world.tokens.entra.consented.delete('alice');
      await refusal(as('alice', () => drive().read('a.txt')));
      expect(world.tenant.seen).to.have.length(1);
    });

    it('ends in ConsentRequired when Graph refuses the fresh one too', async () => {
      world.alice.failNext(() => true, 401, 'InvalidAuthenticationToken');
      world.alice.failNext(() => true, 401, 'InvalidAuthenticationToken');
      const err = await refusal(as('alice', () => drive().write('a.txt', 'x')));
      expect(err.missingScopes).to.deep.equal(['Files.ReadWrite']);
      expect(world.tenant.seen).to.have.length(2);
    });

    it('the fresh token does not go to the download host', async () => {
      world.alice.addFile('a.txt', 'x');
      world.tenant.tokens.clear();
      expect(await as('alice', () => drive().read('a.txt', 'utf8'))).to.equal('x');
      expect(world.tenant.seen.map((s) => [s.url.host.startsWith('download'), s.token !== null])).to.deep.equal([
        [false, true],
        [false, true],
        [true, false],
      ]);
    });

    it('an upload Graph then answers 503 is not sent again, as without the 401', async () => {
      world.alice.failNext(() => true, 401, 'InvalidAuthenticationToken');
      world.alice.failNext(() => true, 503, 'serviceNotAvailable');
      await expect(as('alice', () => drive().write('a.txt', 'x'))).to.be.rejectedWith(IOFail);
      expect(world.tenant.seen).to.have.length(2);
    });

    it('a 401 of the download URL drops no token', async () => {
      world.alice.addFile('a.txt', 'x');
      world.alice.failNext((r) => r.url.host.startsWith('download'), 401, 'unauthenticated');
      await expect(as('alice', () => drive().read('a.txt'))).to.be.rejectedWith(IOFail);
      expect(world.tokens.entra.refreshes).to.equal(0);
      expect(world.tenant.seen.map((s) => s.token !== null)).to.deep.equal([true, false]);
    });
  });

  describe('options at boot', () => {
    const create = (more: object) => DI.resolve(fsUserOneDrive, [{ name: 'refused', oidcProvider: 'corp', ...more }]);

    for (const key of ['tenantId', 'clientId', 'clientSecret', 'drive']) {
      it(`refuses ${key} without repeating its value`, async () => {
        const err: unknown = await create({ [key]: 'value-1' }).catch((e: unknown) => e);
        expect(err).to.be.instanceOf(InvalidOption);
        expect(String(err)).to.contain(key).and.not.contain('value-1');
      });
    }

    it('refuses a missing oidcProvider', async () => {
      await expect(create({ oidcProvider: undefined })).to.be.rejectedWith(InvalidOption, 'oidcProvider');
    });
  });
});

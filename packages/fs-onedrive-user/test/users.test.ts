import 'mocha';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { expect } from 'chai';
import { ProviderTokens } from '@spinajs/authn-oidc';
import { authzStorage } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { UPLOAD_HOST } from '../../fs-onedrive/test/support/fake-graph.js';
import { as, drive, fsFastUserOneDrive, user, useWorld } from './support/boot.js';
import { TestProviderTokens } from './support/tokens.js';

describe('fsUserOneDrive: one instance, many users', function () {
  this.timeout(30000);
  const world = useWorld();

  it('parallel operations of two users reach only their own drive with their own token', async () => {
    world.tenant.jitter = 5;
    const work = async (name: string) => {
      const long = `${name} `.repeat(20);
      await drive().write('small.txt', name);
      await drive().write('large.txt', long);
      await drive().append('large.txt', '!');
      const stream = await drive().writeStream('stream.txt');
      stream.end(long);
      await once(stream, 'close');
      await drive().copy('small.txt', 'dir/copy.txt');
      await drive().move('dir/copy.txt', 'dir/moved.txt');
      expect(await drive().read('small.txt', 'utf8')).to.equal(name);
      expect(await text(await drive().readStream('stream.txt'))).to.equal(long);
      return long;
    };
    const [ofAlice, ofBob] = await Promise.all([as('alice', () => work('alice')), as('bob', () => work('bob'))]);

    for (const [graph, name, long] of [
      [world.alice, 'alice', ofAlice],
      [world.bob, 'bob', ofBob],
    ] as const) {
      expect(['small.txt', 'large.txt', 'stream.txt', 'dir/moved.txt'].map((path) => graph.content(path))).to.deep.equal([name, `${long}!`, long, name]);
      expect(new Set(graph.graphRequests().map((r) => world.tenant.tokens.get(r.headers.get('Authorization')?.replace('Bearer ', '') ?? '')))).to.deep.equal(new Set([name]));
      expect(graph.sessionUploads().every((r) => r.headers.get('Authorization') === null)).to.equal(true);
    }
  });

  it('a stream keeps its user when it goes on in code of another user', async () => {
    world.alice.addFile('a.txt', 'of alice');
    const source = await as('alice', () => drive().readStream('a.txt'));
    const target = await as('bob', () => drive().writeStream('from-alice.txt'));
    await as('alice', async () => {
      source.pipe(target);
      await once(target, 'close');
    });
    expect(world.bob.content('from-alice.txt')).to.equal('of alice');
    expect([...world.alice.items.keys()]).to.deep.equal(['', 'a.txt']);
  });

  it('an operation keeps the user it was called for when the request changes its principal', async () => {
    const request = { Principal: user('alice') };
    await authzStorage().run(request, async () => {
      const written = drive().write('a.txt', 'of alice');
      request.Principal = user('bob');
      await written;
    });
    expect([world.alice.content('a.txt'), world.bob.content('a.txt')]).to.deep.equal(['of alice', undefined]);
  });

  it('a handler on the stream of one user can act for another', async () => {
    await as('alice', async () => {
      const stream = await drive().writeStream('a.txt');
      const handled = once(stream, 'close').then(() => undefined);
      const written = new Promise<void>((resolve) => {
        stream.once('close', () => resolve(as('bob', () => drive().write('note.txt', 'for bob'))));
      });
      stream.end('x');
      await Promise.all([handled, written]);
    });
    expect([world.bob.content('note.txt'), world.alice.content('note.txt'), world.alice.content('a.txt')]).to.deep.equal(['for bob', undefined, 'x']);
  });

  it('a token that expires in the middle of a long upload is replaced by a fresh one of the same user', async () => {
    const content = 'x'.repeat(327680 + 10);
    const isPart = (n: number) => (r: { url: URL; headers: Headers }) => r.url.host === UPLOAD_HOST && (r.headers.get('Content-Range') ?? '').startsWith(`bytes ${n}-`);
    // Bob works and both tokens run out while the first part is sent.
    world.alice.interruptNext(isPart(0), async () => {
      await as('bob', () => drive().write('b.txt', 'bob'));
      world.tokens.advance(2 * 3600);
      world.tenant.tokens.clear();
    });
    // Without the answer to the last part the provider reads the stored item, which needs a token again.
    world.alice.loseNextAnswer(isPart(327680));

    await as('alice', () => drive().write('large.bin', content));

    expect(world.alice.content('large.bin')).to.equal(content);
    expect(world.tokens.entra.refreshes).to.equal(1);
    expect(world.tenant.callers()).to.deep.equal(['nobody', 'alice']);
    expect(world.bob.items.has('large.bin')).to.equal(false);
  });

  it('takes the provider tokens of the container it is registered in', async () => {
    const own = new TestProviderTokens();
    own.reset((token, owner) => world.tenant.tokens.set(token, owner));
    await own.grant('alice');
    const container = DI.child();
    const ownTokens = () => own;
    container.register(ownTokens).as(ProviderTokens);
    container.register(fsFastUserOneDrive).asSelf();
    const provider = await container.resolve(fsFastUserOneDrive, [{ name: 'in-child', oidcProvider: 'corp' }]);

    await as('alice', () => provider.write('a.txt', 'x'));

    expect(own.asked).to.deep.equal(['alice:Files.ReadWrite']);
    expect(world.tokens.asked).to.deep.equal([]);
  });

  it("an API token of a user works on its owner's drive only", async () => {
    world.alice.addFile('a.txt', 'of alice');
    world.bob.addFile('a.txt', 'of bob');
    const tool = user('alice', { source: 'token', authn: { method: 'token', strategy: 'token', assurance: 'aal1', mfa: [], authenticatedAt: new Date() }, ceiling: { permissions: ['file:*'] } });
    const agent = user('agent-1', { type: 'agent', source: 'token', onBehalfOf: tool, delegation: 'inherit' });

    expect(await as(tool, () => drive().read('a.txt', 'utf8'))).to.equal('of alice');
    await as(agent, () => drive().write('from-tool.txt', 'saved'));

    expect(world.alice.content('from-tool.txt')).to.equal('saved');
    expect(world.tenant.callers()).to.deep.equal(['alice']);
    expect(world.bob.requests).to.deep.equal([]);
  });
});

import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { IOFail } from '@spinajs/exceptions';
import { getFs } from '@spinajs/fs';
import { as, drive, useWorld } from './support/boot.js';

chai.use(chaiAsPromised);

describe('fsUserOneDrive: copy and move between drives', function () {
  this.timeout(15000);
  const world = useWorld();

  const serverCopies = () => world.tenant.seen.filter((s) => s.url.pathname.endsWith('/copy'));
  /** Whose tokens reached the paths under `prefix`. */
  const callersOf = (prefix: string) => [...new Set(world.tenant.seen.filter((s) => s.url.pathname.startsWith(prefix)).map((s) => world.tenant.tokens.get(s.token ?? '')))];
  const expectOwnTokens = () => {
    expect(serverCopies()).to.deep.equal([]);
    expect(callersOf('/v1.0/me/drive')).to.deep.equal(['alice']);
    expect(callersOf('/v1.0/drives/')).to.deep.equal(['app']);
  };

  it('user drive to app drive downloads as the user and uploads as the application', async () => {
    world.alice.addFile('a.txt', 'of alice');
    await as('alice', () => drive().copy('a.txt', 'in/a.txt', getFs('app-drive')));
    expect(world.app.content('in/a.txt')).to.equal('of alice');
    expectOwnTokens();
    expect(new Set(world.tokens.asked)).to.deep.equal(new Set(['alice:Files.Read']));
  });

  it('app drive to user drive downloads as the application and uploads as the user', async () => {
    world.app.addFile('a.txt', 'of the app');
    await as('alice', () => getFs('app-drive').copy('a.txt', 'in/a.txt', drive()));
    expect(world.alice.content('in/a.txt')).to.equal('of the app');
    expectOwnTokens();
  });

  it('a move between them removes the source with the token of its own drive', async () => {
    world.alice.addFile('a.txt', 'of alice');
    world.app.addFile('b.txt', 'of the app');
    await as('alice', async () => {
      await drive().move('a.txt', 'a.txt', getFs('app-drive'));
      await getFs('app-drive').move('b.txt', 'b.txt', drive());
    });
    expect([world.alice.content('a.txt'), world.app.content('a.txt')]).to.deep.equal([undefined, 'of alice']);
    expect([world.app.content('b.txt'), world.alice.content('b.txt')]).to.deep.equal([undefined, 'of the app']);
    expectOwnTokens();
    expect(new Set(world.tokens.asked)).to.include('alice:Files.ReadWrite');
  });

  it('user drive to itself is a copy at Microsoft with the drive id of that user', async () => {
    for (const [name, graph] of [
      ['alice', world.alice],
      ['bob', world.bob],
    ] as const) {
      graph.addFile('a.txt', `of ${name}`);
      await as(name, () => drive().copy('a.txt', 'b.txt', drive()));
      expect(graph.content('b.txt')).to.equal(`of ${name}`);
    }
    expect(serverCopies().map((s) => world.tenant.tokens.get(s.token ?? ''))).to.deep.equal(['alice', 'bob']);
  });

  it('refuses to copy a file onto itself through another provider entry', async () => {
    world.alice.addFile('a.txt', 'of alice');
    for (const other of ['alice-by-app', 'wrapped']) {
      await expect(as('alice', () => drive().copy('a.txt', 'a.txt', getFs(other)))).to.be.rejectedWith(IOFail, 'same item');
    }
    expect(world.alice.content('a.txt')).to.equal('of alice');
  });

  it('user drive to and from a local provider', async () => {
    world.alice.addFile('a.txt', 'of alice');
    const local = getFs('fs-sandbox');
    await as('alice', async () => {
      await drive().copy('a.txt', 'kept.txt', local);
      await local.copy('kept.txt', 'back.txt', drive());
    });
    expect(world.alice.content('back.txt')).to.equal('of alice');
    await local.rm('kept.txt');
  });
});

import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { fs, getFs } from '@spinajs/fs';
import { InvalidArgument, IOFail } from '@spinajs/exceptions';
import { MONITOR_HOST, RecordedRequest } from './support/fake-graph.js';
import { useFakeGraph } from './support/boot.js';

chai.use(chaiAsPromised);

const od = () => DI.resolve<fs>('__file_provider__', ['onedrive']);
/** Another provider entry for the same drive, without the waits between retries. */
const fast = () => DI.resolve<fs>('__file_provider__', ['fast']);

const renamesTo = (accepts: (name: string) => boolean) => (r: RecordedRequest) =>
  r.method === 'PATCH' && accepts((JSON.parse(r.body.toString()) as { name: string }).name);
const toDestination = renamesTo((name) => name === 'b.txt');
const toArchive = renamesTo((name) => name === 'b-1.txt');
const toAside = renamesTo((name) => name !== 'b.txt' && name !== 'b-1.txt');
const deletes = (r: RecordedRequest) => r.method === 'DELETE';
const readsById = (r: RecordedRequest) => r.method === 'GET' && r.url.pathname.includes('/items/');

describe('fsOneDrive copy, move, rename and rm', function () {
  this.timeout(15000);
  const graph = useFakeGraph();

  it('rm deletes a file and a folder with its children', async () => {
    graph().addFile('a.txt', 'x');
    graph().addFile('dir/sub/b.txt', 'y');
    const drive = await od();
    await drive.rm('a.txt');
    await drive.rm('dir');
    expect(graph().items.has('a.txt')).to.be.false;
    expect(graph().items.has('dir/sub/b.txt')).to.be.false;
  });

  it('rm of a missing path succeeds', async () => {
    await (await od()).rm('missing.txt');
  });

  it('rm refuses the drive root', async () => {
    await expect((await od()).rm('')).to.be.rejectedWith(InvalidArgument);
  });

  it('copy within the drive waits for the copy and creates parent folders', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).copy('a.txt', 'backup/2026/a.txt');
    expect(graph().content('backup/2026/a.txt')).to.equal('x');
    expect(graph().content('a.txt')).to.equal('x');
  });

  it('copy replaces an existing destination file', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('b.txt', 'old');
    await (await od()).copy('a.txt', 'b.txt');
    expect(graph().content('b.txt')).to.equal('new');
  });

  it('copy onto a folder rejects with IOFail', async () => {
    graph().addFile('a.txt', 'x');
    graph().addFolder('b.txt');
    await expect((await od()).copy('a.txt', 'b.txt')).to.be.rejectedWith(IOFail);
  });

  it('copy accepts a monitor that redirects when done', async () => {
    graph().monitorRedirects = true;
    graph().addFile('a.txt', 'x');
    await (await od()).copy('a.txt', 'b.txt');
    expect(graph().content('b.txt')).to.equal('x');
  });

  it('a copy that fails after Graph accepted it rejects with IOFail', async () => {
    graph().copyError = 'quotaLimitReached';
    graph().addFile('a.txt', 'x');
    await expect((await od()).copy('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'quotaLimitReached');
  });

  it('a monitor that answers 503 is asked again', async () => {
    graph().failNext((r) => r.url.host === MONITOR_HOST, 503, 'serviceNotAvailable');
    graph().addFile('a.txt', 'x');
    await (await od()).copy('a.txt', 'b.txt');
    expect(graph().content('b.txt')).to.equal('x');
  });

  it('copy of a missing file rejects with IOFail', async () => {
    await expect((await od()).copy('missing.txt', 'b.txt')).to.be.rejectedWith(IOFail);
  });

  it('copy to another provider downloads and uploads there', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).copy('a.txt', 'copied.txt', getFs('fs-sandbox'));
    expect(await getFs('fs-sandbox').read('copied.txt', 'utf-8')).to.equal('x');
    await getFs('fs-sandbox').rm('copied.txt');
  });

  it('move puts the item under the new parent and name', async () => {
    graph().addFile('in/a.txt', 'x');
    await (await od()).move('in/a.txt', 'out/b.txt');
    expect(graph().items.has('in/a.txt')).to.be.false;
    expect(graph().content('out/b.txt')).to.equal('x');
  });

  it('move replaces an existing destination file', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('b.txt', 'old');
    await (await od()).move('a.txt', 'b.txt');
    expect(graph().content('b.txt')).to.equal('new');
  });

  it('move of a missing source leaves the destination alone', async () => {
    graph().addFile('b.txt', 'old');
    await expect((await od()).move('missing.txt', 'b.txt')).to.be.rejectedWith(IOFail);
    expect(graph().content('b.txt')).to.equal('old');
  });

  it('a move Graph refuses gives the destination its name back', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('b.txt', 'old');
    graph().failNext(toDestination, 423, 'resourceLocked');
    await expect((await od()).move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail);
    expect(graph().content('a.txt')).to.equal('new');
    expect(graph().content('b.txt')).to.equal('old');
  });

  it('move replaces without leaving the renamed file behind', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('dir/b.txt', 'old');
    await (await od()).move('a.txt', 'dir/b.txt');
    expect([...graph().items.keys()].sort()).to.deep.equal(['', 'dir', 'dir/b.txt']);
  });

  it('move goes through when the answer to either request is lost', async () => {
    for (const lost of [toAside, toDestination]) {
      graph().addFile('a.txt', 'new');
      graph().addFile('b.txt', 'old');
      graph().loseNextAnswer(lost);
      await (await fast()).move('a.txt', 'b.txt');
      expect([...graph().items.keys()].sort()).to.deep.equal(['', 'b.txt']);
      expect(graph().content('b.txt')).to.equal('new');
    }
  });

  it('a destination renamed aside without an answer gets its name back', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('b.txt', 'old');
    for (let i = 0; i < 4; i++) graph().loseNextAnswer(toAside);
    await expect((await fast()).move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail);
    expect([...graph().items.keys()].sort()).to.deep.equal(['', 'a.txt', 'b.txt']);
    expect(graph().content('b.txt')).to.equal('old');
  });

  for (const { when, at, left } of [
    { when: 'before the old file is renamed aside', at: toAside, left: ['', 'archive', 'archive/b-1.txt', 'new.txt'] },
    { when: 'before the new file takes the name', at: toDestination, left: ['', 'archive', 'archive/b-1.txt', 'b.txt'] },
    { when: 'before the old file is deleted', at: deletes, left: ['', 'archive', 'archive/b-1.txt', 'b.txt'] },
  ]) {
    it(`a log file another app archives ${when} is not deleted by the move that replaces it`, async () => {
      graph().addFolder('archive');
      graph().addFile('b.txt', 'old');
      graph().addFile('new.txt', 'new');
      const { id } = graph().items.get('b.txt')!;
      graph().interruptNext(at, () => {
        const [path] = [...graph().items].find(([, item]) => item.id === id)!;
        graph().relocate(path, 'archive/b-1.txt');
        return Promise.resolve();
      });
      const [replace] = await Promise.allSettled([(await od()).move('new.txt', 'b.txt')]);

      expect(graph().content('archive/b-1.txt')).to.equal('old');
      expect([...graph().items.keys()].sort()).to.deep.equal(left);
      expect(replace.status).to.equal(at === toAside ? 'rejected' : 'fulfilled');
    });

    it(`a move that archives a log file ${when} resolves only when the old file is in the archive`, async () => {
      graph().addFile('b.txt', 'old');
      graph().addFile('new.txt', 'new');
      const drive = await od();

      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => (release = resolve));
      let waiting = (): void => undefined;
      const read = new Promise<void>((resolve) => (waiting = resolve));
      graph().interruptNext(toArchive, () => {
        waiting();
        return held;
      });
      const archive = Promise.allSettled([drive.move('b.txt', 'archive/b-1.txt')]);
      await read;

      graph().interruptNext(at, () => {
        release();
        return archive;
      });
      const [replace] = await Promise.allSettled([drive.move('new.txt', 'b.txt')]);
      const [archived] = await archive;

      expect(archived.status).to.equal(at === toAside ? 'fulfilled' : 'rejected');
      expect(replace.status).to.equal(at === toAside ? 'rejected' : 'fulfilled');
      expect(graph().content('archive/b-1.txt')).to.equal(at === toAside ? 'old' : undefined);
      expect(graph().content(at === toAside ? 'new.txt' : 'b.txt')).to.equal('new');
    });
  }

  for (const old of [undefined, 'old']) {
    it(`of two moves of one source only one resolves (${old ? 'a file' : 'nothing'} at the target of the loser)`, async () => {
      graph().addFile('inbox/x', 'job');
      graph().addFolder('work1');
      graph().addFolder('work2');
      if (old) graph().addFile('work2/x', old);
      const drive = await od();
      graph().interruptNext(
        renamesTo((name) => name === 'x'),
        () => drive.move('inbox/x', 'work1/x'),
      );
      await expect(drive.move('inbox/x', 'work2/x')).to.be.rejectedWith(IOFail, 'changed meanwhile');
      expect([...graph().items.keys()].sort()).to.deep.equal(['', 'inbox', 'work1', 'work1/x', 'work2', ...(old ? ['work2/x'] : [])]);
      expect(graph().content('work1/x')).to.equal('job');
      expect(graph().content('work2/x')).to.equal(old);
    });
  }

  it('of two moves of one source started together only one resolves', async () => {
    graph().addFile('inbox/x', 'job');
    graph().addFolder('work1');
    graph().addFolder('work2');
    const drive = await od();
    const results = await Promise.allSettled(['work1/x', 'work2/x'].map((target) => drive.move('inbox/x', target)));
    expect(results.map((r) => r.status).sort()).to.deep.equal(['fulfilled', 'rejected']);
    expect(graph().content(results[0].status === 'fulfilled' ? 'work1/x' : 'work2/x')).to.equal('job');
  });

  it('a move to another folder resolves when its answer is lost', async () => {
    graph().addFile('inbox/x', 'job');
    graph().addFile('work1/x', 'old');
    const toWork = renamesTo((name) => name === 'x');
    graph().loseNextAnswer(toWork);
    await (await fast()).move('inbox/x', 'work1/x');
    expect([...graph().items.keys()].sort()).to.deep.equal(['', 'inbox', 'work1', 'work1/x']);
    expect(graph().content('work1/x')).to.equal('job');
    expect(graph().requests.filter(toWork)).to.have.length(2);
  });

  for (const onTakenName of ['refuse', 'replace', 'rename'] as const) {
    it(`a move whose answers were all lost is done, and the new file stays (taken name: ${onTakenName})`, async () => {
      graph().onTakenName = onTakenName;
      graph().addFile('a.txt', 'new');
      graph().addFile('b.txt', 'old');
      for (let i = 0; i < 4; i++) graph().loseNextAnswer(toDestination);
      await (await fast()).move('a.txt', 'b.txt');
      expect([...graph().items.keys()].sort()).to.deep.equal(['', 'b.txt']);
      expect(graph().content('b.txt')).to.equal('new');
    });

    it(`a failed move does not put the old file over one that took its name (taken name: ${onTakenName})`, async () => {
      graph().onTakenName = onTakenName;
      graph().addFile('a.txt', 'new');
      graph().addFile('b.txt', 'old');
      graph().interruptNext(toDestination, () => {
        graph().addFile('b.txt', 'from someone else');
        return Promise.resolve();
      });
      graph().failNext(toDestination, 423, 'resourceLocked');
      await expect((await fast()).move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail);
      expect(graph().content('b.txt')).to.equal('from someone else');
      expect([...graph().items.values()].filter((i) => !i.folder).map((i) => i.content.toString()).sort()).to.deep.equal(['from someone else', 'new', 'old']);
    });
  }

  it('a move to a free name whose answers were all lost is done', async () => {
    graph().addFile('a.txt', 'new');
    for (let i = 0; i < 4; i++) graph().loseNextAnswer(toDestination);
    await (await fast()).move('a.txt', 'b.txt');
    expect([...graph().items.keys()].sort()).to.deep.equal(['', 'b.txt']);
  });

  it('a failed move restores nothing when the state of the files cannot be read', async () => {
    graph().addFile('a.txt', 'new');
    graph().addFile('b.txt', 'old');
    graph().failNext(toDestination, 423, 'resourceLocked');
    graph().failNext(readsById, 500, 'generalException');
    await expect((await fast()).move('a.txt', 'b.txt')).to.be.rejectedWith(IOFail, 'Cannot move a.txt to b.txt');
    expect(graph().requests.filter((r) => r.method === 'PATCH')).to.have.length(2);
    expect(graph().content('a.txt')).to.equal('new');
    expect([...graph().items.values()].map((i) => i.content.toString())).to.include('old');
  });

  it('copy and move refuse to replace an item that is neither a file nor a folder', async () => {
    graph().addFile('a.txt', 'x');
    graph().addPackage('notes');
    const drive = await od();
    await expect(drive.move('a.txt', 'notes')).to.be.rejectedWith(IOFail);
    await expect(drive.copy('a.txt', 'notes')).to.be.rejectedWith(IOFail);
    expect(graph().items.get('notes')?.package).to.be.true;
    expect(graph().content('a.txt')).to.equal('x');
  });

  it('copy and move between two providers of one drive refuse the same item before uploading', async () => {
    graph().addFile('a.txt', 'x');
    const drive = await od();
    for (const dest of ['a.txt', 'A.TXT']) {
      await expect(drive.move('a.txt', dest, await fast())).to.be.rejectedWith(IOFail);
      await expect(drive.copy('a.txt', dest, await fast())).to.be.rejectedWith(IOFail);
    }
    expect(graph().content('a.txt')).to.equal('x');
    expect(graph().requests.filter((r) => r.method !== 'GET')).to.have.length(0);
  });

  it('move through a wrapper that names itself as the destination refuses the same item', async () => {
    graph().addFile('a.txt', 'x');
    const wrapped = getFs('wrapped');
    await expect(wrapped.move('a.txt', 'a.txt', wrapped)).to.be.rejectedWith(IOFail);
    expect(graph().content('a.txt')).to.equal('x');
  });

  it('copy and move through a wrapper whose backend is another provider refuse the same item before uploading', async () => {
    graph().addFile('a.txt', 'x');
    const drive = await od();
    await expect(drive.move('a.txt', 'a.txt', getFs('dedicated'))).to.be.rejectedWith(IOFail, 'same item');
    await expect(drive.copy('a.txt', 'a.txt', getFs('dedicated'))).to.be.rejectedWith(IOFail, 'same item');
    expect(graph().content('a.txt')).to.equal('x');
    expect(graph().requests.filter((r) => r.method !== 'GET')).to.have.length(0);
  });

  it('move between two providers of one drive works for another path', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).move('a.txt', 'b.txt', await fast());
    expect([...graph().items.keys()].sort()).to.deep.equal(['', 'b.txt']);
  });

  it('move to another provider keeps a source that changed while it was transferred', async () => {
    graph().addFile('a.txt', 'x');
    const eTag = graph().eTag('a.txt');
    sinon.stub(getFs('fs-sandbox'), 'upload').callsFake(() => {
      graph().addFile('a.txt', 'edited');
      return Promise.resolve();
    });
    await expect((await od()).move('a.txt', 'moved.txt', getFs('fs-sandbox'))).to.be.rejectedWith(IOFail);
    expect(graph().content('a.txt')).to.equal('edited');
    expect(graph().requests.find((r) => r.method === 'DELETE')?.headers.get('If-Match')).to.equal(eTag);
  });

  it('move to another provider removes the source', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).move('a.txt', 'moved.txt', getFs('fs-sandbox'));
    expect(graph().items.has('a.txt')).to.be.false;
    await getFs('fs-sandbox').rm('moved.txt');
  });

  it('rename that changes only the case keeps the file', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).rename('a.txt', 'A.txt');
    expect(graph().content('A.txt')).to.equal('x');
  });

  it('copy onto itself rejects with IOFail', async () => {
    graph().addFile('a.txt', 'x');
    await expect((await od()).copy('a.txt', 'A.txt')).to.be.rejectedWith(IOFail);
    expect(graph().content('a.txt')).to.equal('x');
  });

  it('rename moves within the drive', async () => {
    graph().addFile('a.txt', 'x');
    await (await od()).rename('a.txt', 'b.txt');
    expect(graph().content('b.txt')).to.equal('x');
  });
});

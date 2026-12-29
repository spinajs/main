import 'mocha';
import { expect } from 'chai';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defaultStoreDir, UsageStore } from '../src/store.js';

describe('usage store', () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'spinajs-usage-store-'));
  });
  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  it('reads a missing file as empty', async () => {
    expect(await new UsageStore(join(tmp, 'none')).read()).to.deep.equal({});
  });

  it('reads a path below a regular file as empty, since no usage.json can be there', async () => {
    await writeFile(join(tmp, 'blocker'), 'a file, not a directory');
    expect(await new UsageStore(join(tmp, 'blocker', 'state')).read()).to.deep.equal({});
  });

  it('writes and reads back, creating the directory', async () => {
    const store = new UsageStore(join(tmp, 'a', 'b'));
    const state = { machineId: 'm-1', noticeShown: true, lastSent: { p: '2026-12-03T10:00:00.000Z' } };
    expect(await store.write(state)).to.equal(true);
    expect(await store.read()).to.deep.equal(state);
  });

  it('answers undefined for a present file that is corrupt, not an object or unreadable', async () => {
    const store = new UsageStore(tmp);
    await writeFile(store.file, '{oops');
    expect(await store.read()).to.equal(undefined);
    await writeFile(store.file, '[1,2]');
    expect(await store.read()).to.equal(undefined);
    await writeFile(store.file, 'null');
    expect(await store.read()).to.equal(undefined);
    await rm(store.file);
    await mkdir(store.file);
    expect(await store.read()).to.equal(undefined);
  });

  it('answers false when the directory cannot be created', async () => {
    await writeFile(join(tmp, 'blocker'), 'a file, not a directory');
    expect(await new UsageStore(join(tmp, 'blocker', 'sub')).write({ noticeShown: true })).to.equal(false);
  });

  it('places the store per platform', () => {
    expect(defaultStoreDir({ APPDATA: 'C:/Users/u/AppData/Roaming' }, 'win32', 'C:/Users/u')).to.equal(join('C:/Users/u/AppData/Roaming', 'spinajs'));
    expect(defaultStoreDir({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/u')).to.equal(join('/x', 'spinajs'));
    expect(defaultStoreDir({}, 'linux', '/home/u')).to.equal(join('/home/u', '.config', 'spinajs'));
    expect(defaultStoreDir({}, 'win32', 'C:/Users/u')).to.equal(join('C:/Users/u', '.config', 'spinajs'));
  });

  it('ignores an empty or relative XDG_CONFIG_HOME', () => {
    expect(defaultStoreDir({ XDG_CONFIG_HOME: '' }, 'linux', '/home/u')).to.equal(join('/home/u', '.config', 'spinajs'));
    expect(defaultStoreDir({ XDG_CONFIG_HOME: 'rel' }, 'linux', '/home/u')).to.equal(join('/home/u', '.config', 'spinajs'));
    expect(defaultStoreDir({ APPDATA: '' }, 'win32', 'C:/Users/u')).to.equal(join('C:/Users/u', '.config', 'spinajs'));
  });
});

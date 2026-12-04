import { beforeAll, describe, expect, it } from 'vitest';

import { packIndex } from '../src/pack/pack-index.ts';
import { inMemoryPackedSource } from '../src/pack/packed-source.ts';
import { DocsIndexNotReadyError, LiveDocs } from '../src/store/live-docs.ts';
import { loadPackedDocs } from '../src/store/load.ts';
import type { LoadedDocs } from '../src/store/memory-store.ts';
import { fixtureDocs, fixtureIndex } from './support/fixture-index.ts';

const PENDING = { commit: 'head123', siteOrigin: 'https://docs.example.com', message: 'Index is still building; retry shortly.' };

let first: LoadedDocs;
let second: LoadedDocs;

beforeAll(async () => {
  first = await fixtureDocs();
  second = await loadPackedDocs(inMemoryPackedSource(packIndex(await fixtureIndex()).files), { commit: 'second' });
});

describe('LiveDocs', () => {
  it('answers with the pending header and refuses store calls before the first index', () => {
    const live = new LiveDocs(PENDING);
    expect(live.current).toBeUndefined();
    expect(live.info).toMatchObject({ commit: 'head123', pageCount: 0, sectionCount: 0, generatedAt: '' });
    expect(live.store.siteOrigin).toBe('https://docs.example.com');
    expect(() => live.store.search('register')).toThrow(DocsIndexNotReadyError);
    expect(() => live.store.getPage('di')).toThrow('Index is still building; retry shortly.');
  });

  it('delegates to the latest index through the same objects', async () => {
    const live = new LiveDocs(PENDING);
    const { store, info } = live;
    live.replace(first);
    expect(await live.ready).toBe(first);
    expect(store.getPage('di')?.id).toBe('di');
    expect(info.commit).toBe(first.info.commit);
    live.replace(second);
    expect(info.commit).toBe('second');
    expect(store.search('singleton')[0]?.pageId).toBe('di/04-lifetimes');
    expect([...store.pages()]).toHaveLength(first.info.pageCount);
  });

  it('changes the refusal message, for example after a failed build', () => {
    const live = new LiveDocs(PENDING);
    live.setPendingMessage('The docs index could not be built: boom.');
    expect(() => live.store.listPackages()).toThrow('could not be built');
  });
});

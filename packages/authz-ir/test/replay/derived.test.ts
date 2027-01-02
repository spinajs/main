import 'mocha';
import { expect } from 'chai';

import { HistoricalTupleSource, StoreUnreadable, TupleSourceGap } from '../../src/index.js';
import type { CurrentItem, HistoryContributor, HistoryEdge, ObjectRef, PolicyIR, RelationDef, RelationName, TupleSubjectRef } from '../../src/index.js';
import { changeLogReplay } from '../fixtures/changelog-ports.js';
import { MemoryChangeLog } from '../fixtures/memory-changelog.js';

const T = new Date('2026-11-17T12:00:00.000Z');
const NOW = new Date(T.getTime() + 3_600_000);
const limits = { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: 6_000, afterMs: 1_000 }, now: () => NOW.getTime() };
const PATH = 'path';
const rejection = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

const ir: PolicyIR = {
  version: 1,
  types: {
    $global: { relations: {}, permissions: {} },
    dir: {
      relations: {
        parent: { allowed: ['dir'], source: { kind: 'ancestor', via: PATH } },
        viewer: { allowed: ['user'], source: { kind: 'tuples', store: 't' } },
      },
      permissions: {},
    },
  },
  permissions: {},
  caveats: {},
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
  opaque: [],
};

/** A directory's parent follows from its slash path; its viewer rows are stored, and none exist. */
class PathParents implements HistoryContributor {
  readonly kind = 'tuple' as const;

  serves(source: RelationDef['source']): boolean {
    return (source.kind === 'ancestor' && source.via === PATH) || source.kind === 'tuples';
  }

  coverageType(): undefined {
    return undefined;
  }

  current(): Promise<CurrentItem<TupleSubjectRef>[]> {
    return Promise.resolve([]);
  }

  currentReverse(): Promise<CurrentItem<ObjectRef>[]> {
    return Promise.resolve([]);
  }

  edges(): HistoryEdge[] {
    return [];
  }

  subjectAt(): undefined {
    return undefined;
  }

  derived(object: ObjectRef, _relation: RelationName, source: RelationDef['source']): TupleSubjectRef[] | undefined {
    if (source.kind !== 'ancestor') return undefined;
    const cut = object.id.lastIndexOf('/');
    if (cut <= 0) throw new StoreUnreadable(`${object.id} has no parent directory`);
    return [{ type: 'dir', id: object.id.slice(0, cut) }];
  }
}

// The log covers nothing: every stored read of this history is a gap.
async function uncovered(): Promise<HistoricalTupleSource> {
  const ports = changeLogReplay(new MemoryChangeLog());
  return new HistoricalTupleSource(ir, T, [new PathParents()], await ports.history(T, ['tuple'], limits), ports.keyState);
}

async function readAll(s: HistoricalTupleSource, object: ObjectRef, relation: RelationName): Promise<TupleSubjectRef[]> {
  const out: TupleSubjectRef[] = [];
  for await (const x of s.read(object, relation)) out.push(x);
  return out;
}

describe('HistoricalTupleSource with a contributor that derives a relation from the object id', () => {
  it('answers it with no history and no coverage, and records the read as current', async () => {
    const s = await uncovered();
    expect(await readAll(s, { type: 'dir', id: 'a/b/c' }, 'parent')).to.deep.equal([{ type: 'dir', id: 'a/b' }]);
    expect(s.reads).to.deep.include({ kind: 'tuple', key: 'dir:a/b/c#parent', origin: 'current' });
    expect(await rejection(readAll(s, { type: 'dir', id: 'a/b/c' }, 'viewer'))).to.be.instanceOf(TupleSourceGap);
  });

  it('makes an id it cannot read a gap, never an empty set', async () => {
    const s = await uncovered();
    expect(await rejection(readAll(s, { type: 'dir', id: 'top' }, 'parent'))).to.be.instanceOf(TupleSourceGap);
    expect(s.reads).to.deep.include({ kind: 'tuple', key: 'dir:top#parent', origin: 'gap', reason: 'top has no parent directory' });
  });
});

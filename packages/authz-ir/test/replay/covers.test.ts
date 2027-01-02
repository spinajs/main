import 'mocha';
import { expect } from 'chai';

import { HistoricalTupleSource } from '../../src/index.js';
import type { CurrentItem, HistoryContributor, HistoryEdge, ObjectRef, PolicyIR, RelationDef, TupleSubjectRef } from '../../src/index.js';
import { changeLogKeyState } from '../fixtures/changelog-ports.js';
import { ReplayHistory } from '../fixtures/history-scan.js';
import { MemoryChangeLog } from '../fixtures/memory-changelog.js';

const T = new Date('2026-11-17T12:00:00.000Z');
const ms = (offset: number): Date => new Date(T.getTime() + offset);
const MIN = 60_000;
const NOW = ms(60 * MIN);
const limits = { maxChanges: 1000, maxKeys: 1000, window: { beforeMs: 6_000, afterMs: 1_000 }, now: () => NOW.getTime() };
const FILE: ObjectRef = { type: 'file', id: 'f:reports/q3.pdf' };
const user = (id: string): TupleSubjectRef => ({ type: 'user', id });

const ir: PolicyIR = {
  version: 1,
  types: { file: { relations: { viewer: { allowed: ['user'], source: { kind: 'resolver', type: 'file', relation: 'viewer' } } }, permissions: {} } },
  permissions: {},
  caveats: {},
  combine: { default: { algorithm: 'deny-overrides' } },
  principal: { ceiling: false, delegation: false, ancestry: 'parent', roles: {} },
  opaque: [],
};

interface Row {
  readonly path: string;
  readonly relation?: string;
  readonly subject: TupleSubjectRef;
}

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && 'path' in v && typeof v.path === 'string' && 'subject' in v && typeof v.subject === 'object';
const pathOf = (o: ObjectRef): string => o.id.slice(o.id.indexOf(':') + 1);
const chain = (path: string): string[] => [...path.split('/').map((_, i, parts) => parts.slice(0, parts.length - i).join('/')), ''];

/** Rows on paths, logged on write; a row on a directory holds for what is under it. */
class PathRows implements HistoryContributor {
  readonly kind = 'tuple' as const;
  readonly rows = new Map<string, Row>();

  constructor(private readonly log: MemoryChangeLog) {}

  serves(source: RelationDef['source']): boolean {
    return source.kind === 'resolver';
  }

  coverageType(): undefined {
    return undefined;
  }

  current(object: ObjectRef, relation: string): Promise<CurrentItem<TupleSubjectRef>[]> {
    const paths = chain(pathOf(object));
    return Promise.resolve([...this.rows].filter(([, r]) => paths.includes(r.path) && (r.relation ?? 'viewer') === relation).map(([key, r]) => ({ key, image: r, subject: r.subject })));
  }

  currentReverse(): Promise<CurrentItem<ObjectRef>[]> {
    return Promise.resolve([]);
  }

  edges(c: { readonly key: string; readonly payload: unknown }): HistoryEdge[] {
    return isRow(c.payload) ? [{ key: c.key, object: { type: 'dir', id: `f:${c.payload.path}` }, relation: c.payload.relation ?? 'viewer', subject: c.payload.subject }] : [];
  }

  subjectAt(image: unknown): TupleSubjectRef | undefined {
    return isRow(image) ? image.subject : undefined;
  }

  async add(key: string, row: Row, at: Date): Promise<void> {
    this.rows.set(key, row);
    await this.log.append([{ kind: 'tuple', op: 'add', key, payload: row, at }]);
  }

  async remove(key: string, at: Date): Promise<void> {
    const row = this.rows.get(key);
    this.rows.delete(key);
    await this.log.append([{ kind: 'tuple', op: 'remove', key, payload: row, at }]);
  }
}

class CoveringPathRows extends PathRows {
  covers(edge: HistoryEdge, object: ObjectRef): boolean {
    return chain(pathOf(object)).includes(pathOf(edge.object));
  }
}

async function readAtT(rows: PathRows, log: MemoryChangeLog): Promise<string[]> {
  const s = new HistoricalTupleSource(ir, T, [rows], await ReplayHistory.load(log, T, ['tuple'], limits), changeLogKeyState);
  const out: string[] = [];
  for await (const x of s.read(FILE, 'viewer')) out.push(x.id);
  return out.sort();
}

async function world(rows: PathRows): Promise<void> {
  await rows.add('r1', { path: 'reports', subject: user('alice') }, ms(-30 * MIN));
  await rows.add('r2', { path: 'reports/q3.pdf', subject: user('bob') }, ms(-30 * MIN));
  await rows.add('r3', { path: 'reports', relation: 'editor', subject: user('carol') }, ms(-30 * MIN));
  await rows.remove('r1', ms(30 * MIN));
  await rows.remove('r3', ms(30 * MIN));
}

describe('HistoricalTupleSource with a contributor that covers the objects under a row', () => {
  it('finds a row on a parent directory, removed after T, in its history', async () => {
    const log = new MemoryChangeLog().cover('tuple', ms(-60 * MIN));
    const rows = new CoveringPathRows(log);
    await world(rows);
    expect(await readAtT(rows, log)).to.deep.equal(['alice', 'bob']);
  });

  it('matches a change to the object it names only, without covers', async () => {
    const log = new MemoryChangeLog().cover('tuple', ms(-60 * MIN));
    const rows = new PathRows(log);
    await world(rows);
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });
});

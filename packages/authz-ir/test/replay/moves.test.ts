import 'mocha';
import { expect } from 'chai';

import { HistoricalTupleSource, StoreUnreadable, TupleSourceGap } from '../../src/index.js';
import type { CurrentItem, HistoryContributor, HistoryEdge, ObjectRef, PolicyIR, RelationDef, RelationName, TupleSubjectRef } from '../../src/index.js';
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
const rejection = (p: Promise<unknown>): Promise<unknown> => p.then(() => undefined, (e: unknown) => e);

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
  readonly subject: TupleSubjectRef;
  readonly relation?: RelationName;
}

interface ReadOf {
  readonly object: ObjectRef;
  readonly relation: RelationName;
}

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && 'path' in v && typeof v.path === 'string' && 'subject' in v && typeof v.subject === 'object';
const pathOf = (o: ObjectRef): string => o.id.slice(o.id.indexOf(':') + 1);
const chain = (path: string): string[] => [...path.split('/').map((_, i, parts) => parts.slice(0, parts.length - i).join('/')), ''];

/** Rows on paths that a move rewrites under the same key, logged as one put with both images, as `fs_acl` is. It ignores the read. */
class MovingRows implements HistoryContributor {
  readonly kind = 'tuple' as const;
  readonly rows = new Map<string, Row>();
  readonly currentReads: string[] = [];

  constructor(private readonly log: MemoryChangeLog) {}

  serves(source: RelationDef['source']): boolean {
    return source.kind === 'resolver';
  }

  coverageType(): undefined {
    return undefined;
  }

  current(object: ObjectRef, relation: RelationName): Promise<CurrentItem<TupleSubjectRef>[]> {
    this.currentReads.push(`${object.type}:${object.id}`);
    const paths = chain(pathOf(object));
    return Promise.resolve([...this.rows].filter(([, r]) => paths.includes(r.path) && (r.relation ?? 'viewer') === relation).map(([key, r]) => ({ key, image: r, subject: r.subject })));
  }

  currentReverse(): Promise<CurrentItem<ObjectRef>[]> {
    return Promise.resolve([]);
  }

  edges(c: { readonly key: string; readonly payload: unknown; readonly before: unknown }): HistoryEdge[] {
    return [c.payload, c.before].filter(isRow).map((r) => ({ key: c.key, object: { type: 'dir', id: `f:${r.path}` }, relation: r.relation ?? 'viewer', subject: r.subject }));
  }

  covers(edge: HistoryEdge, object: ObjectRef): boolean {
    return chain(pathOf(object)).includes(pathOf(edge.object));
  }

  subjectAt(image: unknown, _at: Date, _read?: ReadOf): TupleSubjectRef | undefined {
    return isRow(image) ? image.subject : undefined;
  }

  async add(key: string, row: Row, at: Date): Promise<void> {
    this.rows.set(key, row);
    await this.log.append([{ kind: 'tuple', op: 'add', key, payload: row, at }]);
  }

  move(key: string, path: string, at: Date): Promise<void> {
    return this.update(key, { path }, at);
  }

  async update(key: string, patch: Partial<Row>, at: Date): Promise<void> {
    const before = this.rows.get(key);
    if (before === undefined) throw new Error(`no row ${key}`);
    const after = { ...before, ...patch };
    this.rows.set(key, after);
    await this.log.append([{ kind: 'tuple', op: 'put', key, payload: after, before, at }]);
  }

  async remove(key: string, at: Date): Promise<void> {
    const row = this.rows.get(key);
    if (row === undefined) throw new Error(`no row ${key}`);
    this.rows.delete(key);
    await this.log.append([{ kind: 'tuple', op: 'remove', key, payload: row, at }]);
  }
}

/** The same rows, placed: an image holds on a read only when the read's path chain holds the image's path. */
class PlacingRows extends MovingRows {
  override subjectAt(image: unknown, _at: Date, read?: ReadOf): TupleSubjectRef | undefined {
    if (!isRow(image)) throw new StoreUnreadable('the image holds no row');
    return read === undefined || chain(pathOf(read.object)).includes(image.path) ? image.subject : undefined;
  }
}

function placing(): { log: MemoryChangeLog; rows: PlacingRows } {
  const log = new MemoryChangeLog().cover('tuple', ms(-60 * MIN));
  return { log, rows: new PlacingRows(log) };
}

async function sourceAtT(rows: MovingRows, log: MemoryChangeLog): Promise<HistoricalTupleSource> {
  return new HistoricalTupleSource(ir, T, [rows], await ReplayHistory.load(log, T, ['tuple'], limits), changeLogKeyState);
}

async function idsOf(s: HistoricalTupleSource): Promise<string[]> {
  const out: string[] = [];
  for await (const x of s.read(FILE, 'viewer')) out.push(x.id);
  return out.sort();
}

const readAtT = async (rows: MovingRows, log: MemoryChangeLog): Promise<string[]> => idsOf(await sourceAtT(rows, log));

describe('HistoricalTupleSource with rows that move under their key', () => {
  it('does not read at T a row that moved onto the path after T', async () => {
    const { log, rows } = placing();
    await rows.add('r1', { path: 'other', subject: user('alice') }, ms(-30 * MIN));
    await rows.move('r1', 'reports', ms(30 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal([]);
  });

  it('reads at T a row that moved off the path after T, where it is now', async () => {
    const { log, rows } = placing();
    await rows.add('r2', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r2', 'other', ms(30 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('reads a row moved twice off the path where its last change left it', async () => {
    const { log, rows } = placing();
    await rows.add('r3', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r3', 'other', ms(20 * MIN));
    await rows.move('r3', 'archive', ms(40 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('reads a row moved off the path and then deleted from its history', async () => {
    const { log, rows } = placing();
    await rows.add('r4', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r4', 'other', ms(20 * MIN));
    await rows.remove('r4', ms(40 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('places a row moved off a path and back by its image at T', async () => {
    const { log, rows } = placing();
    await rows.add('r5', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r5', 'other', ms(20 * MIN));
    await rows.move('r5', 'reports', ms(40 * MIN));
    await rows.add('r6', { path: 'other', subject: user('carol') }, ms(-30 * MIN));
    await rows.move('r6', 'reports', ms(20 * MIN));
    await rows.move('r6', 'other', ms(40 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('keeps a row moved within the path chain of the read', async () => {
    const { log, rows } = placing();
    await rows.add('r7', { path: '', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r7', 'reports', ms(30 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('reads one row at T when a row moved onto a path that held an equal row', async () => {
    const { log, rows } = placing();
    await rows.add('r8', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.add('r9', { path: 'other', subject: user('bob') }, ms(-30 * MIN));
    // As `movePath` does: the destination's equal row goes first, then the moved row is updated.
    await rows.remove('r8', ms(30 * MIN));
    await rows.move('r9', 'reports', ms(30 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['bob']);
  });

  it('makes a key it cannot place a recorded gap, never a subject', async () => {
    const { log, rows } = placing();
    await rows.add('r10', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.move('r10', 'other', ms(20 * MIN));
    // A move the changelog never saw: the row is not where its last logged change put it.
    rows.rows.set('r10', { path: 'archive', subject: user('bob') });
    const s = await sourceAtT(rows, log);
    const e = await rejection(idsOf(s));
    expect(e instanceof TupleSourceGap ? [e.known, e.gaps.map((g) => g.key)] : e).to.deep.equal([[], ['r10']]);
    const reads = s.reads.filter((r) => r.key === 'r10');
    expect(reads.map((r) => r.origin)).to.deep.equal(['gap']);
    expect(reads.map((r) => r.reason).join()).to.match(/differs from its last logged change/);
  });

  it('does not read again an object the read looked at, for a row whose relation changed on it', async () => {
    const { log, rows } = placing();
    await rows.add('r11', { path: 'reports', subject: user('bob') }, ms(-30 * MIN));
    await rows.update('r11', { relation: 'editor' }, ms(30 * MIN));
    const s = await sourceAtT(rows, log);
    const e = await rejection(idsOf(s));
    expect(e instanceof TupleSourceGap ? e.gaps.map((g) => g.key) : e).to.deep.equal(['r11']);
    expect(rows.currentReads).to.deep.equal([`${FILE.type}:${FILE.id}`]);
  });

  it('with a contributor that ignores the read counts the arrived row at T, which is why R-03h refused a move', async () => {
    const log = new MemoryChangeLog().cover('tuple', ms(-60 * MIN));
    const rows = new MovingRows(log);
    await rows.add('r1', { path: 'other', subject: user('alice') }, ms(-30 * MIN));
    await rows.move('r1', 'reports', ms(30 * MIN));
    expect(await readAtT(rows, log)).to.deep.equal(['alice']);
  });
});

import 'mocha';
import { expect } from 'chai';
import { RecordingSource, ReplayService, Replayer, StateSource } from '@spinajs/replay';
import type { Recording, ReplayOutcome, StateView } from '@spinajs/replay';

import { HistoryStateSource } from '../src/index.js';
import { ReplayDb, SqliteDoc, failure, world } from './support/db.js';

const recordings = new Map<string, Recording>();

// Set by a test: runs when the replayer starts, before it reads.
let starting: (view: StateView) => void = () => undefined;
// The last replayer's own promise once settled: the service frees the domain's slot only then.
let settled: Promise<string> = Promise.resolve('none');

class DocRecordings extends RecordingSource {
  readonly domain = 'docs';

  load(id: string): Promise<Recording | undefined> {
    return Promise.resolve(recordings.get(id));
  }
}

/**
 * A replayable domain reduced to one read: how many documents ann had at the recording's instant. Its one read is
 * awaited, and the view stops at the replay's signal, so the replayer settles when the replay ends.
 */
class AnnDocs extends Replayer {
  readonly domain = 'docs';

  replay(_recording: Recording, view: StateView): Promise<ReplayOutcome> {
    const run = this.count(view);
    settled = run.then(
      () => 'answered',
      () => 'rejected',
    );
    return run;
  }

  private async count(view: StateView): Promise<ReplayOutcome> {
    starting(view);
    const { rows, gaps } = await view.select('rp_doc_sqlite', { owner: 'ann' });
    return gaps.length > 0 ? { outcome: 'unknown', missing: gaps, divergences: [] } : { outcome: rows.length, missing: [], divergences: [], evidence: 'outcome' };
  }
}

describe('a domain replayed over row history', function () {
  this.timeout(120_000);
  let db: ReplayDb;

  before(async () => {
    db = await ReplayDb.open({
      // A window of 20 ms, which the pauses of the world exceed; one replay of docs at a time, so a slot still taken shows.
      config: { replay: { clockSkewMs: 10, commitLagMs: 10, domains: { docs: { concurrency: 1 } } } },
      register: (c) => {
        c.register(DocRecordings).as(RecordingSource);
        c.register(AnnDocs).as(Replayer);
      },
    });
  });

  after(async () => {
    await db?.close();
  });

  it('is faithful while the rows it read are in the history, and unreplayable after a write past it', async () => {
    await db.reset('sqlite');
    await db.cover(SqliteDoc);
    const at = await world(SqliteDoc);
    recordings.set('r1', { id: 'r1', domain: 'docs', at, now: at, durationMs: 0, outcome: 3, versions: {}, payload: {} });
    expect(await db.resolve(StateSource)).to.be.instanceOf(HistoryStateSource);
    const replay = await db.resolve(ReplayService);
    expect(await replay.replay('docs', 'r1')).to.deep.equal({ id: 'r1', domain: 'docs', replay: 'faithful', evidence: 'outcome', missing: [], divergences: [] });
    await db.driver('sqlite').update().in('rp_doc_sqlite').update({ status: 'edited' }).where('id', 'k1');
    const report = await replay.replay('docs', 'r1');
    expect(report?.replay).to.equal('unreplayable');
    expect(report?.missing.map((m) => `${m.input} ${m.key}`)).to.deep.equal(['rp_doc_sqlite k1']);
  });

  it('settles at the caller abort: the replay rejects with its reason, and the next replay of the domain runs', async () => {
    await db.reset('sqlite');
    await db.cover(SqliteDoc);
    const at = await world(SqliteDoc);
    recordings.set('r2', { id: 'r2', domain: 'docs', at, now: at, durationMs: 0, outcome: 3, versions: {}, payload: {} });
    const replay = await db.resolve(ReplayService);
    const caller = new AbortController();
    const gone = new Error('the client went away');
    starting = () => caller.abort(gone);
    try {
      expect(await failure(replay.replay('docs', 'r2', { signal: caller.signal }))).to.equal(gone);
      expect(await settled).to.equal('rejected');
    } finally {
      starting = () => undefined;
    }
    expect(await replay.replay('docs', 'r2')).to.deep.include({ replay: 'faithful' });
  });
});

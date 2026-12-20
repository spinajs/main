import { expect } from 'chai';
import 'mocha';
import type { ReplayReport } from '@spinajs/authz';

import { nameUnserved, storeSubpaths, unservedReason } from '../src/unserved.js';

const SUBPATHS = ['@spinajs/authz-replay/rebac', '@spinajs/authz-replay/rbac'];
const IMPORT = 'import the @spinajs/authz-replay subpath of the package that keeps it (one of @spinajs/authz-replay/rebac, @spinajs/authz-replay/rbac) in the process; a spinajs command loads it from a file of system.dirs.cli';

const IR = {
  types: {
    doc: {
      relations: {
        editor: { allowed: ['user'], source: { kind: 'tuples', store: 'authz_rebac_tuple' } },
        parent: { allowed: ['folder'], source: { kind: 'column', model: 'Doc', column: 'folder_id' } },
      },
      permissions: {},
    },
    file: { relations: { parent: { allowed: ['dir'], source: { kind: 'ancestor', via: 'fs' } } }, permissions: {} },
  },
};

type Read = ReplayReport['reads'][number];

// As authz-ir reports a relation no registered part serves: a read without a kind.
const unserved = (key: string): Read => ({ key, origin: 'gap', reason: `no history contributor serves ${key}` });

function reportOf(reads: readonly Read[]): ReplayReport {
  return {
    decision: { id: 'd', at: '2026-11-26T10:00:00.000Z', domain: 'root', principal: 'user:u1', permission: 'doc:edit', resource: { type: 'doc', id: 'd1' }, allowed: true, cached: false, policyHash: 'h1', modelVersions: {}, inputsHash: 'h' },
    currentPolicy: false,
    replay: 'unreplayable',
    outcome: { recorded: 'allow', replayed: null },
    inputsHash: { recorded: 'h', replayed: null },
    missing: reads.filter((r) => r.origin === 'gap').map((r) => ({ input: r.kind ?? 'relation', key: r.key, reason: r.reason ?? '' })),
    divergence: [],
    tree: null,
    reads: [...reads],
    limits: { changes: 0, maxChanges: 50000, keys: 0, durationMs: 1 },
  };
}

describe('authz-replay: a relation no part of the process replays', () => {
  const loads: string[] = [];
  const policy =
    (text: string | undefined) =>
    async (hash: string): Promise<string | undefined> => {
      loads.push(hash);
      return text;
    };
  const named = (reads: readonly Read[], text: string | undefined = JSON.stringify(IR)): Promise<ReplayReport> => nameUnserved(reportOf(reads), policy(text), () => SUBPATHS);

  beforeEach(() => {
    loads.length = 0;
  });

  it('names the store and the subpaths to import, in the read and in missing, from the policy of the decision', async () => {
    const report = await named([unserved('doc:d1#editor')]);
    const reason = `no part of this process replays the store authz_rebac_tuple: ${IMPORT}`;
    expect(report.reads[0]?.reason).to.equal(reason);
    expect(report.missing).to.deep.equal([{ input: 'relation', key: 'doc:d1#editor', reason }]);
    expect(loads).to.deep.equal(['h1']);
  });

  it('reads the relation of a reverse read from its label', async () => {
    const report = await named([unserved('doc#editor@user:u1')]);
    expect(report.missing[0]?.reason).to.equal(`no part of this process replays the store authz_rebac_tuple: ${IMPORT}`);
  });

  it('names the model of a column and the ancestry of a file relation', async () => {
    const report = await named([unserved('doc:d2#parent'), unserved('file:a/b.txt#parent')]);
    expect(report.missing.map((m) => m.reason)).to.deep.equal([
      'no part of this process replays the column Doc.folder_id: import the module of its @AccessResource model in the process; a spinajs command loads it from a file of system.dirs.cli',
      `no part of this process replays the ancestry fs: ${IMPORT}`,
    ]);
  });

  it('leaves a served gap, an unknown relation and an unknown type as they are, and reads no policy without an unserved read', async () => {
    const served: Read = { kind: 'tuple', key: 'tuple:doc', origin: 'gap', reason: 'the tuple history starts nowhere' };
    const alone = reportOf([served]);
    expect(await nameUnserved(alone, policy(JSON.stringify(IR)), () => SUBPATHS)).to.equal(alone);
    expect(loads).to.deep.equal([]);
    const report = await named([served, unserved('doc:d1#viewer'), unserved('team:t1#member')]);
    expect(report.missing.map((m) => m.reason)).to.deep.equal(['the tuple history starts nowhere', 'no history contributor serves doc:d1#viewer', 'no history contributor serves team:t1#member']);
  });

  it('leaves the report as it is when the policy is not stored or is not JSON', async () => {
    for (const text of [undefined, '{ not json']) {
      const report = await nameUnserved(reportOf([unserved('doc:d1#editor')]), policy(text), () => SUBPATHS);
      expect(report.missing[0]?.reason).to.equal('no history contributor serves doc:d1#editor');
    }
  });

  it('lists the store subpaths from the exports of the package, and no reason for a source no import serves', () => {
    const own = storeSubpaths();
    expect(own).to.include('@spinajs/authz-replay/rebac');
    expect(own.every((s) => /^@spinajs\/authz-replay\/[a-z]+$/.test(s))).to.equal(true);
    expect(storeSubpaths({ name: '@spinajs/authz-replay', exports: { '.': {}, './rebac': {}, './package.json': './package.json' } })).to.deep.equal(['@spinajs/authz-replay/rebac']);
    expect(unservedReason({ kind: 'self' }, SUBPATHS)).to.equal(undefined);
  });
});

import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractCommands } from '../../src/extractors/commands.js';
import { extractMigrations } from '../../src/extractors/migrations.js';
import { extractQueueMessages } from '../../src/extractors/queue.js';
import { extractSchedules } from '../../src/extractors/schedules.js';
import { extractWorkflows } from '../../src/extractors/workflows.js';
import { createProgramFromTsconfig } from '../../src/program.js';
import { fixtureProgram } from '../helpers/fixture-programs.js';

describe('the decorated classes each extractor lists', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/decorated-shapes/tsconfig.json');
  const ctx = createContext(loaded, 'decorated-shapes', 'test/fixtures/decorated-shapes');
  const shapes = loaded.sourceFiles.find((f) => f.fileName.endsWith('/shapes.ts'));
  if (shapes === undefined) throw new Error('no decorated-shapes/src/shapes.ts');

  it('a class with both @Event and @Job is one job; abstract jobs and events are listed', () => {
    expect(extractQueueMessages(ctx, shapes).map((m) => [m.className, m.kind])).to.deep.equal([
      ['EventThenJob', 'job'],
      ['AbstractJob', 'job'],
      ['AbstractEvent', 'event'],
    ]);
  });

  it('abstract schedules, migrations, commands and workflows are skipped', () => {
    expect(extractSchedules(ctx, shapes).map((s) => s.className)).to.deep.equal(['KeptSchedule']);
    expect(extractMigrations(ctx, shapes).map((m) => m.className)).to.deep.equal(['KeptMigration']);
    expect(extractCommands(ctx, shapes).map((c) => c.className)).to.deep.equal(['KeptCommand']);
    expect(extractWorkflows(ctx, shapes).map((w) => w.className)).to.deep.equal(['KeptFlow']);
  });
});

describe('extractQueueMessages', () => {
  const loaded = fixtureProgram('pkg-basic');
  const ctx = createContext(loaded, 'pkg-basic', 'test/fixtures/pkg-basic');
  const queue = loaded.sourceFiles.find((f) => f.fileName.endsWith('queue.ts'))!;
  const schedule = loaded.sourceFiles.find((f) => f.fileName.endsWith('schedule.ts'))!;

  it('@Event and @Job classes', () => {
    expect(extractQueueMessages(ctx, queue)).to.deep.equal([
      { className: 'UserCreated', kind: 'event', payload: { text: 'UserCreated', schema: 'spinajs/pkg-basic/UserCreated' }, options: { durable: true }, source: { file: 'src/queue.ts', line: 3, col: 1, package: 'pkg-basic' } },
    ]);
    expect(extractQueueMessages(ctx, schedule)).to.deep.equal([
      { className: 'Cleanup', kind: 'job', payload: { text: 'Cleanup', schema: 'spinajs/pkg-basic/Cleanup' }, options: { runAs: 'system' }, source: { file: 'src/schedule.ts', line: 4, col: 1, package: 'pkg-basic' } },
    ]);
  });

  it('payload schemas stop at the framework base', () => {
    extractQueueMessages(ctx, queue);
    extractQueueMessages(ctx, schedule);
    const created = ctx.schemaRegistry.get('spinajs/pkg-basic/UserCreated')!;
    expect(Object.keys(created.properties as object)).to.deep.equal(['userId', 'email']);
    expect(created.required).to.deep.equal(['userId', 'email']);
    expect(created.additionalProperties).to.equal(false);
    const cleanup = ctx.schemaRegistry.get('spinajs/pkg-basic/Cleanup')!;
    expect(Object.keys(cleanup.properties as object)).to.deep.equal(['olderThanDays']);
  });
});

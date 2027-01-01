import { expect } from 'chai';
import {
  defineSchedule,
  getBuiltinDeclarations,
  getScheduleDeclarations,
  registerBuiltinSchedule,
  Schedule,
  ScheduledTask,
  undefineSchedule,
} from '../src/index.js';
import { shippedSchedulerConfig } from './support/config.js';

@Schedule('decorated-sample', { manual: true })
class DecoratedSample extends ScheduledTask {}

class Plain extends ScheduledTask {}

describe('@Schedule declarations', () => {
  after(() => undefineSchedule('decorated-sample'));

  it('records decorated classes', () => {
    const d = getScheduleDeclarations().find((x) => x.name === 'decorated-sample');
    expect(d?.target).to.eq(DecoratedSample);
    expect(d?.options).to.deep.eq({ manual: true });
  });

  it('defines and removes declarations imperatively, keeping duplicates for validation', () => {
    defineSchedule(Plain, 'dup', { every: '1m' });
    defineSchedule(Plain, 'dup', { every: '2m' });
    expect(getScheduleDeclarations().filter((x) => x.name === 'dup')).to.have.length(2);
    undefineSchedule('dup');
    expect(getScheduleDeclarations().filter((x) => x.name === 'dup')).to.have.length(0);
  });

  it('builds builtin declarations from config', () => {
    const unregister = registerBuiltinSchedule((cfg) =>
      cfg.retention.enabled
        ? { name: 'builtin-test', options: { cron: cfg.retention.schedule }, target: Plain, source: 'builtin' }
        : null,
    );
    try {
      const cfg = shippedSchedulerConfig();
      expect(getBuiltinDeclarations(cfg).map((d) => d.name)).to.include('builtin-test');
      expect(
        getBuiltinDeclarations({ ...cfg, retention: { ...cfg.retention, enabled: false } }).map((d) => d.name),
      ).to.not.include('builtin-test');
    } finally {
      unregister();
    }
    expect(getBuiltinDeclarations(shippedSchedulerConfig()).map((d) => d.name)).to.not.include('builtin-test');
  });
});

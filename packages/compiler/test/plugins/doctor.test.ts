import { expect } from 'chai';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DoctorContext } from '@spinajs/compiler-api';
import { DEFAULT_RULES, runDoctor } from '../../src/doctor/index.js';
import { doctorRulesFor } from '../../src/plugins/doctor.js';
import { fixture } from '../doctor/fixture.js';
import { install } from './support.js';

describe('doctor rules of compiler plugins', () => {
  const app = install('rules-app', { '@fixture/rules': 'rules', '@fixture/unbuilt': 'unbuilt', 'unlisted-plugin': 'unlisted' });
  const ctx: DoctorContext = { cwd: app, fileExists: () => true, fragmentMtime: () => undefined, libMtime: () => undefined };

  it('appends the rules of the plugins the app runs to the engine rules', async () => {
    const { rules } = await doctorRulesFor(app);
    expect(rules.slice(0, DEFAULT_RULES.length)).to.deep.equal(DEFAULT_RULES);
    expect(rules.slice(DEFAULT_RULES.length).map((r) => r.code)).to.deep.equal(['FIX900']);
    expect(runDoctor(fixture(), ctx, rules.slice(DEFAULT_RULES.length))).to.deep.equal([{ code: 'FIX900', severity: 'warning', message: 'the app has no models' }]);
  });

  it('returns the load errors and leaves out the notes', async () => {
    const { diagnostics } = await doctorRulesFor(app);
    expect(diagnostics.map((d) => [d.code, d.severity])).to.deep.equal([['PLG002', 'error']]);
    expect(diagnostics[0].message).to.contain('@fixture/unbuilt');
  });

  it('is the engine rules alone for an app without plugins', async () => {
    const { rules, diagnostics } = await doctorRulesFor('test/fixtures/pkg-basic');
    expect(rules).to.deep.equal(DEFAULT_RULES);
    expect(diagnostics).to.deep.equal([]);
  });

  it('runs the engine rules and reports why no plugin was listed when the app root has no package.json', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'spinajs-doctor-'));
    try {
      const { rules, diagnostics } = await doctorRulesFor(empty);
      expect(rules).to.deep.equal(DEFAULT_RULES);
      expect(diagnostics.map((d) => [d.code, d.severity])).to.deep.equal([['PLG006', 'error']]);
      expect(diagnostics[0].message).to.contain('only the built-in rules ran');
    } finally {
      rmSync(empty, { recursive: true });
    }
  });
});

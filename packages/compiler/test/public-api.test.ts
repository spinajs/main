import { expect } from 'chai';
import { summarize } from '../src/doctor/format.js';

describe('the public API of @spinajs/compiler', () => {
  it('exports what other packages import, and nothing else', async () => {
    const api = await import('../src/index.js');
    expect(Object.keys(api).sort()).to.deep.equal(['DEFAULT_RULES', 'NoAppDirs', 'analyzePackage', 'buildAppManifest', 'createDoctorContext', 'formatDiagnostics', 'generateConfigTypes', 'runDoctor', 'summarize']);
  });

  it("exports the doctor's summarize, not the flow pass's of the same name", async () => {
    const api = await import('../src/index.js');
    expect(api.summarize).to.equal(summarize);
  });
});

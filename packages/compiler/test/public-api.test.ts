import { expect } from 'chai';

describe('the public API of @spinajs/compiler', () => {
  it('exports what other packages import, and nothing else', async () => {
    const api = await import('../src/index.js');
    expect(Object.keys(api).sort()).to.deep.equal(['DEFAULT_RULES', 'NoAppDirs', 'analyzePackage', 'buildAppManifest', 'createDoctorContext', 'formatDiagnostics', 'generateConfigTypes', 'runDoctor', 'summarize']);
  });
});

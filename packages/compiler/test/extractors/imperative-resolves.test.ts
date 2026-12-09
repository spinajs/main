import { expect } from 'chai';
import { createContext } from '../../src/context.js';
import { extractServices } from '../../src/extractors/services.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('extractServices: imperative DI.resolve (consumer gap S11)', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/doctor/s11/tsconfig.json');
  const ctx = createContext(loaded, 's11', 'test/fixtures/doctor/s11');
  const file = loaded.sourceFiles.find((f) => f.fileName.endsWith('principal-middleware.ts'))!;

  it('records each resolve with its await state', () => {
    const pm = extractServices(ctx, file).find((s) => s.className === 'PrincipalMiddleware')!;
    expect(pm.imperativeResolves?.map(({ token, method, awaited }) => ({ token, method, awaited }))).to.deep.equal([
      { token: 'AuthzService', method: 'rootService', awaited: false },
      { token: 'AuthzService', method: 'fixed', awaited: true },
    ]);
  });

  it('records the call position', () => {
    const pm = extractServices(ctx, file).find((s) => s.className === 'PrincipalMiddleware')!;
    expect(pm.imperativeResolves?.map((r) => [r.source.file, r.source.line, r.source.col])).to.deep.equal([
      ['src/principal-middleware.ts', 10, 20],
      ['src/principal-middleware.ts', 18, 18],
    ]);
  });
});

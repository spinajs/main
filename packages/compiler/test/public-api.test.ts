import { expect } from 'chai';
import { resolve } from 'node:path';
import ts from 'typescript';
import { summarize } from '../src/doctor/format.js';

describe('the public API of @spinajs/compiler', () => {
  it('exports what other packages import, and nothing else', async () => {
    const api = await import('../src/index.js');
    expect(Object.keys(api).sort()).to.deep.equal(['DEFAULT_RULES', 'ENGINE_STEPS', 'NoAppDirs', 'analyzePackage', 'buildAppManifest', 'createDoctorContext', 'dependencyClosure', 'doctorRulesFor', 'formatDiagnostics', 'generateConfigTypes', 'locatePlugins', 'ownFinding', 'packageMark', 'readOwnPackages', 'runDoctor', 'summarize', 'summaryText']);
  });

  it("exports the doctor's summarize, not the flow pass's of the same name", async () => {
    const api = await import('../src/index.js');
    expect(api.summarize).to.equal(summarize);
  });

  it('exports these types, and no other', () => {
    const index = resolve('src/index.ts');
    const program = ts.createProgram([index], { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, noEmit: true, skipLibCheck: true });
    const checker = program.getTypeChecker();
    const file = program.getSourceFile(index);
    const root = file && checker.getSymbolAtLocation(file);
    if (root === undefined) throw new Error('no module symbol for src/index.ts');
    const isValue = (s: ts.Symbol): boolean => ((s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s).flags & ts.SymbolFlags.Value) !== 0;
    const types = checker
      .getExportsOfModule(root)
      .filter((s) => !isValue(s))
      .map((s) => s.name)
      .sort();
    expect(types).to.deep.equal(['AnalyzeOptions', 'AppDirs', 'BuildAppOptions', 'ConfigDeclarationsOptions', 'ConfigDeclarationsResult', 'DiagnosticSummary', 'DoctorContext', 'DoctorFormat', 'DoctorRule', 'DoctorRules', 'EffectiveDirs', 'EngineStep', 'ManifestPolicy', 'PluginLocation']);
  });
});

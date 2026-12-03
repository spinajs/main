import { expect } from 'chai';
import ts from 'typescript';
// The declaring modules, not `src/index.js` or `src/flow/index.js`: Phase 2's cx-22 cuts the first and deletes the second.
import { createProgramFromTsconfig } from '../../src/program.js';
import { tenantRunOf } from '../../src/flow/authz-effects.js';
import { tenantScopeOf } from '../../src/flow/query-values.js';

const loaded = createProgramFromTsconfig('test/fixtures/tenancy-flow/tsconfig.json');
const { checker } = loaded;

function file(name: string): ts.SourceFile {
  const found = loaded.sourceFiles.find((f) => f.fileName.endsWith(`/src/${name}`));
  if (found === undefined) throw new Error(`no src/${name}`);
  return found;
}

function calls(root: ts.Node): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) out.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return out;
}

const callee = (call: ts.CallExpression): string => (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText());

describe('flow: the markers of the tenancy packages', () => {
  it('reads tenant-scope on the seven acrossTenants declarations of @spinajs/tenancy-orm', () => {
    const across = calls(file('vocabulary.ts')).filter((c) => callee(c) === 'acrossTenants');
    expect(across.map((c) => tenantScopeOf(checker, c))).to.deep.equal(Array<string>(7).fill('all'));
  });

  it('reads tenant-run on runInTenant, runAcrossTenants and forEachTenant of @spinajs/tenancy, and on no other call', () => {
    const runs = calls(file('services.ts')).flatMap((c) => {
      const run = tenantRunOf(c, checker);
      return run === undefined ? [] : [[callee(c), run]];
    });
    expect(runs).to.deep.equal([['runInTenant', 'tenant'], ['runAcrossTenants', 'all'], ['forEachTenant', 'tenant']]);
  });
});

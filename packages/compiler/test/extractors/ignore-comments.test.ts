import { expect } from 'chai';
import ts from 'typescript';
import { createContext } from '../../src/context.js';
import { ignoreCommentsIn } from '../../src/extractors/ignore-comments.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('the line comments of a file', () => {
  it('are read once per analysis, whatever pattern a pass matches against them', () => {
    const ctx = createContext(createProgramFromTsconfig('test/fixtures/helpers/tsconfig.json'), 'helpers', 'test/fixtures/helpers');
    const file = ts.createSourceFile('once.ts', ['// spinajs-authz-ignore AUTHZ001: first', 'const a = 1; // spinajs-tenancy-ignore TEN001: second'].join('\n'), ts.ScriptTarget.Latest);

    expect(ignoreCommentsIn([file], ctx, /^\/\/ spinajs-authz-ignore (\w+): (.*)$/).map((e) => e.reason)).to.deep.equal(['first']);
    const first = ctx.lineComments.get(file);
    expect(first?.map((r) => file.text.slice(r.pos, r.end))).to.deep.equal(['// spinajs-authz-ignore AUTHZ001: first', '// spinajs-tenancy-ignore TEN001: second']);

    expect(ignoreCommentsIn([file], ctx, /^\/\/ spinajs-tenancy-ignore (\w+): (.*)$/).map((e) => e.reason)).to.deep.equal(['second']);
    expect(ctx.lineComments.get(file)).to.equal(first);
  });

  it('keeps the ranges of two files of one name apart', () => {
    const ctx = createContext(createProgramFromTsconfig('test/fixtures/helpers/tsconfig.json'), 'helpers', 'test/fixtures/helpers');
    const a = ts.createSourceFile('src/same.ts', ['const a = 1;', '// spinajs-tenancy-ignore TEN002: in a'].join('\n'), ts.ScriptTarget.Latest);
    const b = ts.createSourceFile('src/same.ts', '// spinajs-tenancy-ignore TEN002: in b', ts.ScriptTarget.Latest);
    const pattern = /^\/\/ spinajs-tenancy-ignore (\w+): (.*)$/;
    expect(ignoreCommentsIn([a, b], ctx, pattern).map((e) => `${e.reason}@${e.source.line}`)).to.deep.equal(['in a@2', 'in b@1']);
  });
});

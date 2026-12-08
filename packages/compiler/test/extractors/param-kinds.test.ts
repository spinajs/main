import { expect } from 'chai';
import type { ParamEntry } from '@spinajs/manifest';
import { createContext } from '../../src/context.js';
import { extractControllers } from '../../src/extractors/controllers.js';
import { createProgramFromTsconfig } from '../../src/program.js';

describe('route argument kinds of @spinajs/http', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const [uploads] = extractControllers(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith('param-kinds.ts'))!);
  const param = (handler: string, name: string): ParamEntry => uploads.routes.find((r) => r.handler === handler)!.params.find((p) => p.name === name)!;

  it('gives a request stream its kind and the whole body, and derives no schema for it', () => {
    expect(param('put', 'body')).to.deep.include({ kind: 'RequestStreamArg', options: { maxBytes: 1024 }, wire: { in: 'body', shape: 'whole' } });
    expect(param('put', 'body').runtimeType).to.not.have.property('schema');
  });

  it('gives a content digest its kind and its header, required only when its options say so', () => {
    expect(param('put', 'digest')).to.deep.include({ kind: 'ContentDigestArg', required: true, wire: { in: 'header', name: 'content-digest', shape: 'value' } });
    expect(param('put', 'loose')).to.deep.include({ kind: 'ContentDigestArg', required: false });
  });

  it('records the string schema @Cookie registers', () => {
    expect(param('put', 'session')).to.deep.include({ kind: 'FromCookie', schema: 'spinajs/unit/UploadsController.put.session' });
    expect(ctx.schemas['spinajs/unit/UploadsController.put.session']).to.deep.equal({ type: 'string' });
  });

  it('describes an argument by the class or the primitive its @Type names', () => {
    expect(param('typed', 'filter').runtimeType).to.deep.include({ text: 'Filter', schema: 'spinajs/unit/Filter' });
    expect(param('typed', 'filter').wire).to.deep.equal({ in: 'query', name: 'filter', shape: 'json' });
    expect(param('typed', 'limit').runtimeType.text).to.equal('number');
    expect(param('typed', 'limit').wire).to.deep.equal({ in: 'query', name: 'limit', shape: 'value' });
    // `BigInt` has a call signature only (review 2026-11-26, CX-0-F4).
    expect(param('typed', 'big').runtimeType.text).to.equal('bigint');
  });
});

describe('route argument kinds of @spinajs/http: the edges of each rule', () => {
  const loaded = createProgramFromTsconfig('test/fixtures/unit/tsconfig.json');
  const ctx = createContext(loaded, 'unit', 'test/fixtures/unit');
  const routesOf = (file: string) => extractControllers(ctx, loaded.sourceFiles.find((f) => f.fileName.endsWith(file))!)[0].routes;
  const [kinds, cases, lookalike] = [routesOf('/param-kinds.ts'), routesOf('param-kinds-cases.ts'), routesOf('param-kinds-lookalike.ts')];
  const param = (routes: typeof kinds, handler: string, name: string): ParamEntry => routes.find((r) => r.handler === handler)!.params.find((p) => p.name === name)!;

  it('derives no schema for a content digest, and keeps a cookie required by its type', () => {
    expect(param(kinds, 'put', 'digest').runtimeType).to.not.have.property('schema');
    expect(param(kinds, 'put', 'session').required).to.equal(true);
  });

  it('reads required from the declared type, not from the type @Type names', () => {
    expect(param(cases, 'put', 'maybe')).to.deep.include({ required: false });
    expect(param(cases, 'put', 'maybe').runtimeType.text).to.equal('Filter');
  });

  it('names Object for a class @Type names that the manifest cannot reference, as the runtime never asks for it', () => {
    expect(param(cases, 'put', 'hidden').runtimeType).to.deep.include({ text: 'Hidden', ref: { package: 'global', file: '', export: 'Object' } });
    expect(param(cases, 'put', 'hidden').runtimeType).to.not.have.property('refProblem');
  });

  it('applies @Type under no other argument decorator, and leaves Array.ofType to the declared type', () => {
    expect(param(cases, 'put', 'bare')).to.deep.include({ kind: 'Decorated' });
    expect(param(cases, 'put', 'bare').runtimeType.text).to.equal('Filter');
    expect(param(cases, 'put', 'list').runtimeType.text).to.equal('Filter[]');
  });

  it('takes the instance type of a constructor whose call returns something else (Date() is a string)', () => {
    expect(param(cases, 'put', 'since').runtimeType.text).to.equal('Date');
  });

  it('keeps a request stream required by its declared type', () => {
    expect(param(kinds, 'put', 'body').required).to.equal(true);
  });

  it('takes @Type only from @spinajs/http: an application decorator of that name changes nothing', () => {
    expect(param(lookalike, 'put', 'local').runtimeType.text).to.equal('string');
  });
});

import { expect } from 'chai';
import type { ParamEntry } from '@spinajs/manifest';
import { createContext, createProgramFromTsconfig, extractControllers } from '../../src/index.js';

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

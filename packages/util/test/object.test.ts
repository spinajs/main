import { expect } from 'chai';
import { isPlainObject, deepCopy, deepFreeze, frozenCopy, isNonEmptyString } from '../src/index.js';

describe('object helpers', () => {
  it('isPlainObject accepts objects, rejects null and arrays', () => {
    expect(isPlainObject({})).to.be.true;
    expect(isPlainObject(null)).to.be.false;
    expect(isPlainObject([])).to.be.false;
    expect(isPlainObject('x')).to.be.false;
  });
  it('isNonEmptyString', () => {
    expect(isNonEmptyString('a')).to.be.true;
    expect(isNonEmptyString('')).to.be.false;
    expect(isNonEmptyString(1)).to.be.false;
  });
  it('deepFreeze handles cycles', () => {
    const v: { self?: unknown; a: { b: number } } = { a: { b: 1 } };
    v.self = v;
    deepFreeze(v);
    expect(Object.isFrozen(v.a)).to.be.true;
  });
  it('frozenCopy clones dates and leaves the source mutable', () => {
    const at = new Date(0);
    const src = { at, list: [{ x: 1 }] };
    const out = frozenCopy(src);
    expect(out).to.not.equal(src);
    expect(out.at).to.not.equal(at);
    expect(out.at.getTime()).to.equal(0);
    expect(Object.isFrozen(out.list[0])).to.be.true;
    expect(Object.isFrozen(src)).to.be.false;
  });
  it('frozenCopy dates refuse setTime and the other setters', () => {
    const { at } = frozenCopy({ at: new Date(5) });
    expect(() => at.setTime(0)).to.throw(TypeError);
    expect(() => at.setUTCFullYear(2000)).to.throw(TypeError);
    expect(at.getTime()).to.equal(5);
    expect(at.toISOString()).to.equal('1970-01-01T00:00:00.005Z');
  });
  it('frozenCopy copies other objects as plain data of their own enumerable properties', () => {
    class Point {
      constructor(public x: number) {}
    }
    const out = frozenCopy({ map: new Map([['k', 1]]), set: new Set([1]), point: new Point(1) }) as unknown as Record<string, unknown>;
    expect(out.map).to.deep.equal({});
    expect(out.set).to.deep.equal({});
    expect(out.point).to.deep.equal({ x: 1 });
    expect(Object.getPrototypeOf(out.point)).to.equal(Object.prototype);
  });
  it('frozenCopy cuts values deeper than maxDepth', () => {
    expect(frozenCopy({ a: { b: 1 } }, 0)).to.deep.equal({ a: undefined });
  });
});

describe('deepCopy', () => {
  class Model {
    Login = 'alice';
  }

  const source = () => ({ roles: ['user'], at: new Date(5), tags: new Set([{ n: 1 }]), quota: new Map([['q', { n: 1 }]]), bare: Object.assign(Object.create(null) as object, { a: [1] }) });

  for (const freeze of [false, true]) {
    it(`copies plain data all the way down, freeze: ${freeze}`, () => {
      const src = source();
      const out = deepCopy(src, { freeze });

      expect(out).to.deep.equal(src);
      for (const key of ['roles', 'at', 'tags', 'quota', 'bare'] as const) expect(out[key]).to.not.equal(src[key]);
      expect(out.quota.get('q')).to.not.equal(src.quota.get('q'));
      expect([...out.tags][0]).to.not.equal([...src.tags][0]);
      expect(Object.getPrototypeOf(out.bare)).to.equal(null);
      for (const part of [out, out.roles, out.quota.get('q'), [...out.tags][0]]) expect(Object.isFrozen(part)).to.equal(freeze);
      expect(Object.isFrozen(src) || Object.isFrozen(src.roles)).to.equal(false);
    });

    it(`shares class instances and functions, and never freezes them, freeze: ${freeze}`, () => {
      const src = { model: new Model(), bytes: Buffer.from('a'), fn: () => 1, fakeDate: Object.create(Date.prototype) as Date };
      const out = deepCopy(src, { freeze });

      for (const key of ['model', 'bytes', 'fn', 'fakeDate'] as const) expect(out[key]).to.equal(src[key]);
      expect(Object.isFrozen(src.model) || Object.isFrozen(src.fn)).to.equal(false);
    });

    it(`gives a cycle and an object reached twice one copy, freeze: ${freeze}`, () => {
      const at = new Date(0);
      const src: { self?: unknown; a: Date; b: Date } = { a: at, b: at };
      src.self = src;
      const out = deepCopy(src, { freeze });

      expect(out.self).to.equal(out);
      expect(out.a).to.equal(out.b);
      expect(out.a).to.not.equal(at);
    });
  }

  it('returns what is frozen all the way down as it is with freeze, and a writable copy without', () => {
    const src = Object.freeze({ roles: Object.freeze(['user']) });

    expect(deepCopy(src, { freeze: true })).to.equal(src);
    const open = deepCopy(src) as { roles: string[] };
    open.roles.push('editor');
    expect(src.roles).to.deep.equal(['user']);
  });

  it('copies what is frozen at the top only', () => {
    const src = Object.freeze({ roles: ['user'] });
    const out = deepCopy(src, { freeze: true });

    expect(out).to.not.equal(src);
    expect(Object.isFrozen(out.roles)).to.equal(true);
    expect(Object.isFrozen(src.roles)).to.equal(false);
  });

  it('keeps a `__proto__` key a plain key, and an invalid Date invalid', () => {
    const src = { data: JSON.parse('{"__proto__":{"admin":true}}') as object, at: new Date(NaN) };
    const out = deepCopy(src);

    expect(Object.hasOwn(out.data, '__proto__')).to.equal(true);
    expect((out.data as { admin?: boolean }).admin).to.equal(undefined);
    expect(out.at).to.not.equal(src.at);
    expect(out.at.getTime()).to.be.NaN;
  });
});

import { expect } from 'chai';
import 'mocha';
import { ModelBase, isModelClass, toSingleLine } from '../src/index.js';

describe('isModelClass', () => {
  class Entity extends ModelBase {}

  it('accepts a model class and its subclasses', () => {
    expect(isModelClass(Entity)).to.eq(true);
    expect(isModelClass(class Child extends Entity {})).to.eq(true);
  });

  it('refuses ModelBase itself, instances, other classes and other values', () => {
    expect(isModelClass(ModelBase)).to.eq(false);
    expect(isModelClass(Object.create(Entity.prototype))).to.eq(false);
    expect(isModelClass(class Other {})).to.eq(false);
    expect(isModelClass(() => 1)).to.eq(false);
    expect(isModelClass(undefined)).to.eq(false);
    expect(isModelClass('Entity')).to.eq(false);
  });
});

describe('toSingleLine', () => {
  it('turns every line terminator into a space', () => {
    expect(toSingleLine('a\nb\r\nc\rd\u2028e\u2029f')).to.eq('a b  c d e f');
  });

  it('leaves text without a terminator alone', () => {
    expect(toSingleLine('a b\tc')).to.eq('a b\tc');
  });
});

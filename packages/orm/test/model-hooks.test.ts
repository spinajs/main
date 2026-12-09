import 'mocha';
import * as chai from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { AfterLoad, ModelHooks } from '../src/model-hooks.js';
import { ModelBase } from '../src/model.js';

const expect = chai.expect;

class Bare extends ModelBase {}

describe('model hook declarations', () => {
  it('refuses @ModelHooks() that names no hook', () => {
    expect(() => ModelHooks()(Bare)).to.throw(InvalidArgument, '@ModelHooks() on Bare names no hook');
  });

  it('refuses a hook method order that is not a finite number', () => {
    expect(() => AfterLoad({ order: Number.NaN })).to.throw(InvalidArgument, '@AfterLoad(): order must be a finite number, got NaN');
  });
});

import { AsyncService, ClassInfo, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { expect } from 'chai';
import 'mocha';
import { resolveListed } from './../src/index.js';

let started: string[] = [];
let bothStarted: Promise<void>;
let release: () => void;

// Ends only when the other one has started, so resolving one after the other never gets past the first.
abstract class NeedsBothStarted extends AsyncService {
  public async resolve() {
    started.push(this.constructor.name);
    if (started.length === 2) release();
    await bothStarted;
  }
}

class SlowFirst extends NeedsBothStarted {
  public async resolve() {
    await super.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

class Second extends NeedsBothStarted {}

class RejectsAsync extends AsyncService {
  public async resolve() {
    throw new Error('no connection');
  }
}

class ThrowsSync {
  constructor() {
    throw new Error('no setting');
  }
}

const listed = (...types: Array<Class<unknown>>) => types.map((type) => Object.assign(new ClassInfo<unknown>(), { file: `${type.name}.js`, name: type.name, type, instance: undefined }));
const fail = (err: unknown) => {
  throw err;
};

describe('resolveListed', () => {
  beforeEach(() => {
    DI.clearCache();
    started = [];
    bothStarted = new Promise((resolve) => (release = resolve));
  });

  it('starts the listed async services together and keeps the list order', async () => {
    const resolved = await resolveListed(listed(SlowFirst, Second), fail);

    expect(started).to.eql(['SlowFirst', 'Second']);
    expect(resolved.map((ci) => ci.name)).to.eql(['SlowFirst', 'Second']);
    expect(resolved[0].instance).to.be.instanceOf(SlowFirst);
  });

  it('reports and drops each class that cannot be resolved', async () => {
    const errors: string[] = [];

    const resolved = await resolveListed(listed(ThrowsSync, RejectsAsync, ClassInfo), (err, ci) => errors.push(`${ci.name}: ${(err as Error).message}`));

    expect(resolved.map((ci) => ci.name)).to.eql(['ClassInfo']);
    expect(errors).to.eql(['ThrowsSync: no setting', 'RejectsAsync: no connection']);
  });
});

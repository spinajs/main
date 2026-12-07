import { DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { ModelBase, ModelHook } from '@spinajs/orm';
import type { ModelBulkContext, ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import * as chai from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowTag } from './uowFixture.js';

const expect = chai.expect;

const BUILT: string[] = [];
const ASKED: string[] = [];
const CALLS: string[] = [];
const CONDITIONS: string[] = [];

class TagByWhen extends ModelHook {
  constructor() {
    super();
    BUILT.push('when');
  }

  public beforeInsert(ctx: ModelRowContext): void {
    CALLS.push(`when:${ctx.model.name}`);
  }

  public beforeBulk(ctx: ModelBulkContext): void {
    CALLS.push(`when:bulk:${ctx.model.name}`);
  }

  public afterLoad(ctx: ModelRowContext): void {
    CALLS.push(`when:load:${ctx.model.name}`);
  }
}

class Bound extends ModelHook {
  public beforeInsert(ctx: ModelRowContext): void {
    CALLS.push(`bound:${ctx.model.name}`);
  }
}

class TagByAppliesTo extends ModelHook {
  constructor() {
    super();
    BUILT.push('appliesTo');
  }

  public appliesTo(model: Class<ModelBase>): boolean {
    ASKED.push(`appliesTo:${model.name}`);
    return model === UowTag;
  }

  public beforeInsert(ctx: ModelRowContext): void {
    CALLS.push(`appliesTo:${ctx.model.name}`);
  }
}

class TagByBoth extends ModelHook {
  constructor() {
    super();
    BUILT.push('both');
  }

  public appliesTo(model: Class<ModelBase>): boolean {
    ASKED.push(`both:${model.name}`);
    return model === UowTag;
  }

  public beforeInsert(ctx: ModelRowContext): void {
    CALLS.push(`both:${ctx.model.name}`);
  }
}

const tagOnly = (model: ModelHookTarget): boolean => {
  CONDITIONS.push(model.name);
  return model === UowTag;
};

const tagOrClient = (model: ModelHookTarget): boolean => model === UowTag || model === UowClient;

describe('model hooks registered for some models (sqlite)', function () {
  this.timeout(20000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    BUILT.length = 0;
    ASKED.length = 0;
    CALLS.length = 0;
    CONDITIONS.length = 0;
    await bootUow();
  });

  afterEach(() => {
    for (const hook of [TagByWhen, TagByAppliesTo, TagByBoth]) DI.unregister(hook);
    DI.clearCache();
  });

  it('writes and loads with no hook class registered', async () => {
    expect(DI.check(ModelHook)).to.eq(false);

    await new UowTag({ Name: 'a' }).insert();
    await UowTag.insert({ Name: 'b' });

    expect(await UowTag.all()).to.have.length(2);
  });

  it('neither builds nor runs a when hook for the writes of another model', async () => {
    DI.register(TagByWhen).as(ModelHook, { when: tagOnly });

    await new UowClient({ Name: 'a' }).insert();
    await UowClient.insert({ Name: 'b' });

    expect(BUILT).to.deep.eq([]);
    expect(CALLS).to.deep.eq([]);
  });

  it('runs a when hook for the row and bulk writes of its model', async () => {
    DI.register(TagByWhen).as(ModelHook, { when: tagOnly });

    await new UowTag({ Name: 'a' }).insert();
    await UowTag.insert({ Name: 'b' });

    expect(BUILT).to.deep.eq(['when']);
    expect(CALLS).to.deep.eq(['when:UowTag', 'when:bulk:UowTag']);
  });

  it('asks the condition once per model of a write, not once per row', async () => {
    DI.register(TagByWhen).as(ModelHook, { when: tagOnly });

    await UowTag.insert([new UowTag({ Name: 'a' }), new UowTag({ Name: 'b' }), new UowTag({ Name: 'c' })]);

    expect(CONDITIONS).to.deep.eq(['UowTag']);
    expect(CALLS).to.deep.eq(['when:UowTag', 'when:UowTag', 'when:UowTag']);
  });

  it('builds a hook without when for every write and lets its appliesTo pick the models', async () => {
    DI.register(TagByAppliesTo).as(ModelHook);

    await new UowClient({ Name: 'a' }).insert();
    await new UowTag({ Name: 'b' }).insert();

    expect(BUILT).to.deep.eq(['appliesTo']);
    expect(ASKED).to.deep.eq(['appliesTo:UowClient', 'appliesTo:UowTag']);
    expect(CALLS).to.deep.eq(['appliesTo:UowTag']);
  });

  it('asks appliesTo of a hook that has both only for the models its when accepts', async () => {
    DI.register(TagByBoth).as(ModelHook, { when: tagOrClient });

    await new UowOrder({ Total: 1 }).insert();
    expect(BUILT).to.deep.eq([]);

    await new UowClient({ Name: 'a' }).insert();
    await new UowTag({ Name: 'b' }).insert();

    expect(ASKED).to.deep.eq(['both:UowClient', 'both:UowTag']);
    expect(CALLS).to.deep.eq(['both:UowTag']);
  });

  it('runs afterLoad of a when hook for a select of its model only', async () => {
    DI.register(TagByWhen).as(ModelHook, { when: tagOnly });
    await UowClient.insert({ Name: 'a' });

    expect(await UowClient.all()).to.have.length(1);
    expect(BUILT).to.deep.eq([]);

    await UowTag.insert({ Name: 'b' });
    CALLS.length = 0;
    expect(await UowTag.all()).to.have.length(1);
    expect(CALLS).to.deep.eq(['when:load:UowTag']);
  });

  it('runs a hook bound as a value, with no hook class registered', async () => {
    DI.register(new Bound()).asValue('ModelHook');
    try {
      expect(DI.check(ModelHook)).to.eq(false);
      await new UowTag({ Name: 'a' }).insert();
    } finally {
      DI.uncache('ModelHook');
    }
    expect(CALLS).to.deep.eq(['bound:UowTag']);
  });
});

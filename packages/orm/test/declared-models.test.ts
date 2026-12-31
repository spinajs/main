import 'mocha';
import { expect } from 'chai';
import { ClassInfo, DI, Injectable, token } from '@spinajs/di';
import type { Constructor, IContainer } from '@spinajs/di';
import { DeclaredModels, Model, ModelBase, Orm, extractDecoratorDescriptor, extractModelDescriptor } from '../src/index.js';
import type { IModelDescriptor, ModelDeclaration } from '../src/index.js';

interface Label extends ModelDeclaration {
  readonly text: string;
}

const LABELS = Symbol('labels');
const LABELLED = token<ModelBase>('__labelled_test_models__');

function Labelled(text: string): ClassDecorator {
  return extractDecoratorDescriptor((descriptor: IModelDescriptor, target: Constructor<ModelBase>) => {
    Reflect.set(descriptor, LABELS, { model: target, text });
    DI.register(target).asToken(LABELLED);
  }) as ClassDecorator;
}

@Model('declared_base')
@Labelled('base')
class LabelBase extends ModelBase {}

@Model('declared_copy')
class LabelCopy extends LabelBase {}

@Model('declared_own')
@Labelled('own')
class LabelOwn extends LabelBase {}

class LabelUndecorated extends LabelOwn {}

@Model('declared_plain')
class LabelNone extends ModelBase {}

class LabelledModels extends DeclaredModels<Label, ReadonlyMap<object, string | undefined>> {
  public built = 0;

  protected readonly Recorded = LABELLED;

  public textOf(model: unknown): string | undefined {
    return this.index()?.get(model as object) ?? this.declared(model)?.text;
  }

  public tables(): (string | undefined)[] {
    return this.classes().map((model) => extractModelDescriptor(model)?.TableName);
  }

  protected declarationOn(descriptor: IModelDescriptor): Label | undefined {
    return Reflect.get(descriptor, LABELS) as Label | undefined;
  }

  protected createIndex(models: readonly object[]): ReadonlyMap<object, string | undefined> {
    this.built++;
    return new Map(models.map((model) => [model, this.declared(model)?.text]));
  }

  protected unlisted(model: object, listed: readonly object[]): Error {
    return new Error(`${(model as Constructor<ModelBase>).name} is missing among ${listed.length}`);
  }
}

let listed: Constructor<ModelBase>[] = [];

@Injectable()
class ListedOrm extends Orm {
  public override async resolve(): Promise<void> {
    this.Models = listed.map((type) => Object.assign(new ClassInfo<ModelBase>(), { file: '', name: type.name, type }));
  }
}

describe('DeclaredModels', () => {
  let container: IContainer;
  let models: LabelledModels;

  beforeEach(async () => {
    container = DI.child();
    container.register(ListedOrm).as(Orm);
    models = await container.resolve(LabelledModels);
  });

  it('answers the nearest declaration, not the copy a subclass holds', () => {
    expect([LabelBase, LabelCopy, LabelOwn, LabelUndecorated, LabelNone, 'text'].map((model) => models.textOf(model))).to.deep.eq(['base', 'base', 'own', 'own', undefined, undefined]);
  });

  it('knows every registered model before the Orm resolved, and builds no index then', () => {
    expect(models.tables()).to.include.members(['declared_base', 'declared_copy', 'declared_own', 'declared_plain']);
    models.textOf(LabelBase);
    expect(models.built).to.eq(0);
  });

  it('indexes the models of the Orm once', async () => {
    listed = [LabelBase, LabelOwn, LabelNone];
    await container.resolve(Orm);

    expect(models.textOf(LabelOwn)).to.eq('own');
    expect(models.textOf(LabelNone)).to.eq(undefined);
    expect(models.tables()).to.deep.eq(['declared_base', 'declared_own', 'declared_plain']);
    expect(models.built).to.eq(1);
  });

  it('refuses a declared class with a table that the Orm does not list', async () => {
    listed = [LabelBase, LabelNone];
    await container.resolve(Orm);

    expect(() => models.textOf(LabelBase)).to.throw('LabelOwn is missing among 2');
  });

  it('checks the declared classes again when one is added after the index was built', async () => {
    listed = [LabelBase, LabelOwn];
    await container.resolve(Orm);
    expect(models.textOf(LabelBase)).to.eq('base');

    @Model('declared_late')
    @Labelled('late')
    class LabelLate extends ModelBase {}
    try {
      expect(() => models.textOf(LabelBase)).to.throw('LabelLate is missing among 2');
    } finally {
      DI.unregister(LabelLate);
    }
  });
});

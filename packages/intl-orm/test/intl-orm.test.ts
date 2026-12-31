import 'mocha';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import { Configuration } from '@spinajs/configuration';

import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { SelectQueryBuilder } from '@spinajs/orm';
import type { IBuilder } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { DI } from '@spinajs/di';

import { TestConfiguration } from './common.js';
import { Test } from './models/Test.js';
import { DbTranslationSource, IntlModelRelation, IntlQueryMiddleware, IntlResource } from '../src/index.js';
import { AsyncLocalStorage } from 'async_hooks';
import { Test2 } from './models/Test2.js';
import { Untranslated } from './models/Untranslated.js';
import { Related } from './models/Related.js';
import './migrations/Test_2022_06_28_01_13_00.js';
import sinon from 'sinon';

chai.use(chaiAsPromised);

describe('ORM intl tests', function () {
  this.timeout(60 * 10000);

  before(async () => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await migrateTestDatabase();
  });

  afterEach(async () => {
    DI.clearCache();
    sinon.restore();
  });

  it('Should not execute translation or raw queries', async () => {
    const spy = sinon.spy(SelectQueryBuilder.prototype as any, 'translate');

    await Test.all();

    expect(spy.calledOnce).to.be.false;
  });

  it('Shoult not load translation until asked on model', async () => {
    const spy = sinon.spy(SelectQueryBuilder.prototype as any, 'translate');

    await Test.all();

    expect(spy.calledOnce).to.be.false;

    await Test.query().translate('en_GB');

    expect(spy.calledOnce).to.be.true;
  });

  it('Should load translation for model', async () => {
    const result = await Test.where('Id', 1).translate('en_GB').first();
    expect(result).to.be.not.null;
    expect(result.Text).to.eq('hello');
  });

  it('Should load translation for multiple models', async () => {
    const result = await Test.where('Id', '>', 0).translate('en_GB');
    expect(result).to.be.not.null;
    expect(result).to.be.an('array');
    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');
  });

  it('Should translate populated one to many data', async () => {
    const result = await Test.where('Id', '>', 0).populate('Data').translate('en_GB');

    expect(result).to.be.not.null;
    expect(result).to.be.an('array');
    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');

    expect(result[0].Data[0].Text).to.eq('one');
    expect(result[1].Data[0].Text).to.eq('two');
  });

  it('Should translate when using async storage', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run(
      {
        language: 'en_GB',
      },
      async () => {
        return await Test.where('Id', '>', 0).populate('Data');
      },
    );

    expect(result).to.be.not.null;
    expect(result).to.be.an('array');
    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');

    expect(result[0].Data[0].Text).to.eq('one');
    expect(result[1].Data[0].Text).to.eq('two');
  });

  it('Should not translate a model without translated columns or relations', async () => {
    const spy = sinon.spy(SelectQueryBuilder.prototype as any, 'translate');
    const store = DI.resolve(AsyncLocalStorage);

    const result = await store.run({ language: 'en_GB' }, async () => Untranslated.all());

    expect(spy.called).to.be.false;
    expect(result.map((r) => r.Text)).to.deep.eq(['owner2 witaj']);
  });

  it('Should save translations', async () => {
    let result = await Test.where('Id', 1).first();

    result.setLanguage('en_US');
    result.Text = 'hello from us';

    await result.update();

    result.Text = 'hello from us 1';
    await result.update();

    result = await Test.where('Id', 1).translate('en_US').first();

    expect(result.Text).to.eq('hello from us 1');

    result = await Test.where('Id', 1).first();
    expect(result.Text).to.eq('witaj');
  });

  it('Should save translation from update data', async () => {
    const result = await Test.where('Id', 1).first();

    result.setLanguage('en_US');
    await result.update({ Text: 'hello from data' });

    expect((await Test.where('Id', 1).translate('en_US').first()).Text).to.eq('hello from data');
    expect((await Test.where('Id', 1).first()).Text).to.eq('witaj');
  });

  it('a model never loaded writes no translation for a translated column it does not hold', async () => {
    const spy = sinon.spy(SqliteOrmDriver.prototype, 'executeOnDb');
    const result = new Test({ Id: 1 });
    result.setLanguage('en_GB');

    await result.update();

    const translationWrites = spy.args.filter((a) => /intl_resources/.test(String(a[0])) && !/^SELECT/i.test(String(a[0])));
    expect(translationWrites).to.deep.eq([]);
    expect((await Test.where('Id', 1).translate('en_GB').first()).Text).to.eq('hello');
  });

  it('a model never loaded still saves the translation it was given', async () => {
    const result = new Test({ Id: 1, Text: 'hi' });
    result.setLanguage('en_GB');

    await result.update();

    expect((await Test.where('Id', 1).translate('en_GB').first()).Text).to.eq('hi');
    expect((await Test.where('Id', 1).first()).Text).to.eq('witaj');
  });

  it('a model never loaded writes the null it was given for a translated column', async () => {
    const result = new Test({ Id: 1 });
    result.setLanguage('en_GB');

    await result.update({ Text: null });

    const [row] = await IntlResource.where({ ResourceId: 1, Resource: 'Test', Column: 'Text', Lang: 'en_GB' });
    expect(row.Value).to.eq(null);
    expect((await Test.where('Id', 1).first()).Text).to.eq('witaj');
  });

  it('update(data) under a non-default language takes only columns and relations', async () => {
    const result = await Test.where('Id', 1).first();
    result.setLanguage('en_US');
    await result.update({ Text: 'hello again', Extra: 1 } as any);

    expect(Reflect.get(result, 'Extra')).to.be.undefined;
    expect((await Test.where('Id', 1).translate('en_US').first()).Text).to.eq('hello again');
  });

  it('Should not translate when store sets noTranslate', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run({ language: 'en_GB', noTranslate: true }, async () => {
      return await Test.where('Id', 1).first();
    });

    expect(result.Text).to.eq('witaj');
  });

  it('Should query models without translated columns under non-default language', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run({ language: 'en_GB' }, async () => {
      return await DI.resolve(DbTranslationSource).load();
    });

    expect(result['en_US']['hello world']).to.be.eq('bla bla');
  });

  it('Should save translations automatically', async () => {
    let result = await Test.where('Id', 1).first();

    const store = DI.resolve(AsyncLocalStorage);
    await store.run(
      {
        language: 'en_US',
      },
      async () => {
        result.Text = 'hello from us';
        await result.update();

        result.Text = 'hello from us 1';
        await result.update();
      },
    );

    result = await Test.where('Id', 1).translate('en_US').first();

    expect(result.Text).to.eq('hello from us 1');

    result = await Test.where('Id', 1).first();
    expect(result.Text).to.eq('witaj');
  });

  it('Should translate belongsTo relation automatically', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run(
      {
        language: 'en_GB',
      },
      async () => {
        return await Test2.where('Id', '>', 0).populate('Owner');
      },
    );

    expect(result).to.be.not.null;
    expect(result).to.be.an('array');

    expect(result![0]!.Owner.Value.Text).to.eq('owner hello');
  });

  it('Should translate the relation of a model without translated columns automatically', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run({ language: 'en_GB' }, async () => await Related.where('Id', '>', 0).populate('Owner'));

    expect(result[0].Text).to.eq('witaj');
    expect(result[0].Owner.Value?.Text).to.eq('owner hello');
  });

  it('a select builder holds IntlQueryMiddleware only for a model it may translate', () => {
    const holds = (query: Pick<IBuilder<unknown>, 'QueryMiddlewares'>) => query.QueryMiddlewares.some((m) => m instanceof IntlQueryMiddleware);

    expect(holds(Test.query())).to.eq(true);
    expect(holds(Related.query())).to.eq(true);
    expect(holds(Untranslated.query())).to.eq(false);
  });

  it('beforeQueryExecution still skips a model the registration condition leaves out', () => {
    const selectOf = (query: unknown): SelectQueryBuilder => {
      if (query instanceof SelectQueryBuilder) return query;
      throw new Error('not a select builder');
    };
    const middleware = DI.resolve(IntlQueryMiddleware);
    const untranslated = selectOf(Untranslated.query());
    const translated = selectOf(Test.query());

    DI.resolve(AsyncLocalStorage).run({ language: 'en_GB' }, () => {
      middleware.beforeQueryExecution(untranslated);
      middleware.beforeQueryExecution(translated);
    });

    expect(untranslated.Context.intl?.translated).to.eq(undefined);
    expect(translated.Context.intl?.translated).to.eq(true);
  });

  it('Should translate belongsTo relation nested automatically', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run(
      {
        language: 'en_GB',
      },
      async () => {
        const query = Test2.where('Id', '>', 0).populate('Owner', function () {
          this.populate('Owner');
        });

        return await query;
      },
    );

    expect(result).to.be.not.null;
    expect(result).to.be.an('array');

    expect(result![0]!.Owner.Value.Text).to.eq('owner hello');
    expect(result![0]!.Owner.Value.Owner.Value!.Text).to.eq('owner2 hello');
  });

  it('Should load translations for entity', async () => {
    const result = await Test.where('Id', 1).first();
    await result.translate('en_GB');

    expect(result.Text).to.eq('hello');
  });

  it('Should load from translations source', async () => {
    const source = DI.resolve(DbTranslationSource);
    const result = await source.load();

    expect(result['en_US']['hello world']).to.be.eq('bla bla');
    expect(result['de_DE']['hello world']).to.be.eq('bla bla german');
  });

  it('a clone of a translated query is translated, once', async () => {
    const query = Test.where('Id', '>', 0);
    expect(query.translate('en_GB')).to.eq(query);
    const copy = query.clone();

    expect(copy.Context.intl?.translated).to.eq(true);
    expect(copy.translate('en_GB')).to.eq(copy);
    expect(copy.Relations.filter((r) => r instanceof IntlModelRelation)).to.have.length(1);

    const result = await copy;
    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');
  });

  it('a clone of an executed translated query is translated', async () => {
    const query = Test.where('Id', '>', 0);
    query.translate('en_GB');
    await query;

    const result = await query.clone();
    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');
  });

  it('a clone of an executed query translated from async storage is translated', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const result = await store.run({ language: 'en_GB' }, async () => {
      const query = Test.where('Id', '>', 0);
      await query;
      return await query.clone();
    });

    expect(result[0].Text).to.eq('hello');
    expect(result[1].Text).to.eq('world');
  });

  it('leaves a query with Context.intl.translate false, and its clones, untranslated', async () => {
    const store = DI.resolve(AsyncLocalStorage);
    const texts = await store.run({ language: 'en_GB' }, async () => {
      const query = Test.where('Id', 1);
      query.Context.intl = { translate: false };
      const copy = query.clone();
      return [(await query)[0].Text, (await copy)[0].Text];
    });

    expect(texts).to.deep.eq(['witaj', 'witaj']);
  });

  it('translate() does not change a clone taken before it', async () => {
    const query = Test.where('Id', 1);
    query.Context.intl = { translate: false };
    const copy = query.clone();
    query.translate('en_GB');

    expect(copy.Context.intl).to.deep.eq({ translate: false });
    expect([(await query)[0].Text, (await copy)[0].Text]).to.deep.eq(['hello', 'witaj']);
  });
});

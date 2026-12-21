import 'mocha';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import { expect } from 'chai';
import sinon from 'sinon';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { OptimisticLockError, OrmException, QueryMiddleware, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';

import { TestConfiguration } from './common.js';
import { IntlResource } from '../src/index.js';
import { HookedArticle, hookedTitle, StampedArticle, updateHookCalls, VersionedArticle } from './models/HookedArticle.js';
import './migrations/Test_2022_06_28_01_13_00.js';
import './migrations/UpdateHooks_2026_12_08_00_00_00.js';

chai.use(chaiAsPromised);

/** The row every UPDATE is narrowed to while `id` is set, as a tenancy or authorization middleware narrows it. */
const scope: { id?: number } = {};

class NarrowsUpdates extends QueryMiddleware {
  public afterQueryCreation(query: QueryBuilder): void {
    if (scope.id !== undefined && query instanceof UpdateQueryBuilder) query.where('Id', scope.id);
  }
}

/** The UPDATE statements sent for `table` while `fn` runs. */
async function updatesOf(table: string, fn: () => Promise<unknown>): Promise<string[]> {
  const spy = sinon.spy(SqliteOrmDriver.prototype, 'executeOnDb');
  try {
    await fn();
  } finally {
    spy.restore();
  }
  return spy.args.map((a) => String(a[0])).filter((sql) => /^UPDATE\b/i.test(sql) && sql.includes(table));
}

async function translationsOf(resource: string, id: number) {
  const rows = await IntlResource.where({ Resource: resource, ResourceId: id });
  return Object.fromEntries(rows.map((r) => [`${r.Lang}.${r.Column}`, r.Value]));
}

describe('update() of a @Translatable() model in a non-default language', function () {
  this.timeout(60 * 1000);

  before(() => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
    DI.register(NarrowsUpdates).as(QueryMiddleware);
  });

  beforeEach(async () => {
    await migrateTestDatabase();
    updateHookCalls.before = 0;
    updateHookCalls.after = 0;
    hookedTitle.value = undefined;
    scope.id = undefined;
  });

  afterEach(() => {
    scope.id = undefined;
    DI.clearCache();
    sinon.restore();
  });

  it('runs the update hooks once and writes the untranslated column to the row', async () => {
    const article = await HookedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');

    await article.update({ Title: 'title', Body: 'body' });

    expect(updateHookCalls).to.deep.eq({ before: 1, after: 1 });
    const row = await HookedArticle.where('Id', 1).first();
    expect(row.Title).to.eq('tytul');
    expect(row.Body).to.eq('body');
    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
    expect(article.Title).to.eq('title');
    expect(article.IsDirty).to.eq(false);
  });

  it('a translation-only update of a model without @UpdatedAt sends an UPDATE that changes nothing and runs the update hooks once', async () => {
    const article = await HookedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    article.Title = 'title';

    let result: unknown;
    const updates = await updatesOf('hooked_article', async () => (result = await article.update()));

    expect(updates).to.deep.eq(['UPDATE `hooked_article` SET `Title` = `Title` WHERE `Id` = ?']);
    expect((await HookedArticle.where('Id', 1).first()).Title).to.eq('tytul');
    expect(updateHookCalls).to.deep.eq({ before: 1, after: 1 });
    expect(result).to.deep.include({ RowsAffected: 1 });
    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
  });

  it("a before-update hook's edit of a translated column is saved as the translation", async () => {
    const article = await HookedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    article.Title = 'title';
    hookedTitle.value = 'hooked';

    await article.update();

    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'hooked' });
    expect((await HookedArticle.where('Id', 1).first()).Title).to.eq('tytul');
  });

  it('save() stores the translation and keeps the default text of the row', async () => {
    const article = await HookedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    article.Title = 'title';
    article.Body = 'body';

    await article.save();

    const row = await HookedArticle.where('Id', 1).first();
    expect(row.Title).to.eq('tytul');
    expect(row.Body).to.eq('body');
    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
    expect(updateHookCalls).to.deep.eq({ before: 1, after: 1 });
  });

  it('a translation-only update of a model with @UpdatedAt writes UpdatedAt alone and runs the hook once', async () => {
    const article = await StampedArticle.where('Id', 1).first();
    const stampedBefore = article.UpdatedAt;
    article.setLanguage('en_GB');
    article.Title = 'title';

    const updates = await updatesOf('stamped_article', () => article.update());

    expect(updates).to.have.length(1);
    expect(updates[0]).to.contain('UpdatedAt');
    expect(updates[0]).to.not.contain('Title');
    expect(updateHookCalls.before).to.eq(1);
    const row = await StampedArticle.where('Id', 1).first();
    expect(row.Title).to.eq('tytul');
    expect(row.UpdatedAt.toMillis()).to.be.greaterThan(stampedBefore.toMillis());
    expect(await translationsOf('StampedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
  });

  it('reports the UPDATE of a deleted row as it is, not as a translation-only write', async () => {
    const article = await StampedArticle.where('Id', 1).first();
    await StampedArticle.destroy(1);
    article.setLanguage('en_GB');
    article.Title = 'title';

    expect(await article.update()).to.deep.include({ RowsAffected: 0 });
    expect(await translationsOf('StampedArticle', 1)).to.deep.eq({});
  });

  it('refuses a model without its key value as the default language does', async () => {
    const inDefault = new HookedArticle({ Title: 'tytul', Body: 'tresc' });
    const defaultError = await inDefault.update().then(
      () => null,
      (err: unknown) => err,
    );
    expect(defaultError).to.be.instanceOf(OrmException);

    const translated = new HookedArticle({ Title: 'title', Body: 'body' });
    translated.setLanguage('en_GB');

    await expect(translated.update()).to.be.rejectedWith(OrmException, (defaultError as OrmException).message);
    expect(updateHookCalls.before).to.eq(0);
  });

  it('writes an untranslated column set to undefined as NULL, as the base update() does', async () => {
    const article = await HookedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    article.Body = undefined;

    let result: unknown;
    const updates = await updatesOf('hooked_article', async () => (result = await article.update()));

    expect(updates).to.have.length(1);
    expect(updates[0]).to.contain('Body');
    expect(result).to.deep.include({ RowsAffected: 1 });
    expect((await HookedArticle.where('Id', 1).first()).Body).to.eq(null);
  });

  it('keeps the translations of two languages and the default text of the row', async () => {
    const article = await HookedArticle.where('Id', 1).first();

    article.setLanguage('de_DE');
    article.Title = 'Titel';
    await article.update();

    article.setLanguage('fr_FR');
    article.Title = 'titre';
    article.Body = 'corps';
    await article.update();

    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'de_DE.Title': 'Titel', 'fr_FR.Title': 'titre' });
    const row = await HookedArticle.where('Id', 1).first();
    expect(row.Title).to.eq('tytul');
    expect(row.Body).to.eq('corps');
  });

  it('leaves the translated column out of the row for a model that was never loaded', async () => {
    const article = new HookedArticle({ Id: 1, Title: 'title', Subtitle: 'subtitle', Body: 'body' });
    article.setLanguage('en_GB');

    const updates = await updatesOf('hooked_article', () => article.update());

    expect(updates).to.have.length(1);
    expect(updates[0]).to.not.contain('Title');
    expect(updateHookCalls.before).to.eq(1);
    const row = await HookedArticle.where('Id', 1).first();
    expect(row.Title).to.eq('tytul');
    expect(row.Subtitle).to.eq('podtytul');
    expect(row.Body).to.eq('body');
    expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title', 'en_GB.Subtitle': 'subtitle' });
  });

  it('keeps the default text of a nullable translated column for a model never loaded', async () => {
    const article = new HookedArticle({ Id: 1, Title: 'title', Subtitle: null, Body: 'body' });
    article.setLanguage('en_GB');

    await article.update();

    const row = await HookedArticle.where('Id', 1).first();
    expect(row.Subtitle).to.eq('podtytul');
    expect(row.Body).to.eq('body');
  });

  it('checks and bumps @Version as the default language does', async () => {
    const article = await VersionedArticle.where('Id', 1).first();
    const stale = await VersionedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');

    await article.update({ Title: 'title', Body: 'body' });

    expect(article.Version).to.eq(2);
    expect((await VersionedArticle.where('Id', 1).first()).Version).to.eq(2);

    stale.setLanguage('en_GB');
    await expect(stale.update({ Body: 'stale' })).to.be.rejectedWith(OptimisticLockError);
    expect((await VersionedArticle.where('Id', 1).first()).Body).to.eq('body');
  });

  it('a failed row write keeps the translated value on the instance and stores no translation', async () => {
    const article = await StampedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    article.Title = 'title';
    sinon.stub(article, 'countBefore').throws(new Error('refused'));

    await expect(article.update()).to.be.rejectedWith('refused');

    expect(article.Title).to.eq('title');
    expect(await translationsOf('StampedArticle', 1)).to.deep.eq({});
  });

  for (const write of ['update', 'save'] as const) {
    for (const mixed of [false, true]) {
      it(`${write}() of ${mixed ? 'a translation and a plain column' : 'a translation'} of a row out of scope stores no translation, and a retry in scope does`, async () => {
        const article = await HookedArticle.where('Id', 1).first();
        article.setLanguage('en_GB');
        article.Title = 'title';
        if (mixed) article.Body = 'body';
        const written = async () => (write === 'save' ? (await article.save()).Updated : (await article.update()).RowsAffected);
        scope.id = 2;

        expect(await written()).to.eq(0);
        expect(await translationsOf('HookedArticle', 1)).to.deep.eq({});
        expect(article.changeSet().map((c) => c.Column)).to.deep.eq(mixed ? ['Title', 'Body'] : ['Title']);

        scope.id = 1;
        expect(await written()).to.eq(1);
        expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
      });
    }
  }

  it('a translation for an id that names no row is not stored', async () => {
    const article = new HookedArticle({ Id: 99, Title: 'title' });
    article.setLanguage('en_GB');

    expect(await article.update()).to.deep.include({ RowsAffected: 0 });

    expect(await translationsOf('HookedArticle', 99)).to.deep.eq({});
  });

  it('a translation-only update moves @Version, and a stale copy stores no translation', async () => {
    const article = await VersionedArticle.where('Id', 1).first();
    const stale = await VersionedArticle.where('Id', 1).first();
    article.setLanguage('en_GB');
    await article.update({ Title: 'title' });
    expect(article.Version).to.eq(2);

    stale.setLanguage('en_GB');
    await expect(stale.update({ Title: 'stale' })).to.be.rejectedWith(OptimisticLockError);

    expect(await translationsOf('VersionedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
  });

  const failures: [string, (article: HookedArticle) => sinon.SinonStub][] = [
    ['the translation cannot be stored', () => sinon.stub(IntlResource.prototype, 'insert').rejects(new Error('refused'))],
    ["the model's own after-update hook throws", (article) => sinon.stub(article, 'countAfter').throws(new Error('refused'))],
  ];
  const articles: [string, () => Promise<HookedArticle>][] = [
    ['a loaded model', async () => await HookedArticle.where('Id', 1).first()],
    ['a model never loaded', () => Promise.resolve(new HookedArticle({ Id: 1 }))],
  ];
  for (const [failure, fail] of failures) {
    for (const [kind, load] of articles) {
      it(`when ${failure}, a repeated update() of ${kind} stores the translation`, async () => {
        const article = await load();
        article.setLanguage('en_GB');
        article.Title = 'title';
        article.Body = 'body';
        const stub = fail(article);

        await expect(article.update()).to.be.rejectedWith('refused');
        expect(await translationsOf('HookedArticle', 1)).to.deep.eq({});
        expect(article.changeSet().map((c) => c.Column)).to.deep.eq(['Title']);

        stub.restore();
        await article.update();

        expect(await translationsOf('HookedArticle', 1)).to.deep.eq({ 'en_GB.Title': 'title' });
        expect(article.IsDirty).to.eq(false);
      });
    }
  }
});

import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { TestConfiguration, req } from './common.js';
import { Simple } from './controllers/Simple.js';
import { Controllers, HttpServer } from '@spinajs/http';
import { fsService } from '@spinajs/fs';
import 'mocha';
import sinon from 'sinon';
import { expect } from 'chai';
import './../src/index.js';
import { FilterableModel } from './models/Filterable.js';
import { FilterC } from './controllers/Filter.js';
import { SortedWithSecret, sortModel } from './controllers/SortInclude.js';
import { Sorted } from './models/Sorted.js';
import './../src/route-arg.js';
import { FilterableLogicalOperators } from './../src/index.js';
// dto-relation e2e fixtures: tables + seed rows for the CampaignController routes
import './migrations/DtoRelation_2026_07_23_00_00_00.js';
import './migrations/LikeRow_2026_11_03_00_00_00.js';
import { Campaign } from './models/Campaign.js';
import { Test } from './models/Test.js';


/**
 * `@HandleException` fills `__http_error_map__` via `asMapValue`, which writes the map straight
 * into the container CACHE at import time - it never touches the registry. Any `DI.clearCache()`
 * (filters.test.ts's after(), the one in this suite's before-all) therefore destroys it
 * irrecoverably: imports do not run twice, and without the map the error middleware answers 500
 * for every exception (`expected 400/404, got 500`). Snapshot it at module load - mocha imports
 * every test file before any suite runs, so the map is still alive here - and re-seed it through
 * the public registration API after the cache is cleared.
 */
const errorMapSnapshot = new Map(DI.get<Map<string, any>>('__http_error_map__') ?? []);

describe('Http orm tests', function () {
  this.timeout(15000);

  const sb = sinon.createSandbox();

  before(async () => {
    // Mocha loads every test file into one process, and `Registry.register` de-duplicates by
    // class name KEEPING THE ORIGINAL POSITION while `resolve` picks the LAST entry. The dto
    // suites register this same `TestConfiguration` early, so by the time this before-all runs
    // the registry reads [..., TestConfiguration, FilterTestConfiguration,
    // FromModelOverrideTestConfiguration] and re-registering here is a no-op:
    // `resolve(Configuration)` answers from-model-override's config, which has no `fs`
    // section, and fsService dies with "Cannot read properties of undefined (reading
    // 'defaultProvider')" - the failure filters.test.ts and from-model-override.test.ts
    // document. Unregister first so the re-register below re-appends this suite's
    // configuration at the winning position, and clear the cache so the foreign instance
    // resolved by the earlier suites is not handed back.
    DI.unregister(TestConfiguration);
    DI.clearCache();

    errorMapSnapshot.forEach((impl, name) => {
      DI.register(impl).asMapValue('__http_error_map__', name);
    });

    DI.setESMModuleSupport();
    DI.register(TestConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    sb.spy(Simple.prototype as any);
    sb.spy(FilterC.prototype as any);

    const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
    for (const b of bootstrappers) {
      await b.bootstrap();
    }

    // Configuration must be resolved before fsService: fsService's @Config
    // getters read the Configuration singleton, which otherwise does not exist
    // yet when this file runs standalone (mirrors http-swagger's harness).
    await DI.resolve(Configuration);
    await migrateTestDatabase();
    await DI.resolve(fsService);
    await DI.resolve(Controllers);
    const server = await DI.resolve(HttpServer);

    server.start();
  });

  after(async () => {
    const server = await DI.resolve<HttpServer>(HttpServer);
    server.stop();
    sb.restore();
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('query params', function () {
    // The filter contract is the { op, filters } envelope (see filterSchema()
    // in src/model.ts and FilterModelRouteArg); the controller receives the
    // parsed envelope object.
    it('Should filter route-args works', async () => {
      const spy = DI.get(FilterC)!.testFilter as sinon.SinonSpy;
      await req().get('filter/testFilter?filter={"op":"and","filters":[{"Column": "Number", "Operator": "eq","Value": 1}]}').set('Accept', 'application/json');

      expect(spy.args[0][0]).to.be.an('object');
      expect(spy.args[0][0].filters).to.be.an('array');
      expect(spy.args[0][0].filters.length).to.eq(1);
      expect(spy.args[0][0].filters[0].Column).to.eq('Number');
      expect(spy.args[0][0].filters[0].Operator).to.eq('eq');
      expect(spy.args[0][0].filters[0].Value).to.eq(1);
    });

    it('Should custom filter route-args works', async () => {
      const spy = DI.get(FilterC)!.testCustomFilter as sinon.SinonSpy;
      await req().get('filter/testCustomFilter?filter={"op":"and","filters":[{"Column": "Foo", "Operator": "eq","Value": 1}]}').set('Accept', 'application/json');

      expect(spy.args[0][0]).to.be.an('object');
      expect(spy.args[0][0].filters).to.be.an('array');
      expect(spy.args[0][0].filters.length).to.eq(1);
      expect(spy.args[0][0].filters[0].Column).to.eq('Foo');
      expect(spy.args[0][0].filters[0].Operator).to.eq('eq');
      expect(spy.args[0][0].filters[0].Value).to.eq(1);
    });

    it('Should relation one-to-many filter route-args works', async () => {
      const spy = DI.get(FilterC)!.testRelationFilterOneToMany as sinon.SinonSpy;
      await req().get('filter/testRelationFilterOneToMany?filter={"op":"and","filters":[{"Column": "Text", "Operator": "eq","Value": "foo"}]}').set('Accept', 'application/json');

      expect(spy.args[0][0]).to.be.an('object');
      expect(spy.args[0][0].filters).to.be.an('array');
      expect(spy.args[0][0].filters.length).to.eq(1);
      expect(spy.args[0][0].filters[0].Column).to.eq('Text');
      expect(spy.args[0][0].filters[0].Operator).to.eq('eq');
      expect(spy.args[0][0].filters[0].Value).to.eq('foo');
    });

    it('Should relation one-to-one filter route-args works', async () => {
      const spy = DI.get(FilterC)!.testRelationFilterOneToOne as sinon.SinonSpy;
      await req().get('filter/testRelationFilterOneToOne?filter={"op":"and","filters":[{"Column": "Text", "Operator": "eq","Value": "bar"}]}').set('Accept', 'application/json');

      expect(spy.args[0][0]).to.be.an('object');
      expect(spy.args[0][0].filters).to.be.an('array');
      expect(spy.args[0][0].filters.length).to.eq(1);
      expect(spy.args[0][0].filters[0].Column).to.eq('Text');
      expect(spy.args[0][0].filters[0].Operator).to.eq('eq');
      expect(spy.args[0][0].filters[0].Value).to.eq('bar');
    });

    describe('like operators match the filter value literally', function () {
      const likeRows = async (Operator: string, Value: string) => {
        const res = await req()
          .get('filter/likeRows')
          .query({ filter: JSON.stringify({ op: 'and', filters: [{ Column: 'Name', Operator, Value }] }) })
          .set('Accept', 'application/json');
        expect(res.status).to.eq(200);
        return res.body as string[];
      };

      const CASES: [string, string, string[]][] = [
        ['like', '%', ['100%', '50% off']],
        ['like', '_', ['a_b']],
        ['like', 'a_b', ['a_b']],
        ['like', '0%', ['100%', '50% off']],
        ['like', '\\', ['back\\slash']],
        ['like', '~', ['tilde~x']],
        ['b-like', '%', ['100%']],
        ['b-like', '_b', ['a_b']],
        ['e-like', '%', []],
        ['e-like', 'a_', ['a_b']],
        ['e-like', 'back\\', ['back\\slash']],
      ];

      for (const [operator, value, expected] of CASES) {
        it(`${operator} ${JSON.stringify(value)}`, async () => {
          expect(await likeRows(operator, value)).to.deep.eq(expected);
        });
      }

      it('like keeps the case-insensitive LIKE of the dialect', async () => {
        expect(await likeRows('like', 'plain')).to.deep.eq(['Plain']);
      });

      // b-like matches values that end with the text, e-like values that begin with it; the names are kept for compatibility.
      it('b-like matches the end of the value and e-like its beginning', async () => {
        expect(await likeRows('b-like', 'off')).to.deep.eq(['50% off']);
        expect(await likeRows('b-like', 'back')).to.deep.eq([]);
        expect(await likeRows('e-like', 'back')).to.deep.eq(['back\\slash', 'backxslash']);
        expect(await likeRows('e-like', 'off')).to.deep.eq([]);
      });
    });

    it('Should validate filter schema', async () => {
      const result = await req().get('filter/testFilter?filter=[{"Column": "Number", "Operator": "between","Value": 1}]').set('Accept', 'application/json');
      expect(result.status).to.eq(400);
      expect(result.body).to.be.an('object');
      expect(result.body.detail).to.be.eq('validation error');
    });

    it('simple query', async () => {
      const spy = DI.get(Simple)!.testGet as sinon.SinonSpy;

      await req().get('simple/1').set('Accept', 'application/json');

      expect(spy.args[0][0].constructor.name).to.eq('Test');
      expect(spy.args[0][0].Text).to.equal('witaj');
    });

    it('resolves the model through an explicit paramField', async () => {
      const spy = DI.get(Simple)!.testNameMismatch as sinon.SinonSpy;

      await req().get('simple/mismatch/1').set('Accept', 'application/json');

      // `@Get('mismatch/:id')` with `(@FromModel() model)` read req.params['model'] -
      // undefined - and queried with a null key. The key is named explicitly now;
      // without paramField this route throws rather than guessing :id.
      expect(spy.args[0][0], 'no model was resolved for the :id placeholder').to.not.be.undefined;
      expect(spy.args[0][0].constructor.name).to.eq('Test');
      expect(spy.args[0][0].Text).to.equal('witaj');
    });

    it('simple query with include', async () =>{

      const spy = DI.get(Simple)!.testInclude as sinon.SinonSpy;
      
      await req().get('simple/testinclude/1?include=["Belongs"]').set('Accept', 'application/json');
      expect(spy.args[0][0].constructor.name).to.eq('Test');
      expect(spy.args[0][0].Belongs.Value.Text).to.eq('belongs 1');
      expect(spy.args[0][0].Text).to.equal('witaj');
    });

    it('simple query with parent model', async () =>{ 

      const spy = DI.get(Simple)!.testWithParent as sinon.SinonSpy;
      
      await req().get('simple/testWithParent/1/1').set('Accept', 'application/json');
      expect(spy.args[0][0].constructor.name).to.eq('Test');
      expect(spy.args[0][0].Text).to.equal('witaj');
    });

    it('should fail if parent model not exist', async () =>{ 
      const result = await req().get('simple/testWithParent/111/1').set('Accept', 'application/json');
      expect(result.status).to.equal(404);
     
    });


    it('should hydrate data to model', async () => {
      const spy = DI.get(Simple)!.testHydrate as sinon.SinonSpy;
      await req()
        .post('simple/testHydrate')
        .send({
          model: {
            Text: 'hydrated',
          },
        })
        .set('Accept', 'application/json');

      expect(spy.args[0][0].constructor.name).to.eq('Test');
      expect(spy.args[0][0].Text).to.eq('hydrated');
    });

    it('a body key that is not a column or relation of the model does not reach it', async () => {
      const spy = Reflect.get(Simple.prototype, 'testHydrate') as sinon.SinonSpy<[Test], unknown>;
      const res = await req()
        .post('simple/testHydrate')
        .set('Content-Type', 'application/json')
        .send('{"model":{"Text":"hydrated","IsAdmin":true,"__snapshot__":{"Columns":{}},"update":"x","constructor":"x"}}')
        .set('Accept', 'application/json');

      // the spy outlives each test, so without this a rejected request would assert the previous call
      expect(res).to.have.status(200);
      const model = spy.lastCall.args[0];
      expect(model.constructor.name).to.eq('Test');
      expect(model.IsNew).to.eq(true);
      expect(typeof model.update).to.eq('function');
      expect(Reflect.get(model, 'IsAdmin')).to.be.undefined;
      expect(model.Text).to.eq('hydrated');
    });

    it('a relation of the model given a value of the wrong shape answers 400', async () => {
      const res = await req()
        .post('simple/testHydrate')
        .set('Content-Type', 'application/json')
        .send('{"model":{"Text":"hydrated","TestsTwos":"x"}}')
        .set('Accept', 'application/json');

      expect(res).to.have.status(400);
    });

    it('@AsModel(field) reads the named body field', async () => {
      const spy = DI.get(Simple)!.testAsModelField as sinon.SinonSpy;
      await req()
        .post('simple/testAsModelField')
        .send({ left: { Text: 'l' }, right: { Text: 'r' } })
        .set('Accept', 'application/json');

      expect(spy.args[0][0].Text).to.eq('l');
      expect(spy.args[0][1].Text).to.eq('r');
    });

    it('@AsModel answers 400 when its field is missing from the body', async () => {
      const res = await req()
        .post('simple/testAsModelField')
        .send({ left: { Text: 'l' } })
        .set('Accept', 'application/json');

      expect(res).to.have.status(400);
    });

    it('Should return filterable columns for model', async () => {
      const columns = FilterableModel.filterColumns();
      expect(columns.length).to.eq(2);
      // filterColumns() also carries the optional custom `query` callback and `value` schema
      // (undefined for plain @Filterable columns)
      expect(columns).to.deep.eq([
        {
          column: 'Text',
          operators: ['eq', 'like'],
          query: undefined,
          value: undefined,
        },
        {
          column: 'Number',
          operators: ['eq', 'gt', 'lt'],
          query: undefined,
          value: undefined,
        },
      ]);
    });

    it('Should return filterable columns schema', async () => {
      const schema = FilterableModel.filterSchema();
      // The { op, filters } envelope. The leaves name the column and its operators; Value is checked by one
      // if/then per column and operator group, so it is coerced only for its own column.
      const leaf = (column: string, operators: string[]) => ({
        type: 'object',
        required: ['Column', 'Operator'],
        properties: {
          Column: { const: column },
          Operator: { type: 'string', enum: operators },
        },
      });
      const rule = (column: string, operators: string[], value: object) => ({
        if: { required: ['Column', 'Operator'], properties: { Column: { const: column }, Operator: { enum: operators } } },
        then: { required: ['Value'], properties: { Value: value } },
      });
      const leaves = [leaf('Text', ['eq', 'like']), leaf('Number', ['eq', 'gt', 'lt'])];
      // null is refused before the typed check, which would coerce it
      const nonNull = (scalar: object) => ({ allOf: [{ not: { const: null } }, scalar] });
      const rules = [rule('Text', ['eq'], nonNull({ type: 'string' })), rule('Text', ['like'], { type: 'string' }), rule('Number', ['eq', 'gt', 'lt'], nonNull({ type: 'integer' }))];

      expect(schema).to.deep.eq({
        type: 'object',
        properties: {
          op: {
            type: 'string',
            enum: ['and', 'or'],
          },
          filters: {
            type: 'array',
            maxItems: 100,
            items: {
              type: 'object',
              anyOf: [
                ...leaves,
                // A nested group, one level deep: what a multi-column search needs, where the
                // searched columns OR each other while the filters beside them keep ANDing.
                {
                  type: 'object',
                  required: ['filters'],
                  properties: {
                    op: { type: 'string', enum: ['and', 'or'] },
                    not: { type: 'boolean' },
                    filters: {
                      type: 'array',
                      items: { type: 'object', anyOf: leaves, allOf: rules },
                    },
                  },
                },
              ],
              allOf: rules,
            },
          },
        },
      });
    });

    it('Should perform filter operation on model', async () => {
      const result = await FilterableModel.select().filter([
        {
          Column: 'Text',
          Value: 'hello',
          Operator: 'eq',
        },
      ]);

      expect(result).to.be.an('array');
      expect(result.length).to.eq(1);
      expect(result[0].Text).to.eq('hello');
      expect(result[0].Number).to.eq(1);
      expect(result[0].Id).to.eq(1);

      // 'gte' is not among the model's allowed operators for Number (eq, gt, lt)
      const result2 = await FilterableModel.select().filter([
        {
          Column: 'Number',
          Value: 3,
          Operator: 'gt',
        },
      ]);

      expect(result2).to.be.an('array');
      expect(result2.length).to.eq(2);
      expect(result2[0].Number).to.eq(4);
      expect(result2[1].Number).to.eq(5);

      const result3 = await FilterableModel.filter<FilterableModel>({
        op: FilterableLogicalOperators.And,
        filters: [
          {
            Column: 'Text',
            Value: 'hello',
            Operator: 'eq',
          },
        ],
      });

      expect(result3).to.be.an('array');
      expect(result3.length).to.eq(1);
      expect(result3[0].Text).to.eq('hello');
      expect(result3[0].Number).to.eq(1);
      expect(result3[0].Id).to.eq(1);
    });
  });

  describe('DTO @Relation resolution (route-level e2e)', function () {
    // NOTE: dehydrate() intentionally omits relation FK columns (see
    // StandardModelDehydrator), so the persisted FK is asserted by reloading
    // the row through the ORM - the DB is the source of truth here.
    const reloadAuthorFk = async () => ((await (Campaign as any).where({ Id: 3 }).firstOrFail()) as any).author as number;

    it('resolves the relation from the request body and persists the translated FK', async () => {
      const result = await req()
        .put('campaign/3')
        .set('Accept', 'application/json')
        .send({ Name: 'e2e-updated', author: 'user-uuid-2' });

      expect(result.status).to.eq(200);
      expect(result.body.Name).to.eq('e2e-updated');
      expect(await reloadAuthorFk()).to.eq(200);
    });

    it('returns 404 when the referenced entity does not exist', async () => {
      const result = await req()
        .put('campaign/3')
        .set('Accept', 'application/json')
        .send({ author: 'no-such-user' });

      expect(result.status).to.eq(404);
    });

    it('accepts an absent optional relation field and leaves the FK untouched', async () => {
      const fkBefore = await reloadAuthorFk();

      const result = await req()
        .put('campaign/3')
        .set('Accept', 'application/json')
        .send({ Name: 'name-only-update' });

      expect(result.status).to.eq(200);
      expect(result.body.Name).to.eq('name-only-update');
      expect(await reloadAuthorFk()).to.eq(fkBefore);
    });

    it('rejects a missing schema-required relation field with 400 (StrictCampaignDTO)', async () => {
      const result = await req()
        .put('campaign/strict/3')
        .set('Accept', 'application/json')
        .send({ Name: 'strict-no-author' });

      expect(result.status).to.eq(400);
    });

    it('still resolves the inherited relation on the strict DTO when the field is present', async () => {
      const result = await req()
        .put('campaign/strict/3')
        .set('Accept', 'application/json')
        .send({ author: 'user-uuid-1' });

      expect(result.status).to.eq(200);
      expect(await reloadAuthorFk()).to.eq(100);
    });
  });

  describe('read-your-writes scope', function () {
    it('marks the write in the request that made it, and only there', async () => {
      const first = (await req().get('read-your-writes/write').set('Accept', 'application/json')).body as { before: boolean; after: boolean };
      const second = (await req().get('read-your-writes/write').set('Accept', 'application/json')).body as { before: boolean; after: boolean };

      expect([first, second]).to.deep.equal([
        { before: false, after: true },
        { before: false, after: true },
      ]);
    });
  });

  describe('keyset pages', function () {
    interface KeysetBody {
      items: Array<{ Id: number }>;
      next: string | null;
      previous: string | null;
    }

    it('walks the test table one row per page', async () => {
      const all = (await req().get('keyset/tests?limit=500').set('Accept', 'application/json')).body as KeysetBody;
      const ids: number[] = [];
      let url = 'keyset/tests?limit=1';

      for (let pages = 0; pages < 50; pages++) {
        const res = await req().get(url).set('Accept', 'application/json');
        expect(res).to.have.status(200);
        const body = res.body as KeysetBody;
        ids.push(...body.items.map((i) => i.Id));
        if (body.next === null) {
          break;
        }
        url = `keyset/tests?limit=1&after=${encodeURIComponent(body.next)}`;
      }

      expect(all.items.length).to.be.greaterThan(1);
      expect(ids).to.deep.equal(all.items.map((i) => i.Id));
    });

    it('answers 400 problem+json for a cursor made for another order', async () => {
      // a well-formed cursor whose spec hash is not the route's `[['Id', 'asc']]`: the only check an unsigned cursor gets
      const foreign = Buffer.from(JSON.stringify({ h: 'not-this-order', v: [1] })).toString('base64url');
      const res = await req().get(`keyset/tests?limit=1&after=${foreign}`).set('Accept', 'application/json');

      expect(res).to.have.status(400);
      expect(res.type).to.eq('application/problem+json');
      expect((res.body as { title: string }).title).to.eq('Invalid Cursor');
    });

    it('answers 400 for after and before together', async () => {
      const res = await req().get('keyset/tests?after=a&before=b').set('Accept', 'application/json');

      expect(res).to.have.status(400);
      });
    });

  describe('@Sort and @Include route args', function () {
    const get = (url: string) => req().get(`sort-include/${url}`).set('Accept', 'application/json');
    const order = (value: unknown) => encodeURIComponent(JSON.stringify(value));

    it('reads the OrderDTO wire format and normalises the order', async () => {
      const result = await get(`sorted?order=${order({ column: 'Id', order: 'asc' })}`);

      expect(result.status).to.eq(200);
      expect(result.body).to.deep.eq({ column: 'Id', order: 'ASC' });
      expect((await get(`sorted?order=${order({ column: 'Id', order: 'Desc' })}`)).body).to.deep.eq({ column: 'Id', order: 'DESC' });
    });

    it('applies the defaults when the request sends no sort', async () => {
      const result = await get('sorted');

      expect(result.status).to.eq(200);
      expect(result.body).to.deep.eq({ column: 'Name', order: 'DESC' });
    });

    it('applies the default of a missing column or order', async () => {
      expect((await get(`sorted?order=${order({ order: 'ASC' })}`)).body).to.deep.eq({ column: 'Name', order: 'ASC' });
      expect((await get(`sorted?order=${order({ column: 'Id', order: '' })}`)).body).to.deep.eq({ column: 'Id', order: 'DESC' });
    });

    it('answers 400 for a column that is not @Sortable()', async () => {
      expect((await get(`sorted?order=${order({ column: 'Secret' })}`)).status).to.eq(400);
      expect((await get(`sorted?order=${order({ column: 'Belongs' })}`)).status).to.eq(400);
    });

    it('answers 400 for an order other than ASC / DESC', async () => {
      expect((await get(`sorted?order=${order({ column: 'Id', order: 'up' })}`)).status).to.eq(400);
    });

    it('answers 400 for a sort that is not a JSON object', async () => {
      expect((await get('sorted?order=Id')).status).to.eq(400);
      expect((await get(`sorted?order=${order(['Id'])}`)).status).to.eq(400);
    });

    it('reads the query key named by field', async () => {
      const result = await get(`sortedBy?sortBy=${order({ column: 'Name' })}&order=${order({ column: 'Secret' })}`);

      expect(result.status).to.eq(200);
      expect(result.body).to.deep.eq({ column: 'Name', order: 'ASC' });
    });

    it('takes the sortable columns from the model resolve() returns', async () => {
      expect((await get(`sortedResolved?order=${order({ column: 'Secret' })}`)).status).to.eq(400);

      sortModel.current = SortedWithSecret;
      try {
        const result = await get(`sortedResolved?order=${order({ column: 'Secret' })}`);
        expect(result.status).to.eq(200);
        expect(result.body).to.deep.eq({ column: 'Secret', order: 'ASC' });
      } finally {
        sortModel.current = Sorted;
      }
    });

    it('accepts a single include', async () => {
      const result = await get('included?include=Belongs');

      expect(result.status).to.eq(200);
      expect(result.body.include).to.deep.eq(['Belongs']);
    });

    it('accepts repeated includes and a JSON array', async () => {
      expect((await get('included?include=Belongs&include=TestsTwos')).body.include).to.deep.eq(['Belongs', 'TestsTwos']);
      expect((await get(`included?include=${order(['TestsTwos', 'Belongs'])}`)).body.include).to.deep.eq(['TestsTwos', 'Belongs']);
    });

    it('answers 400 for a relation outside the list', async () => {
      expect((await get('included?include=Secret')).status).to.eq(400);
      expect((await get('included?include=Belongs&include=Nope')).status).to.eq(400);
    });

    it('returns an empty array when the request includes nothing', async () => {
      const result = await get('included');

      expect(result.status).to.eq(200);
      expect(result.body.include).to.deep.eq([]);
    });
  });
});

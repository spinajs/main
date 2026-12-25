import 'mocha';
import * as fs from 'fs';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import sinon, { assert } from 'sinon';
import { expect } from 'chai';
import * as cs from 'cookie-signature';

import { fs as sFs } from '@spinajs/fs';

import { dir, httpApp, req } from './common.js';
import { Controllers, FileProportions, FileTypeEnum, FileValidationMiddleware, HttpServer } from '../src/index.js';
import { CvsSampleObjectWithHydrator, CvsSampleObjectWithHydratorHydrator, CvsSampleObjectWithSchema, SampleCvsModel, SampleModel, SampleObject, SampleObjectWithSchema } from './dto/index.js';
import { HeaderParams } from './controllers/params/HeaderParams.js';
import { UrlParams } from './controllers/params/UrlParams.js';
import { BodyParams } from './controllers/params/BodyParams.js';
import { FormParams } from './controllers/params/FormParams.js';
import { QueryParams } from './controllers/params/QueryParams.js';

import { CoockieParams } from './controllers/params/CoockieParams.js';
import { VariousParams } from './controllers/params/VariousParams.js';
import { TestFileTransformer } from './file-transformers/custom-file-transformer.js';
import { CustomFileUploader } from './uploaders/custom-uploader.js';
import { CvsFileParams } from './controllers/params/CvsFileParams.js';
import type { TestApp } from '@spinajs/testing';

describe('controller action test params', function () {
  this.timeout(15000);
  const sb = sinon.createSandbox();

  let app: TestApp;

  before(async () => {
    sb.spy(QueryParams.prototype);
    sb.spy(HeaderParams.prototype);
    sb.spy(UrlParams.prototype);
    sb.spy(BodyParams.prototype);
    sb.spy(FormParams.prototype);
    sb.spy(CoockieParams.prototype);
    sb.spy(VariousParams.prototype);
    sb.spy(CustomFileUploader.prototype);
    sb.spy(TestFileTransformer.prototype);
    sb.spy(CvsFileParams.prototype);
    sb.spy(CvsSampleObjectWithHydratorHydrator.prototype);

    app = await httpApp({
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app.dispose();
    sb.restore();
  });

  afterEach(() => {
    sinon.restore();
  });

  describe('query params', function () {
    this.timeout(25000);

    it('simple query', async () => {
      await req().get('params/query/simple?a=hello&b=true&c=666');
      const spy = DI.get(QueryParams)!.simple as sinon.SinonSpy;

      expect(spy.args[0][0]).to.eq('hello');
      expect(spy.args[0][1]).to.eq(true);
      expect(spy.args[0][2]).to.eq(666);
    });

    it('reads true, false, 1 and 0 in any case as a boolean, and an absent or empty value as false', async () => {
      const read = async (query: string) => {
        const result = await req().get(`params/query/simple?a=x&c=1${query}`).set('Accept', 'application/json');
        return (result.body as { b?: unknown }).b;
      };

      for (const query of ['&b=true', '&b=TRUE', '&b=1']) expect(await read(query), query).to.eq(true);
      for (const query of ['&b=false', '&b=False', '&b=0', '&b=', '']) expect(await read(query), query).to.eq(false);
    });

    it('refuses any other text for a boolean instead of reading it as false', async () => {
      for (const text of ['yes', 'trueish', 'xfalse', '10', '2', 'false&b=true']) {
        const result = await req().get(`params/query/simple?a=x&c=1&b=${text}`).set('Accept', 'application/json');
        expect(result.status, text).to.eq(400);
      }
    });

    it('refuses it whatever schema the argument has', async () => {
      const described = await req().get('params/query/describedFlag?b=off').set('Accept', 'application/json');
      expect(described.status, 'a schema without a type').to.eq(400);

      const cookie = await req().get('params/coockie/flag').set('Cookie', 'b=no').set('Accept', 'application/json');
      expect(cookie.status, 'a cookie').to.eq(400);
    });

    it('queryObject', async () => {
      await req().get('params/query/queryObject?a={"id":1,"name":"test"}');

      const spy = DI.get(QueryParams)!.queryObject as sinon.SinonSpy;
      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
    });

    it('queryModel', async () => {
      await req().get('params/query/queryModel?a={"id":1,"name":"test","args":[1,2,3]}');
      const spy = DI.get(QueryParams)!.queryModel as sinon.SinonSpy;

      expect(spy.args[0][0].constructor.name).to.eq('SampleModel');
      expect((spy.args[0][0] as SampleModel).id).to.eq(1);
      expect((spy.args[0][0] as SampleModel).name).to.eq('test');
      expect((spy.args[0][0] as SampleModel).args).to.include.members([1, 2, 3]);
    });
    it('queryMixedData', async () => {
      await req().get('params/query/queryMixedData?a={"id":1,"name":"test","args":[1,2,3]}&b={"id":1,"name":"test"}&c=hello world');
      const spy = DI.get(QueryParams)!.queryMixedData as sinon.SinonSpy;

      expect(spy.args[0][0].constructor.name).to.eq('SampleModel');
      expect((spy.args[0][0] as SampleModel).id).to.eq(1);
      expect((spy.args[0][0] as SampleModel).name).to.eq('test');
      expect((spy.args[0][0] as SampleModel).args).to.include.members([1, 2, 3]);

      expect((spy.args[0][1] as SampleObject).id).to.eq(1);
      expect((spy.args[0][1] as SampleObject).name).to.eq('test');

      expect(spy.args[0][2]).to.eq('hello world');
    });
    it('queryModelWithSchema', async () => {
      await req().get('params/query/queryModelWithSchema?a={"id":1,"name":"test","args":[1,2,3]}');
      const spy = DI.get(QueryParams)!.queryModel as sinon.SinonSpy;

      expect(spy.args[0][0].constructor.name).to.eq('SampleModel');
      expect((spy.args[0][0] as SampleModel).id).to.eq(1);
      expect((spy.args[0][0] as SampleModel).name).to.eq('test');
      expect((spy.args[0][0] as SampleModel).args).to.include.members([1, 2, 3]);

      const badResult = await req().get('params/query/queryModelWithSchema?a={"id":"hello","name":"test","args":[1,2,3]}').set('Accept', 'application/json');
      expect(badResult).to.have.status(400);
      expect(badResult).to.have.header('content-type', /^application\/problem\+json/);
      expect(badResult.body).to.be.not.null;
    });
    it('queryDate', async () => {
      const spy = DI.get(QueryParams)!.queryDate as sinon.SinonSpy;

      await req().get('params/query/queryDate?a=2022-06-28T20:59:55Z');

      expect(spy.args[0][0].constructor.name).to.eq('DateTime');
      expect(spy.args[0][0].toMillis()).to.eq(Date.UTC(2022, 5, 28, 20, 59, 55));
    });
    it('queryDateFromUnixtime', async () => {
      const spy = DI.get(QueryParams)!.queryDateFromUnixtime as sinon.SinonSpy;

      await req().get('params/query/queryDateFromUnixtime?a=1656367511');

      expect(spy.args[0][0].constructor.name).to.eq('DateTime');
      expect(spy.args[0][0].toMillis()).to.eq(1656367511000);
    });
    it('queryUuid', async () => {
      const spy = DI.get(QueryParams)!.queryUuid as sinon.SinonSpy;
      await req().get('params/query/queryUuid?a=3e9eb5ac-e2bb-4b11-9931-afc3ec7245fb');
      expect(spy.args[0][0]).to.eq('3e9eb5ac-e2bb-4b11-9931-afc3ec7245fb');
    });
    it('pkey', async () => {
      const spy = DI.get(QueryParams)!.pkey as sinon.SinonSpy;
      await req().get('params/query/pkey?id=1');
      expect(spy.args[0][0]).to.eq(1);
    });
    it('array', async () => {
      const spy = DI.get(QueryParams)!.array as sinon.SinonSpy;
      await req().get('params/query/array?a=["1","2","3"]');
      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0]).to.include.members(['1', '2', '3']);
    });
  });

  describe('headers params', function () {
    it('headerParam', async () => {
      await req().get('params/headers/headerParam').set('x-custom-header', 'hello world');
      assert.calledWith(DI.get(HeaderParams)!.headerParam as sinon.SinonSpy, 'hello world');
    });

    it('headerParamMixedCase', async () => {
      await req().get('params/headers/headerParamMixedCase').set('x-custom-header', 'hello world');
      assert.calledWith((DI.get(HeaderParams) as unknown as Record<string, sinon.SinonSpy>).headerParamMixedCase, 'hello world');
    });

    it('headerDate', async () => {
      const spy = DI.get(HeaderParams)!.headerDate as sinon.SinonSpy;

      await req().get('params/headers/headerDate').set('x-custom-header', 'Date: Wed, 21 Oct 2015 07:28:00 GMT');
      expect(spy.args[0][0].constructor.name).to.eq('DateTime');
      expect(spy.args[0][0].toMillis()).to.eq(Date.UTC(2015, 9, 21, 7, 28, 0));
    });

    it('headerParamNoName', async () => {
      const spy = DI.get(HeaderParams)!.headerParamNoName as sinon.SinonSpy;

      await req().get('params/headers/headerParamNoName').set('customHeaderName', 'hello world');
      expect(spy.args[0][0]).to.eq('hello world');
    });

    it('headerParamObject', async () => {
      await req().get('params/headers/headerParamObject').set('x-custom-header', '{"id":1,"name":"test"}');
      assert.calledWith(DI.get(HeaderParams)!.headerParamObject as sinon.SinonSpy, {
        id: 1,
        name: 'test',
      });
    });
    it('headerParamModel', async () => {
      const spy = DI.get(HeaderParams)!.headerParamModel as sinon.SinonSpy;
      await req().get('params/headers/headerParamModel').set('x-custom-header', '{"id":1,"name":"test","args":[1,2,3]}');

      expect(spy.args[0][0].constructor.name).to.eq('SampleModel');
      expect((spy.args[0][0] as SampleModel).id).to.eq(1);
      expect((spy.args[0][0] as SampleModel).name).to.eq('test');
      expect((spy.args[0][0] as SampleModel).args).to.include.members([1, 2, 3]);
    });
    it('headerParamObjectWithSchema', async () => {
      const spy = DI.get(HeaderParams)!.headerParamObjectWithSchema as sinon.SinonSpy;

      await req().get('params/headers/headerParamObjectWithSchema').set('x-custom-header', '{"id":1,"name":"test"}');
      expect(spy.args[0][0].constructor.name).to.eq('SampleObjectWithSchema');
      expect((spy.args[0][0] as SampleObjectWithSchema).id).to.eq(1);

      const badResult = await req().get('params/headers/headerParamObjectWithSchema').set('x-custom-header', '{"id":"ddd","name":"test"}').set('Accept', 'application/json');
      expect(badResult).to.have.status(400);
      expect(badResult).to.have.header('content-type', /^application\/problem\+json/);
      expect(badResult.body).to.be.not.null;
    });

    // An array value makes Node write one header line per element.
    const lines = (...values: string[]) => values as unknown as string;

    it('a plain @Header() still gets a repeated header as Node joined it', async () => {
      const res = await req().get('params/headers/headerParam').set('x-custom-header', lines('a', 'b'));
      expect(res.body).to.deep.eq({ val: 'a, b' });
    });

    describe('strict options', () => {
      const send = (route: string, value?: string | string[]) => {
        const call = req().get(`params/headers/${route}`).set('Accept', 'application/json');
        return value === undefined ? call : call.set('x-custom-header', typeof value === 'string' ? value : lines(...value));
      };

      it('once: a header sent once passes, a repeat answers 400 without echoing it, an absent one is undefined', async () => {
        expect((await send('headerOnce', 'abc')).body).to.deep.eq({ val: 'abc' });
        const repeated = await send('headerOnce', ['abc', 'def']);
        expect(repeated).to.have.status(400);
        expect(JSON.stringify(repeated.body)).to.not.include('def');
        expect((await send('headerOnce')).body).to.deep.eq({ val: null });
      });

      it('maxLength: a longer value answers 400, and so does a repeat', async () => {
        expect((await send('headerMaxLength', 'abcde')).body).to.deep.eq({ val: 'abcde' });
        expect(await send('headerMaxLength', 'abcdef')).to.have.status(400);
        expect(await send('headerMaxLength', ['ab', 'cd'])).to.have.status(400);
      });

      it('pattern: a value that does not match in full answers 400', async () => {
        expect((await send('headerPattern', 'abc')).body).to.deep.eq({ val: 'abc' });
        for (const bad of ['ABC', 'abc def', 'abcdefghi']) expect(await send('headerPattern', bad), bad).to.have.status(400);
        expect(await send('headerPattern', ['abc', 'abc'])).to.have.status(400);
      });

      it('required still refuses an absent header', async () => {
        expect(await send('headerStrictRequired')).to.have.status(400);
        expect((await send('headerStrictRequired', 'abc')).body).to.deep.eq({ val: 'abc' });
      });
    });
  });

  describe('url params', function () {
    it('simple', async () => {
      const spy = DI.get(UrlParams)!.simple as sinon.SinonSpy;
      await req().get('params/url/simple/1');

      expect(spy.args[0][0]).to.eq(1);
    });

    it('simple should fail on invalid arg type', async () => {
      const result = await req().get('params/url/simple/hello').set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;
    });

    it('paramWithHydrator', async () => {
      const spy = DI.get(UrlParams)!.paramWithHydrator as sinon.SinonSpy;
      await req().get('params/url/paramWithHydrator/1111');

      expect(spy.args[0][0].constructor.name).to.eq('SampleModelWithHydrator2');
      expect(spy.args[0][0].id).to.eq(1111);
    });

    it('paramWithSchema', async () => {
      const spy = DI.get(UrlParams)!.paramWithSchema as sinon.SinonSpy;
      await req().get('params/url/paramWithSchema/1');

      expect(spy.args[0][0]).to.eq(1);

      const result = await req().get('params/url/paramWithSchema/11111').set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;
    });

    it('multipleParam', async () => {
      const spy = DI.get(UrlParams)!.multipleParam as sinon.SinonSpy;
      await req().get('params/url/multipleParam/1/test/true');

      expect(spy.args[0][0]).to.eq(1);
      expect(spy.args[0][1]).to.eq('test');
      expect(spy.args[0][2]).to.eq(true);
    });

    it('pkey', async () => {
      const spy = DI.get(UrlParams)!.pkey as sinon.SinonSpy;
      await req().get('params/url/pkey/1');

      expect(spy.args[0][0]).to.eq(1);

      const result = await req().get('params/url/pkey/hello').set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;
    });

    it('uuid', async () => {
      const spy = DI.get(UrlParams)!.uuid as sinon.SinonSpy;
      await req().get('params/url/uuid/eb05fc27-77d1-4807-a00a-8a4c86f9680f');

      expect(spy.args[0][0]).to.eq('eb05fc27-77d1-4807-a00a-8a4c86f9680f');

      let result = await req().get('params/url/uuid/eb05fc27-77d1-4807-a00a-0f').set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;

      result = await req().get('params/url/uuid/1').set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;
    });
  });

  describe('body params', function () {
    it('simple', async () => {
      const spy = DI.get(BodyParams)!.simple as sinon.SinonSpy;
      await req().post('params/body/simple').send({
        id: 1,
      });

      expect(spy.args[0][0]).to.eq(1);
    });

    it('bodyObject', async () => {
      const spy = DI.get(BodyParams)!.bodyObject as sinon.SinonSpy;
      await req().post('params/body/bodyObject').send({
        id: 1,
        name: 'test',
      });

      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
    });

    it('multipleBodyObjects', async () => {
      const spy = DI.get(BodyParams)!.multipleBodyObjects as sinon.SinonSpy;
      await req()
        .post('params/body/multipleBodyObjects')
        .send({
          object1: { id: 1, name: 'test' },
          object2: { id: 2, name: 'test2' },
        });

      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');

      expect(spy.args[0][1].id).to.eq(2);
      expect(spy.args[0][1].name).to.eq('test2');
    });

    it('bodyModel', async () => {
      const spy = DI.get(BodyParams)!.bodyModel as sinon.SinonSpy;
      await req()
        .post('params/body/bodyModel')
        .send({
          id: 1,
          name: 'test',
          args: [1, 2, 3],
        });

      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][0].args).to.include.members([1, 2, 3]);
    });

    it('multipleBodyModel', async () => {
      const spy = DI.get(BodyParams)!.multipleBodyModel as sinon.SinonSpy;
      await req()
        .post('params/body/multipleBodyModel')
        .send({
          object1: {
            id: 1,
            name: 'test',
            args: [1, 2, 3],
          },

          object2: {
            id: 2,
            name: 'test2',
            args: [4, 5, 6],
          },
        });

      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][0].args).to.include.members([1, 2, 3]);

      expect(spy.args[0][1].id).to.eq(2);
      expect(spy.args[0][1].name).to.eq('test2');
      expect(spy.args[0][1].args).to.include.members([4, 5, 6]);
    });

    it('arrayOfHydratedModels', async () => {
      const spy = DI.get(BodyParams)!.arrayOfHydratedModels as sinon.SinonSpy;
      await req()
        .post('params/body/arrayOfHydratedModels')
        .send([
          {
            id: 1,
            name: 'test',
            args: [1, 2, 3],
          },
          {
            id: 2,
            name: 'test2',
            args: [4, 5, 6],
          },
        ]);

      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0][0].constructor.name).to.be.eq('SampleModelWithHydrator');

      expect(spy.args[0][0]).containSubset([
        {
          id: 1,
          name: 'test',
          args: [1, 2, 3],
        },
        {
          id: 2,
          name: 'test2',
          args: [4, 5, 6],
        },
      ]);
    });

    it('bodyArray', async () => {
      const spy = DI.get(BodyParams)!.bodyArray as sinon.SinonSpy;
      await req()
        .post('params/body/bodyArray')
        .send([
          {
            id: 1,
            name: 'test',
            args: [1, 2, 3],
          },
          {
            id: 2,
            name: 'test2',
            args: [4, 5, 6],
          },
        ]);

      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0]).containSubset([
        {
          id: 1,
          name: 'test',
          args: [1, 2, 3],
        },
        {
          id: 2,
          name: 'test2',
          args: [4, 5, 6],
        },
      ]);
    });

    it('bodyModelWithHydrator', async () => {
      const spy = DI.get(BodyParams)!.bodyModelWithHydrator as sinon.SinonSpy;
      await req()
        .post('params/body/bodyModelWithHydrator')
        .send({
          id: 1,
          name: 'test',
          args: [1, 2, 3],
        });

      expect(spy.args[0][0].constructor.name).to.eq('SampleModelWithHydrator');
      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][0].args).to.include.members([1, 2, 3]);
    });

    it('bodyModelWithSchema', async () => {
      const spy = DI.get(BodyParams)!.bodyModelWithSchema as sinon.SinonSpy;
      await req()
        .post('params/body/bodyModelWithSchema')
        .send({
          id: 1,
          name: 'test',
          args: [1, 2, 3],
        });

      expect(spy.args[0][0].id).to.eq(1);
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][0].args).to.include.members([1, 2, 3]);

      const result = await req()
        .post('params/body/bodyModelWithSchema')
        .send({
          id: 'hello',
          name: 'test',
        })
        .set('Accept', 'application/json');

      expect(result).to.have.status(400);
      expect(result).to.have.header('content-type', /^application\/problem\+json/);
      expect(result.body).to.be.not.null;
    });
  });

  describe('form params', function () {
    it('formField', async () => {
      const spy = FormParams.prototype.formField as sinon.SinonSpy;
      await req().post('params/forms/formField').field('name', 'test').type('form');
      expect(spy.args[0][0]).to.eq('test');
    });

    it('multipleFormField', async () => {
      const spy = FormParams.prototype.multipleFormField as sinon.SinonSpy;
      await req()
        .post('params/forms/multipleFormField')
        .field({
          name: 'test',
          name2: 'test2',
        })
        .type('form');
      expect(spy.args[0][0]).to.eq('test');
      expect(spy.args[0][1]).to.eq('test2');
    });

    it('formObject', async () => {
      const spy = FormParams.prototype.formObject as sinon.SinonSpy;
      await req()
        .post('params/forms/formObject')
        .field({
          id: 1,
          name: 'test',
        })
        .type('form');
      expect(spy.args[0][0].id).to.eq('1');
      expect(spy.args[0][0].name).to.eq('test');
    });

    it('formModel', async () => {
      const spy = FormParams.prototype.formModel as sinon.SinonSpy;
      await req()
        .post('params/forms/formModel')
        .field({
          id: 1,
          name: 'test',
          args: 1,
        })
        .type('form');
      expect(spy.args[0][0].constructor.name).to.eq('SampleModel');
      expect(spy.args[0][0].id).to.eq('1');
      expect(spy.args[0][0].name).to.eq('test');
    });

    it('formModelWithHydrator', async () => {
      const spy = FormParams.prototype.formModelWithHydrator as sinon.SinonSpy;
      await req()
        .post('params/forms/formModelWithHydrator')
        .field({
          id: 1,
          name: 'test',
          args: 1,
        })
        .type('form');

      expect(spy.args[0][0].constructor.name).to.eq('SampleModelWithHydrator3');
      expect(spy.args[0][0].id).to.eq('1');
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][0].args).to.eq(1);
    });

    it('formWithFile', async () => {
      const spy = FormParams.prototype.formWithFile as sinon.SinonSpy;
      await req()
        .post('params/forms/formWithFile')
        .field({
          id: 1,
          name: 'test',
        })
        .attach('file', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' })
        .type('form');

      expect(spy.args[0][0].id).to.eq('1');
      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][1].Name).to.eq('test.txt');

      const exists = await spy.args[0][1].Provider.exists(spy.args[0][1].BaseName);

      expect(exists).to.be.true;
    });

    it('fileArray', async () => {
      const spy = FormParams.prototype.fileArray as sinon.SinonSpy;
      await req()
        .post('params/forms/fileArray')
        .attach('files', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' })
        .attach('files', fs.readFileSync(dir('./test-files') + '/test2.txt'), { filename: 'test2.txt' })
        .type('form');

      expect(spy.args[0][0]).to.be.an('array');
    });

    it('fileWithCustomUploader', async () => {
      const spy = FormParams.prototype.fileWithCustomUploader as sinon.SinonSpy;
      const uplSpy = CustomFileUploader.prototype.upload as sinon.SinonSpy;

      await req()
        .post('params/forms/fileWithCustomUploader')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' });

      expect(spy.args[0][0].Name).to.eq('test.txt');
      expect(uplSpy.called).to.be.true;
    });

    it('fileWithCustomUploaderFs', async () => {
      const spy = FormParams.prototype.fileWithCustomUploaderFs as sinon.SinonSpy;
      const uplSpy = CustomFileUploader.prototype.upload as sinon.SinonSpy;

      await req()
        .post('params/forms/fileWithCustomUploaderFs')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' });

      expect(spy.args[0][0].Name).to.eq('test.txt');
      expect(spy.args[0][0].Provider.Name).to.eq('test2');

      const tFs = DI.resolve<sFs>('__file_provider__', ['test2']);
      const exists = await tFs.exists(spy.args[0][0].BaseName);

      expect(exists).to.be.true;
      expect(uplSpy.called).to.be.true;

      await tFs.rm(spy.args[0][0].BaseName);
    });

    it('fileRequired', async () => {
      const result = await req()
        .post('params/forms/fileRequired')
        .field({
          id: 1,
          name: 'test',
        })
        .type('form');
      expect(result).to.have.status(400);
    });

    it('fileWithMaxSize', async () => {
      const spy = FormParams.prototype.fileWithMaxSize as sinon.SinonSpy;
      const response = await req()
        .post('params/forms/fileWithMaxSize')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test3.txt'), { filename: 'test3.txt' });

      expect(response).to.have.status(413);

      await req()
        .post('params/forms/fileWithMaxSize')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' });

      expect(spy.args[0][0].Name).to.eq('test.txt');
    });

    it('fileWithCustomTransformer', async () => {
      const spy = FormParams.prototype.fileWithCustomTransformers as sinon.SinonSpy;
      const trSpy = TestFileTransformer.prototype.beforeUpload as sinon.SinonSpy;

      await req()
        .post('params/forms/fileWithCustomTransformers')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test3.txt'), { filename: 'test3.txt' });

      expect(spy.args[0][0].Name).to.eq('test3.txt');
      expect(trSpy.called).to.be.true;
    });

    it('fileWithZipTransformer', async () => {
      const spy = FormParams.prototype.fileWithZipTransformer as sinon.SinonSpy;
      await req()
        .post('params/forms/fileWithZipTransformer')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test3.txt'), { filename: 'test3.txt' });

      expect(spy.args[0][0].Name).to.eq('test3.zip');
    });

    it('fileWithUnzipTransformer', async () => {
      const spy = FormParams.prototype.fileWithUnzipTransformer as sinon.SinonSpy;
      await req()
        .post('params/forms/fileWithUnzipTransformer')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test3.zip'), { filename: 'test3.zip' });

      expect(spy.args[0][0]).to.be.not.undefined;
    });

    it('fileWithZipTransformer stores the zip on the target fs', async () => {
      const spy = FormParams.prototype.fileWithZipTransformerFs as sinon.SinonSpy;
      const response = await req()
        .post('params/forms/fileWithZipTransformerFs')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test3.txt'), { filename: 'test3.txt' });

      expect(response).to.have.status(200);
      expect(spy.args[0][0].Name).to.eq('test3.zip');

      const tFs = DI.resolve<sFs>('__file_provider__', ['test2']);
      expect(await tFs.exists(spy.args[0][0].BaseName)).to.be.true;
      await tFs.rm(spy.args[0][0].BaseName);
    });

    it('FileValidationMiddleware accepts a file matching any listed proportion or FileTypeEnum.any', async () => {
      const file = { Size: 1, Info: { Width: 10, Height: 10, MimeType: 'text/plain' } } as any;
      const middleware = new FileValidationMiddleware({ proportions: [FileProportions['16:9'], FileProportions['1:1']], types: [FileTypeEnum.any] });

      await expect(middleware.beforeUpload(file, {})).to.be.fulfilled;
    });

    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Yt6Wq4AAAAASUVORK5CYII=',
      'base64',
    );

    it('fileWithInfo adds metadata', async () => {
      const spy = FormParams.prototype.fileWithInfo as sinon.SinonSpy;
      const response = await req()
        .post('params/forms/fileWithInfo')
        .attach('file', tinyPng, { filename: 'tiny.png', contentType: 'image/png' });

      expect(response).to.have.status(200);
      expect(spy.args[0][0].Info).to.be.not.undefined;
      expect(spy.args[0][0].Info?.MimeType).to.eq('image/png');
      expect(spy.args[0][0].Info?.Width).to.be.greaterThan(0);
      expect(spy.args[0][0].Info?.Height).to.be.greaterThan(0);
    });

    it('fileWithValidation accepts valid png', async () => {
      const spy = FormParams.prototype.fileWithValidation as sinon.SinonSpy;
      const response = await req()
        .post('params/forms/fileWithValidation')
        .attach('file', tinyPng, { filename: 'tiny.png', contentType: 'image/png' });

      expect(response).to.have.status(200);
      expect(spy.args[0][0].Name).to.eq('tiny.png');
    });

    it('fileWithValidation rejects invalid type', async () => {
      const response = await req()
        .post('params/forms/fileWithValidation')
        .set('Accept', 'application/json')
        .attach('file', fs.readFileSync(dir('./test-files') + '/test.txt'), { filename: 'test.txt' });

      expect(response).to.have.status(400);

      expect(response.body).to.deep.include({
        status: 400,
        title: 'Validation Failed',
        detail: 'validation error',
        errors: [
          {
            instancePath: '/file/type',
            schemaPath: '#/properties/file/type',
            keyword: 'type',
            params: {
              allowedTypes: ['image/png'],
              actual: 'text/plain',
            },
            message: 'File type must be one of: image/png. Got: text/plain',
          },
        ],
      });
      expect(response.body).to.not.have.any.keys('stack', 'details', 'parameter');
    });
  });

  describe('coockie params', function () {
    it('simple', async () => {
      const spy = CoockieParams.prototype.simple as sinon.SinonSpy;
      await req().get('params/coockie/simple').set('Cookie', 'name=hello');
      expect(spy.args[0][0]).to.eq('hello');
    });

    it('signed: the s: form and the unprefixed form both verify', async () => {
      const spy = CoockieParams.prototype.signed as sinon.SinonSpy;
      const secret = DI.get(Configuration)!.get<string>('http.cookie.secret');
      await req().get('params/coockie/signed').set('Cookie', `name=${encodeURIComponent('s:' + cs.sign('hello', secret))}`);
      await req().get('params/coockie/signed').set('Cookie', `name=${encodeURIComponent(cs.sign('legacy', secret))}`);
      await req().get('params/coockie/signed').set('Cookie', `name=${encodeURIComponent('s:' + cs.sign('forged', 'other'))}`);
      expect(spy.args.map((a) => a[0])).to.deep.eq(['hello', 'legacy', null]);
    });
  });

  describe('various tests', function () {
    it('inject service', async () => {
      const spy = VariousParams.prototype.di as sinon.SinonSpy;
      await req().get('params/mixed/di');

      expect(spy.args[0][0].constructor.name).to.eq('SomeService');
    });

    it('mixedArgs', async () => {
      const spy = VariousParams.prototype.mixedArgs as sinon.SinonSpy;
      await req()
        .post('params/mixed/mixedArgs/1?queryString=queryhello')
        .set('x-header', 'header')
        .send({
          model: {
            name: 'test',
          },
        });

      expect(spy.args[0][0].name).to.eq('test');
      expect(spy.args[0][1]).to.eq(1);
      expect(spy.args[0][2]).to.eq('header');
      expect(spy.args[0][3]).to.eq('queryhello');
    });

    it('@QueryField gets the whole query', async () => {
      const response = await req().get('params/mixed/queryField?a=1&b=x').set('Accept', 'application/json');

      expect(response).to.have.status(200);
      expect(response.body.query).to.deep.eq({ a: '1', b: 'x' });
    });
  });

  describe('from cvs file', function () {
    it('should parse csv file to objects', async () => {
      const spy = CvsFileParams.prototype.objectsFromCvs as sinon.SinonSpy;
      await req()
        .post('params/cvs/objectsFromCvs')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.cvs' });

      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0]).containSubset([
        {
          FirstName: 'Rachel',
          Identifier: 9012,
          LastName: 'Booker',
          Username: 'booker12',
        },
      ]);
    });

    it('should parse csv file to models', async () => {
      const spy = CvsFileParams.prototype.modelsFromCvs as sinon.SinonSpy;
      await req()
        .post('params/cvs/modelsFromCvs')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.cvs' });

      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0][0]).to.be.instanceOf(SampleCvsModel);
      expect(spy.args[0][0][0].Username).to.eq('booker12');
    });

    it('should parse csv file to objects with schema', async () => {
      const spy = CvsFileParams.prototype.modelsFromCvsWithSchema as sinon.SinonSpy;
      let res = await req()
        .post('params/cvs/modelsFromCvsWithSchema')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.cvs' });

      expect(res.status).to.eq(200);
      expect(spy.args[0][0]).to.be.an('array');

      res = await req()
        .post('params/cvs/modelsFromCvsWithSchema')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username_invalid.csv'), { filename: 'test.cvs' });

      expect(res.status).to.eq(400);
    });

    it('should parse csv file to objects with TypedArray and extract schema from underlying type', async () => {
      const spy = CvsFileParams.prototype.modelsFromCvsWithTypedArray as sinon.SinonSpy;
      
      // Valid data should pass schema validation
      let res = await req()
        .post('params/cvs/modelsFromCvsWithTypedArray')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.cvs' });

      expect(res.status).to.eq(200);
      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0][0]).to.be.instanceOf(CvsSampleObjectWithSchema);
      expect(spy.args[0][0][0].Username).to.eq('booker12');

      // Invalid data should fail schema validation - this tests that TypedArray schema extraction works
      res = await req()
        .post('params/cvs/modelsFromCvsWithTypedArray')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username_invalid.csv'), { filename: 'test.cvs' });

      expect(res.status).to.eq(400);
    });

    it('should parse csv file to objectst with hydrator', async () => {
      const spy = CvsFileParams.prototype.modelsFromCvsWithHydrator as sinon.SinonSpy;
      const spy2 = CvsSampleObjectWithHydratorHydrator.prototype.hydrate as sinon.SinonSpy;
      await req()
        .post('params/cvs/modelsFromCvsWithHydrator')
        .set('Accept', 'application/json')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.cvs' });
 
      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0][0]).to.be.instanceOf(CvsSampleObjectWithHydrator);
      expect(spy.args[0][0][0].Username).to.eq('booker12');

      expect(spy2.called).to.be.true;
    });

    it('should validate csv data with schema option and succeed', async () => {
      const spy = CvsFileParams.prototype.objectsFromCvsWithSchemaOption as sinon.SinonSpy;
      const res = await req()
        .post('params/cvs/objectsFromCvsWithSchemaOption')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username.csv'), { filename: 'test.csv' });

      expect(res.status).to.eq(200);
      expect(spy.args[0][0]).to.be.an('array');
      expect(spy.args[0][0]).containSubset([
        {
          FirstName: 'Rachel',
          Identifier: 9012,
          LastName: 'Booker',
          Username: 'booker12',
        },
      ]);
    });

    it('should validate csv data with schema option and fail for invalid data', async () => {
      const res = await req()
        .post('params/cvs/objectsFromCvsWithSchemaOption')
        .attach('objects', fs.readFileSync(dir('./test-files') + '/username_invalid.csv'), { filename: 'test.csv' });

      expect(res.status).to.eq(400);
      expect(res.body.detail).to.eq('CSV data validation failed');
    });
  });

  describe('from json files', function () {
    it('should parse json file to objects', async () => {
      const response = await req()
        .post('params/v1/json/objectsFromJsonFile')
        .set('Accept', 'application/json')
        .attach('objects', Buffer.from(JSON.stringify({ id: 1, name: 'test' })), { filename: 'objects.json' });

      expect(response).to.have.status(200);
      expect(response.body.objects).to.deep.eq({ id: 1, name: 'test' });
    });

    it('should parse json file to models', async () => {});

    it('should parse json file to objects with schema', async () => {});

    it('should parse json file to objectst with hydrator', async () => {});
  });
});

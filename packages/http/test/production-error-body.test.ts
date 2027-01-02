import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import { Log, LogLevel, MemoryTarget } from '@spinajs/log';
import type { ILogEntry } from '@spinajs/log';
import { Exception, Forbidden, UnexpectedServerError } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { BaseController, BasePath, Controllers, Get, HttpServer, SseResponse } from '../src/index.js';

const MEMORY = 'ProductionErrorBodyMemory';
const SECRET = 'secret detail';
const QUERY = 'SELECT password FROM users WHERE id = 42';

class CodedFailure extends Exception {
  public readonly code = 'hook_error';
}

@BasePath('production-error')
class ProductionErrorController extends BaseController {
  @Get()
  public unmapped() {
    throw Object.assign(new Error(SECRET), { query: QUERY });
  }

  @Get()
  public coded() {
    throw new CodedFailure(SECRET);
  }

  @Get()
  public mappedServerError() {
    throw new UnexpectedServerError(SECRET);
  }

  @Get()
  public forbidden() {
    throw new Forbidden('Only the owner can do that');
  }

  @Get()
  public stream() {
    return new SseResponse(() => {
      throw Object.assign(new Error(SECRET), { query: QUERY });
    });
  }

  @Get()
  public refusedStream() {
    return new SseResponse(() => Promise.reject(new Forbidden('Only the owner can do that')));
  }
}

class ProductionConfiguration extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    this.Config.configuration = { isProduction: true };
  }
}

let app: TestApp | undefined;

async function startWith(configuration: typeof TestConfiguration) {
  app = await httpApp({
    configuration,
    register: (c) => c.register(ProductionErrorController).as(BaseController),
    resolve: [Intl, Controllers],
  });
  await (await app.resolve(HttpServer)).start();

  // Loggers are cached by name for the whole process: attach the memory target to every live one.
  for (const logger of Log.Loggers.values()) {
    logger.addTarget({ name: MEMORY, type: 'MemoryTarget' }, { level: 'error' });
  }
}

async function stop() {
  for (const logger of Log.Loggers.values()) {
    await logger.removeTarget(MEMORY);
  }
  await app?.dispose();
  app = undefined;
}

function errorEntriesWith(text: string): ILogEntry[] {
  const records = DI.get(MemoryTarget)?.getRecords() ?? [];
  return records.filter((r) => r.Level === LogLevel.Error && r.Variables.error?.message === text);
}

function expectLoggedOnceWithStack(text: string) {
  const entries = errorEntriesWith(text);
  expect(entries, 'ERROR entries naming the error').to.have.length(1);
  expect(entries[0].Variables.error?.stack).to.be.a('string').and.include(text);
}

function expectRedactedProblem(body: object) {
  expect(body).to.include({ status: 500, detail: 'Internal server error' });
  expect(Object.keys(body)).to.have.members(['type', 'title', 'status', 'detail', 'instance']);
}

describe('http: a production 500 body', function () {
  this.timeout(15000);

  before(() => startWith(ProductionConfiguration));
  after(() => stop());
  beforeEach(() => DI.get(MemoryTarget)?.clear());

  it('answers an unmapped error with a fixed message and none of its properties, logging the detail', async () => {
    const res = await req().get('production-error/unmapped').set('Accept', 'application/json');

    expect(res.status).to.eq(500);
    expectRedactedProblem(res.body);
    expect(res.text).to.not.include(SECRET);
    expect(res.text).to.not.include(QUERY);
    expectLoggedOnceWithStack(SECRET);
  });

  it('keeps the code of an unmapped framework exception out of the body', async () => {
    const res = await req().get('production-error/coded').set('Accept', 'application/json');

    expect(res.status).to.eq(500);
    expectRedactedProblem(res.body);
  });

  it('keeps the detail out of the HTML answer too', async () => {
    const res = await req().get('production-error/unmapped').set('Accept', 'text/html');

    expect(res.status).to.eq(500);
    expect(res.text).to.not.include(SECRET);
    expect(res.text).to.not.include(QUERY);
  });

  it('answers an exception mapped to the server error with the same fixed message', async () => {
    const res = await req().get('production-error/mappedServerError').set('Accept', 'application/json');

    expect(res.status).to.eq(500);
    expectRedactedProblem(res.body);
    expect(res.text).to.not.include(SECRET);
    expectLoggedOnceWithStack(SECRET);
  });

  it('keeps the message of an exception mapped to another status', async () => {
    const res = await req().get('production-error/forbidden').set('Accept', 'application/json');

    expect(res.status).to.eq(403);
    expect(res.body).to.have.property('detail', 'Only the owner can do that');
  });

  it('sends the fixed message for an error in an event stream too, logging the detail', async () => {
    const res = await req().get('production-error/stream');

    expect(res.status).to.eq(200);
    expect(res.text).to.eq('event: stream-error\ndata: {"message":"Internal server error"}\n\n');
    expectLoggedOnceWithStack(SECRET);
  });

  it('keeps the message of an exception mapped to another status in an event stream', async () => {
    const res = await req().get('production-error/refusedStream');

    expect(res.text).to.eq('event: stream-error\ndata: {"message":"Only the owner can do that"}\n\n');
  });
});

describe('http: a 500 body outside production', function () {
  this.timeout(15000);

  before(() => startWith(TestConfiguration));
  after(() => stop());

  it('still carries the message', async () => {
    const res = await req().get('production-error/unmapped').set('Accept', 'application/json');

    expect(res.status).to.eq(500);
    expect(res.body).to.include({ status: 500, detail: SECRET });
  });

  it('carries the code of an unmapped framework exception', async () => {
    const res = await req().get('production-error/coded').set('Accept', 'application/json');

    expect(res.body).to.include({ status: 500, code: 'hook_error' });
  });

  it('still carries the message in an event stream', async () => {
    const res = await req().get('production-error/stream');

    expect(res.text).to.eq(`event: stream-error\ndata: {"message":"${SECRET}"}\n\n`);
  });
});

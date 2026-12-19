import 'mocha';
import { expect } from 'chai';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req } from './common.js';
import {
  BaseController,
  BasePath,
  CodedHttpException,
  Controllers,
  Get,
  HTTP_STATUS_CODE,
  HttpServer,
  Response,
  ServerMiddleware,
} from '../src/index.js';
import type { IReplyContext } from '../src/index.js';

/** Answers 202 through the `statusCode` getter, not through `_errorCode`. */
class QueuedResponse extends Response<object> {
  protected _errorCode = HTTP_STATUS_CODE.OK;
  protected _template = '';

  public get statusCode(): number {
    return this.options?.StatusCode ?? HTTP_STATUS_CODE.ACCEPTED;
  }

  public set statusCode(status: number) {
    this.options = { ...this.options, StatusCode: status };
  }
}

@BasePath('status-code')
class StatusCodeController extends BaseController {
  @Get()
  public coded() {
    throw new CodedHttpException(409, 'invoice.locked', 'The invoice is locked');
  }

  @Get()
  public queued() {
    return new QueuedResponse({ queued: true });
  }
}

const seen: number[] = [];

/** Records the status each reply carries; `x-test-status` sets another one. */
class StatusProbe extends ServerMiddleware {
  public onAfter(ctx: IReplyContext): void {
    seen.push(ctx.response.statusCode);
    const forced = ctx.req.headers['x-test-status'];
    if (typeof forced === 'string') {
      ctx.response.statusCode = Number(forced);
    }
  }
}

describe('Response.statusCode', function () {
  this.timeout(15000);

  let app: TestApp | undefined;

  before(async () => {
    app = await httpApp({
      register: (c) => {
        c.register(StatusCodeController).as(BaseController);
        c.register(StatusProbe).as(ServerMiddleware);
      },
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(() => {
    seen.length = 0;
  });

  it('is the status a CodedHttpException carries, for an onAfter hook', async () => {
    const res = await req().get('status-code/coded').set('Accept', 'application/json');

    expect(res.status).to.eq(409);
    expect(seen).to.deep.eq([409]);
  });

  it('can be set on a CodedHttpException reply by an onAfter hook', async () => {
    const res = await req().get('status-code/coded').set('Accept', 'application/json').set('x-test-status', '423');

    expect(res.status).to.eq(423);
    expect(res.body).to.deep.include({ status: 423 });
  });

  it('is what execute() answers with, so a subclass that overrides it answers its status', async () => {
    const res = await req().get('status-code/queued').set('Accept', 'application/json');

    expect(res.status).to.eq(202);
    expect(seen).to.deep.eq([202]);
  });
});

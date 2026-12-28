import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { fs, fsNative, getFs } from '@spinajs/fs';
import type { IFsLocalOptions } from '@spinajs/fs';
import { Intl } from '@spinajs/intl';
import { Log } from '@spinajs/log';
import type { TestApp } from '@spinajs/testing';

import { dir, httpApp, req } from './common.js';
import { BaseController, BasePath, Controllers, ErrorHandlerMiddleware, Get, htmlResponse, HttpServer, Ok, Response } from '../src/index.js';

// Only a broken notFound.pug: no serverError.pug and no ok.pug, as in a build that skipped copy-static.
const MISSING = dir('./missing-templates');
// Only serverError.pug: every page template is missing, the first fallback is there.
const FALLBACK = dir('./fallback-templates');

class HtmlPage extends Response {
  public async execute() {
    return htmlResponse('page.pug', {});
  }
}

@BasePath('templated')
class TemplatedController extends BaseController {
  @Get()
  public page() {
    return new Ok({ hello: 'world' });
  }

  @Get()
  public rendered() {
    return new HtmlPage();
  }
}

function getHtml(path: string) {
  return req().get(path).set('Accept', 'text/html').timeout(5000);
}

function isLocalProvider(provider: fs): provider is fsNative<IFsLocalOptions> {
  return provider instanceof fsNative;
}

function templatesFs(): fsNative<IFsLocalOptions> {
  const templates = getFs('__fs_http_response_templates__');
  if (!isLocalProvider(templates)) {
    throw new Error('__fs_http_response_templates__ is not a local file provider');
  }
  return templates;
}

describe('A missing error template', function () {
  this.timeout(20000);

  let app: TestApp | undefined;
  let warn: sinon.SinonSpy;
  let error: sinon.SinonSpy;
  let fatal: sinon.SinonSpy;
  let templates: fsNative<IFsLocalOptions>;

  before(async () => {
    app = await httpApp({
      register: (c) => c.register(TemplatedController).as(BaseController),
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();

    templates = templatesFs();

    const log = DI.resolve(Log, ['http']);
    warn = sinon.spy(log, 'warn');
    error = sinon.spy(log, 'error');
    fatal = sinon.spy(log, 'fatal');
  });

  after(async () => {
    warn?.restore();
    error?.restore();
    fatal?.restore();
    await app?.dispose();
  });

  beforeEach(() => {
    templates.Options.basePath = MISSING;
    warn.resetHistory();
    error.resetHistory();
    fatal.resetHistory();
  });

  function logsWith(text: string) {
    return [...warn.getCalls(), ...error.getCalls(), ...fatal.getCalls()].filter((call) => JSON.stringify(call.args).includes(text));
  }

  it('answers an HTML 404 whose template fails to render with the fatal page', async () => {
    const res = await getHtml('templated/nowhere');

    expect(res).to.have.status(500);
    expect(res).to.have.header('content-type', /^text\/html/);
    const ticket = /TickeT no\. (\w+)/.exec(res.text)?.[1];
    expect(ticket, res.text).to.be.a('string');
    expect(logsWith(ticket ?? '')).to.have.lengthOf(1);
  });

  it('answers an HTML page whose template file is missing with the fatal page', async () => {
    const res = await getHtml('templated/page');

    expect(res).to.have.status(500);
    expect(res).to.have.header('content-type', /^text\/html/);
    const ticket = /TickeT no\. (\w+)/.exec(res.text)?.[1];
    expect(ticket, res.text).to.be.a('string');
    expect(logsWith(ticket ?? '')).to.have.lengthOf(1);
  });

  it('answers a missing page template with serverError.pug and one warning when that is present', async () => {
    templates.Options.basePath = FALLBACK;

    const res = await getHtml('templated/page');

    expect(res).to.have.status(500);
    expect(res).to.have.header('content-type', /^text\/html/);
    expect(res.text).to.contain('fallback server error page');
    expect(warn.getCalls().filter((call) => String(call.args[1]).startsWith('Cannot render html file'))).to.have.lengthOf(1);
    expect(logsWith('fatal page')).to.be.empty;
  });

  it('logs the ticket of the fatal page it sends when the error reply itself fails', async () => {
    const reply = sinon.stub(ErrorHandlerMiddleware.prototype, 'reply').throws(new Error('no reply'));

    try {
      const res = await getHtml('templated/nowhere');

      expect(res).to.have.status(500);
      const ticket = /TickeT no\. (\w+)/.exec(res.text)?.[1];
      expect(ticket, res.text).to.be.a('string');
      expect(logsWith(ticket ?? '')).to.have.lengthOf(1);
    } finally {
      reply.restore();
    }
  });

  it('answers a client that does not accept HTML with 400 and JSON', async () => {
    const res = await req().get('templated/rendered').set('Accept', 'application/json').timeout(5000);

    expect(res).to.have.status(400);
    expect(res).to.have.header('content-type', /^application\/json/);
    expect(res.body).to.deep.equal({ error: { message: 'invalid request content type', code: 400 } });
    expect(logsWith('fatal page')).to.be.empty;
  });
});

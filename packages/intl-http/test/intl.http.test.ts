import 'mocha';

import { expect } from 'chai';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Configuration } from '@spinajs/configuration';
import { Controllers, HttpServer, Ok, ServerMiddleware } from '@spinajs/http';
import type { IMiddlewareContext, Request } from '@spinajs/http';
import { InvalidArgument } from '@spinajs/exceptions';
import { Intl } from '@spinajs/intl';
import sinon from 'sinon';
import { req, TestConfiguration } from './common.js';
import { IntlHttpMiddleware } from '../src/index.js';
import { TestResponses } from './controllers/TestResponses.js';

const headerOf = (res: unknown, name: string): string | undefined => (res as { header: Record<string, string | undefined> }).header[name];
const varyOf = (res: unknown): string[] => (headerOf(res, 'vary') ?? '').split(/\s*,\s*/);

/** Runs after IntlHttpMiddleware, as an application's own rule does. */
class ProfileLanguage extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 2;
  }

  public onBefore({ req, storage }: IMiddlewareContext): void {
    const language = req.headers['x-profile-language'];
    if (typeof language === 'string') storage.language = language;
  }
}

describe('http & controller tests', function () {
  this.timeout(25000);

  const middlewareSandbox = sinon.createSandbox();

  before(async () => {
    DI.register(TestConfiguration).as(Configuration);
    DI.register(ProfileLanguage).as(ServerMiddleware);

    const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
    for (const b of bootstrappers) {
      await b.bootstrap();
    }

    await DI.resolve(Configuration);
    await DI.resolve(fsService);
    await DI.resolve(Intl);
    await DI.resolve(Controllers);
    const server = await DI.resolve(HttpServer);

    server.start();
  });

  after(async () => {
    const server = await DI.resolve(HttpServer);
    server.stop();

    middlewareSandbox.restore();
  });

  afterEach(() => {
    sinon.restore();
  });

  it('Pug resposne should be internationalized', async () => {
    let response = await req().get('responses/testPugIntl?lang=en').set('Accept', 'text/html').send();
    expect(response).to.have.status(200);
    expect(response).to.be.html;
    expect(response.text).to.eq('<html><head><title> Sample view</title></head><body>   <p>sample view</p><p>hello world</p></body></html>');

    response = await req().get('responses/testPugIntl?lang=pl').set('Accept', 'text/html').send();
    expect(response).to.have.status(200);
    expect(response).to.be.html;
    expect(response.text).to.eq('<html><head><title> Sample view</title></head><body>   <p>sample view</p><p>witaj świecie</p></body></html>');
  });

  it('Query param should be ok', async () => {
    const s = sinon.spy(TestResponses.prototype, 'testLangFromParam');

    let response = await req().get('responses/testLangFromParam?lang=en').set('Accept', 'application/json').send();
    expect(response).to.have.status(200);
    expect(s.callCount).to.eq(1);
    expect(s.args[0][0]).to.eq('en');
  });

  it('reads the language from a cookie: the built-in cookie parser (Order 0.5) runs before IntlHttpMiddleware (Order 1)', async () => {
    const response = await req().get('responses/testPugIntl').set('Accept', 'text/html').set('Cookie', 'lang=en').send();
    expect(response).to.have.status(200);
    expect(response.text).to.contain('<p>hello world</p>');
  });

  it('ignores a cookie of the same name that is no language, and reads the header next', async () => {
    const get = () => req().get('responses/testLangFromParam').set('Accept', 'application/json').set('Cookie', 'lang=english');

    const fallback = await get().send();
    expect(fallback).to.have.status(200);
    expect(fallback.body).to.deep.eq({ lang: 'pl' });

    const fromHeader = await get().set('X-Lang', 'en').send();
    expect(fromHeader.body).to.deep.eq({ lang: 'en' });
  });

  it('answers 400 for a query or a header that is no language', async () => {
    const query = await req().get('responses/testLangFromParam?lang=english').set('Accept', 'application/json').set('Cookie', 'lang=en').send();
    expect(query).to.have.status(400);

    const header = await req().get('responses/testLangFromParam').set('Accept', 'application/json').set('Cookie', 'lang=english').set('X-Lang', 'english').send();
    expect(header).to.have.status(400);
  });

  it('Query param should be ok with allowed languages', async () => {
    const s = sinon.spy(TestResponses.prototype, 'testLangAllowedLanguages');

    let response = await req().get('responses/testLangAllowedLanguages?lang=en').set('Accept', 'application/json').send();
    expect(response).to.have.status(200);
    expect(s.callCount).to.eq(1);
    expect(s.args[0][0]).to.eq('en');
  });

  it('Query param should not be ok with not allowed language', async () => {
    let response = await req().get('responses/testLangAllowedLanguages?lang=de').set('Accept', 'application/json').send();
    expect(response).to.have.status(400);
  });

  it('Query param faild with validation', async () => {
    let response = await req().get('responses/testLangAllowedLanguages?lang=de_dddd').set('Accept', 'application/json').send();
    expect(response).to.have.status(400);
  });

  it('Default language outside allowed languages should fail', async () => {
    let response = await req().get('responses/testLangDefaultNotAllowed').set('Accept', 'application/json').send();
    expect(response).to.have.status(400);
  });

  it('@Lang() gives the language a later middleware stored', async () => {
    const response = await req().get('responses/testLangFromParam').set('Accept', 'application/json').set('X-Profile-Language', 'de').send();
    expect(response.body).to.deep.eq({ lang: 'de' });
    expect(headerOf(response, 'content-language')).to.eq('de');
  });

  it('@Lang() checks the stored language against its allowed languages', async () => {
    const refused = await req().get('responses/testLangAllowedLanguages?lang=en').set('Accept', 'application/json').set('X-Profile-Language', 'de').send();
    expect(refused).to.have.status(400);

    const taken = await req().get('responses/testLangDefaultNotAllowed').set('Accept', 'application/json').set('X-Profile-Language', 'de').send();
    expect(taken).to.have.status(200);
  });

  describe('IntlHttpMiddleware', () => {
    const context = (over: Record<string, unknown> = {}): IMiddlewareContext => {
      const req = { query: {}, cookies: {}, headers: {}, storage: {}, ...over } as unknown as Request;
      return { req, res: {} as never, storage: req.storage };
    };

    it('stores the explicit language, else intl.defaultLocale', async () => {
      const mw = await DI.resolve(IntlHttpMiddleware);
      const explicit = context({ query: { lang: 'en' } });
      const none = context();

      await mw.onBefore(explicit);
      await mw.onBefore(none);

      expect(explicit.storage.language).to.eq('en');
      expect(none.storage.language).to.eq('pl');
    });

    it('throws InvalidArgument for a value that is not 2 to 5 characters', async () => {
      const mw = await DI.resolve(IntlHttpMiddleware);
      expect(() => mw.onBefore(context({ headers: { 'x-lang': 'toolong' } }))).to.throw(InvalidArgument);
    });

    it('a subclass changes the detection with detectLanguage()', async () => {
      class FromHost extends IntlHttpMiddleware {
        protected detectLanguage(req: Request): string {
          const detected = super.detectLanguage(req);
          return req.hostname === 'shop.example.de' && detected === this.defaultLocale ? 'de' : detected;
        }
      }
      const mw = await DI.resolve(FromHost);
      const derived = context({ hostname: 'shop.example.de' });
      const explicit = context({ hostname: 'shop.example.de', query: { lang: 'en' } });

      await mw.onBefore(derived);
      await mw.onBefore(explicit);

      expect(derived.storage.language).to.eq('de');
      expect(explicit.storage.language).to.eq('en');
    });

    it('answers Content-Language with the detected language, and Vary on what the detection reads', async () => {
      const explicit = await req().get('responses/testLangFromParam?lang=en').set('Accept', 'application/json').send();
      expect(headerOf(explicit, 'content-language')).to.eq('en');
      expect(varyOf(explicit)).to.include.members(['Cookie', 'X-Lang']);

      const fallback = await req().get('responses/testLangFromParam').set('Accept', 'application/json').send();
      expect(headerOf(fallback, 'content-language')).to.eq('pl');
    });

    it("keeps the answer's own Content-Language", async () => {
      const response = await req().get('responses/testOwnContentLanguage?lang=en').set('Accept', 'application/json').send();
      expect(headerOf(response, 'content-language')).to.eq('de');
    });

    it('adds to the Vary of CORS', async () => {
      const response = await req().get('responses/testLangFromParam').set('Accept', 'application/json').send();
      expect(varyOf(response).slice(0, 3)).to.deep.eq(['Origin', 'Cookie', 'X-Lang']);
    });

    it('answers a value that is no language tag without Content-Language, never with a 500', async () => {
      for (const lang of ['%C4%85%C4%99', 'a%0D%0Ab']) {
        const response = await req().get(`responses/testLangFromParam?lang=${lang}`).set('Accept', 'application/json').send();
        expect(response, lang).to.have.status(200);
        expect(headerOf(response, 'content-language'), lang).to.be.undefined;
        expect(varyOf(response), lang).to.include.members(['Cookie', 'X-Lang']);
      }
    });

    it('answers pt_BR as the language tag pt-BR', async () => {
      const response = await req().get('responses/testLangFromParam?lang=pt_BR').set('Accept', 'application/json').send();
      expect(headerOf(response, 'content-language')).to.eq('pt-BR');
    });

    it('sets no Vary with intl.http.vary false, Content-Language still', async () => {
      const mw = await DI.resolve(IntlHttpMiddleware);
      const set: Record<string, string> = {};
      const res = { hasHeader: (n: string) => n in set, setHeader: (n: string, v: string) => (set[n] = v), vary: (v: string) => (set['Vary'] = v) };
      Object.defineProperty(mw, 'Vary', { value: false, configurable: true });
      try {
        mw.onAfter({ req: {} as never, res: res as never, storage: { language: 'en' } as never, response: new Ok({}) });
      } finally {
        Object.defineProperty(mw, 'Vary', { value: true, configurable: true });
      }
      expect(set).to.deep.eq({ 'Content-Language': 'en' });
    });

    it("leaves the answer's own Vary: * alone", async () => {
      const mw = await DI.resolve(IntlHttpMiddleware);
      const response = new Ok({}, { Headers: [{ Name: 'Vary', Value: '*' }] });
      const res = { hasHeader: () => false, getHeader: () => undefined, setHeader: () => undefined };
      mw.onAfter({ req: {} as never, res: res as never, storage: { language: 'en' } as never, response });
      expect(response.headers.find((h) => h.Name === 'Vary')?.Value).to.eq('*');
    });

    it("joins the answer's own Vary and the one of CORS", async () => {
      const response = await req().get('responses/testOwnVary').set('Accept', 'application/json').set('Origin', 'http://partner.example').send();
      expect(varyOf(response).slice(0, 4)).to.deep.eq(['Origin', 'Accept', 'cookie', 'X-Lang']);
    });

    it('answers 400 through the server for a bad language on any path', async () => {
      const response = await req().get('responses/testLangFromParam?lang=toolong').set('Accept', 'application/json').send();
      expect(response).to.have.status(400);
    });
  });
});

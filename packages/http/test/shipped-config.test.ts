import 'mocha';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'chai';
import chai from 'chai';
import chaiHttp from 'chai-http';
import express from 'express';
import '@spinajs/log';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import { DataValidator } from '@spinajs/validation';

// The built config: ts-node's type check rejects the default helmet import that the build accepts.
import shipped from '../lib/config/http.js';
import { closeLoopbackServers, loopbackOrigin } from './support/loopback.js';
import { HTTP_PUBLIC_COOKIE_SECRET } from '../src/cookie.js';
import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';

chai.use(chaiHttp);

describe('shipped http config', () => {
  after(closeLoopbackServers);

  it('sends Referrer-Policy strict-origin-when-cross-origin, so same-origin form posts keep their Origin (A22)', async () => {
    const app = express();
    for (const m of shipped.http.middlewares) app.use(m as express.RequestHandler);
    app.all('/probe', (_req, res) => {
      res.json({ ok: true });
    });

    const res = await chai.request(await loopbackOrigin(app)).get('/probe');
    expect(res.status).to.eq(200);
    expect(res.header['referrer-policy']).to.eq('strict-origin-when-cross-origin');
    // The other helmet defaults stay.
    expect(res.header['x-content-type-options']).to.eq('nosniff');
    expect(res.header['content-security-policy']).to.be.a('string');
    expect(res.header['strict-transport-security']).to.be.a('string');
  });
});

describe('shipped http config beside the shipped config of validation', () => {
  afterEach(disposeTestApps);

  it('adds its strict prefix to the shipped ones: an authn. schema is still validated without coercion', async function () {
    // Loads the config files of every installed package.
    this.timeout(60000);
    const { container } = await createTestApp({ scope: 'child', bootstrap: false, configuration: FrameworkConfiguration });
    const validator = await container.resolve(DataValidator);
    const accepts = ($id: string) => validator.tryValidate({ $id, type: 'object', properties: { ttl: { type: 'number' } } }, { ttl: '5' })[0];

    expect(accepts('authn.test.prefix')).to.eq(false);
    expect(accepts('http.rateLimit.test.prefix')).to.eq(false);
    expect(accepts('app.test.prefix'), 'a schema outside the prefixes').to.eq(true);
  });
});

describe('shipped http phrases', () => {
  it('are in the built package, where system.dirs.locales looks for them', () => {
    const files = (path: string) => readdirSync(new URL(path, import.meta.url));

    expect(files('../lib/locales')).to.deep.eq(files('../src/locales'));
  });

  it('leave a phrase of the application in its default language, for a language only this package has a table for', async () => {
    const locales = mkdtempSync(join(tmpdir(), 'http-phrases-'));
    writeFileSync(join(locales, 'de.json'), JSON.stringify({ 'invoice.title': 'Rechnung' }));
    try {
      const app = await createTestApp({ config: { system: { dirs: { locales: [fileURLToPath(new URL('../lib/locales', import.meta.url)), locales] } }, intl: { defaultLocale: 'de' } } });
      const intl = await app.resolve(Intl);

      expect(intl.__({ phrase: 'Not found', locale: 'en' })).to.eq('Resource not found');
      expect(intl.__({ phrase: 'invoice.title', locale: 'en' })).to.eq('Rechnung');
    } finally {
      await disposeTestApps();
      rmSync(locales, { recursive: true, force: true });
    }
  });
});

describe('shipped http config and the http schema', () => {
  afterEach(disposeTestApps);

  const schemaDefaults = async (): Promise<Record<string, unknown>> => {
    const { config } = await createTestApp({ scope: 'child', bootstrap: false, schemas: [HTTP_CONFIGURATION_SCHEMA], config: {} });
    return config.get<Record<string, unknown>>('http');
  };

  it('ships the schema defaults, besides the cookie secret, the port, the helmet handlers and its static folder', async () => {
    const { cookie, middlewares, Static, port, ...rest } = shipped.http;
    const { secret, ...cookieRest } = cookie;
    const { middlewares: noHandlers, Static: noFolders, ...defaults } = await schemaDefaults();

    expect({ ...rest, cookie: cookieRest }).to.deep.eq(defaults);
    expect(secret).to.eq(HTTP_PUBLIC_COOKIE_SECRET);
    expect(port).to.eq(1337);
    expect(middlewares).to.not.be.empty;
    expect(Static).to.have.length(1);
    expect(noHandlers).to.deep.eq([]);
    expect(noFolders).to.deep.eq([]);
  });

  it('passes the schema', async () => {
    expect(await configurationViolations({ schemas: [HTTP_CONFIGURATION_SCHEMA], config: { http: shipped.http } })).to.deep.eq([]);
  });
});

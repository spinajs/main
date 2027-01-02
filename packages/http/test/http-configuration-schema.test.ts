import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import Ajv from 'ajv';

import { HTTP_CONFIGURATION_SCHEMA } from '../src/schemas/http.configuration.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [HTTP_CONFIGURATION_SCHEMA];
const bad = (http: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { http } });

describe('http configuration schema', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('gives an unconfigured http module no trusted proxy and a disabled throttle', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('http.trustProxy')).to.eq(null);
      expect(configuration.get('http.throttle')).to.deep.eq({ enabled: false, rules: [], ipv6Prefix: 64 });
    });

    it('keeps a configured throttle and fills the rest', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { throttle: { rules: [{ path: '/auth', limit: 5, windowSeconds: 60 }] } } } });
      expect(configuration.get('http.throttle.enabled')).to.eq(false);
      expect(configuration.get('http.throttle.rules')).to.deep.eq([{ path: '/auth', limit: 5, windowSeconds: 60 }]);
    });
  });

  describe('cookie.secret', () => {
    it('refuses a value whose protocol is not registered, in any case', async () => {
      for (const secret of ['aws-secrets://prod/cookie-secret', 'AWS-Secrets://prod/cookie-secret']) {
        expect(await bad({ cookie: { secret } }), secret).to.deep.eq(['http.cookie.secret']);
      }
    });

    it('accepts a secret that holds :// further on', async () => {
      expect(await bad({ cookie: { secret: 'a+b/c=://d' } })).to.deep.eq([]);
    });
  });

  describe('cookie.options', () => {
    it('keeps the other defaults when the app sets one option', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { cookie: { options: { sameSite: 'lax' } } } } });
      expect(configuration.get('http.cookie.options')).to.deep.eq({ maxAge: 900000, httpOnly: true, sameSite: 'lax' });
    });
  });

  describe('export.maxRows', () => {
    it('defaults to 10000, also when the app sets no export', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('http.export.maxRows')).to.eq(10000);
    });

    it('refuses a misspelt key and a cap below 1', async () => {
      expect(await bad({ export: { maxrows: 5 } })).to.not.deep.eq([]);
      expect(await bad({ export: { maxRows: 0 } })).to.deep.eq(['http.export.maxRows']);
      expect(await bad({ export: { maxRows: 5 } })).to.deep.eq([]);
    });
  });

  describe('static.order', () => {
    it('defaults to 4.5', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('http.static.order')).to.eq(4.5);
    });

    it('accepts a finite number, refuses anything else', async () => {
      expect(await bad({ static: { order: 4.5 } })).to.deep.eq([]);
      // the helper passes the config through JSON, where Infinity is null; '1e999' is coerced to it
      expect(await bad({ static: { order: '1e999' } })).to.include('http.static.order');
      expect(await bad({ static: { order: 'late' } })).to.include('http.static.order');
    });
  });

  describe('Static', () => {
    it('accepts entries with a route, a path and express.static options', async () => {
      expect(await bad({ static: { enabled: false }, Static: [{ Path: '/srv/a' }, { Route: '/b', Path: '/srv/b', Options: { maxAge: '1d', immutable: true, index: false, extensions: ['html'], dotfiles: 'deny' } }] })).to.deep.eq([]);
    });

    it('refuses a misspelt key, a route without a leading slash and an unknown option', async () => {
      expect(await bad({ Static: [{ Route: '/a', Pth: '/srv/a' }] })).to.not.deep.eq([]);
      expect(await bad({ Static: [{ Route: 'a', Path: '/srv/a' }] })).to.not.deep.eq([]);
      expect(await bad({ Static: [{ Path: '/srv/a', Options: { maxage: 1 } }] })).to.not.deep.eq([]);
      expect(await bad({ static: { order: 4.5, enable: true } })).to.not.deep.eq([]);
    });
  });

  describe('bodyParsers', () => {
    it('accepts the four parsers, refuses a misspelt key', async () => {
      expect(await bad({ bodyParsers: { json: { limit: '1mb' }, urlencoded: {}, text: { enabled: false }, cookies: {} } })).to.deep.eq([]);
      expect(await bad({ bodyParsers: { jsn: { limit: '1mb' } } })).to.include('http.bodyParsers.jsn');
    });
  });

  describe('trustProxy', () => {
    it('accepts a hop count, 0, a list and a comma-separated string unchanged', async () => {
      for (const value of [0, 2, ['10.0.0.0/8', 'loopback'], '10.0.0.1, 10.0.0.2', null]) {
        const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { trustProxy: value } } });
        expect(configuration.get('http.trustProxy'), JSON.stringify(value)).to.deep.eq(value);
      }
    });

    it('turns true into one hop, never trust-all', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { trustProxy: true } } });
      expect(configuration.get('http.trustProxy')).to.eq(1);
    });

    it('accepts a string that only looks like a number but is not one', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { trustProxy: '1x5' } } });
      expect(configuration.get('http.trustProxy')).to.eq('1x5');
    });

    it('names http.trustProxy for a negative count, a fraction and an object', async () => {
      for (const value of [-1, 1.5, {}]) expect(await bad({ trustProxy: value }), JSON.stringify(value)).to.include('http.trustProxy');
    });
  });

  describe('cookie.secret', () => {
    it('refuses an empty secret and a null one (coerced to empty)', async () => {
      expect(await bad({ cookie: { secret: '' } })).to.include('http.cookie.secret');
      expect(await bad({ cookie: { secret: null } })).to.include('http.cookie.secret');
    });

    it('accepts a secret', async () => {
      expect(await bad({ cookie: { secret: 'k'.repeat(40) } })).to.deep.eq([]);
    });
  });

  describe('cors', () => {
    it('accepts no CORS, listed origins and the wildcard', async () => {
      for (const cors of [false, null, {}, { origins: [] }, { origins: null }, { origins: ['*', 'https://app.example.com:8443'] }, { origins: ['https://app.example.com/'], exposedHeaders: ['x-a'], allowedHeaders: 'x-b, x-c' }]) {
        expect(await bad({ cors }), JSON.stringify(cors)).to.deep.eq([]);
      }
    });

    it('names the bad origin entry', async () => {
      const entries = ['partner.example.org', 'https://partner.example.org/app', 'https://*.example.org', 'https://user@partner.example.org', 'https://a\\b.com', 'null', ''];
      for (const entry of entries) expect(await bad({ cors: { origins: ['https://ok.example.com', entry] } }), JSON.stringify(entry)).to.include('http.cors.origins.1');
      expect(await bad({ cors: { origins: 'https://ok.example.com' } })).to.include('http.cors.origins');
    });
  });

  describe('ajv strict mode', () => {
    it('compiles without a strict-mode warning', () => {
      const warnings: string[] = [];
      const logger = { log: () => undefined, error: () => undefined, warn: (m: string) => warnings.push(m) };
      const Ctor = ((Ajv as unknown as { default?: unknown }).default ?? Ajv) as unknown as new (o: object) => { addKeyword(k: string): void; compile(s: object): unknown };
      const ajv = new Ctor({ logger, allErrors: true, removeAdditional: true, useDefaults: true, coerceTypes: true, $data: true, strict: true });
      ajv.addKeyword('$configurationModule');
      ajv.compile(HTTP_CONFIGURATION_SCHEMA);
      expect(warnings).to.deep.eq([]);
    });

    it('keeps a null header list and a string one apart from coercion', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { http: { cors: { exposedHeaders: null, allowedHeaders: 'x-a' } } } });
      expect(configuration.get('http.cors.exposedHeaders')).to.eq(null);
      expect(configuration.get('http.cors.allowedHeaders')).to.eq('x-a');
    });
  });

  describe('throttle', () => {
    it('names the bad rule field', async () => {
      expect(await bad({ throttle: { rules: [{ path: '/a', limit: -1, windowSeconds: 60 }] } })).to.include('http.throttle.rules.0.limit');
      expect(await bad({ throttle: { rules: [{ path: '/a', limit: 0, windowSeconds: 60 }] } }), 'limit 0 closes the path').to.deep.eq([]);
      expect(await bad({ throttle: { rules: [{ path: '/a', limit: 5, windowSeconds: 0 }] } })).to.include('http.throttle.rules.0.windowSeconds');
      expect(await bad({ throttle: { rules: [{ path: '/a', limit: 5, windowSeconds: 60, headers: 'yes' }] } })).to.include('http.throttle.rules.0.headers');
      expect(await bad({ throttle: { rules: [{ path: '/a', limit: 5, windowSeconds: 1.5 }] } })).to.include('http.throttle.rules.0.windowSeconds');
      expect(await bad({ throttle: { rules: [{ path: '', limit: 5, windowSeconds: 60 }] } })).to.include('http.throttle.rules.0.path');
      for (const ipv6Prefix of [15, 129, 64.5]) expect(await bad({ throttle: { ipv6Prefix } }), String(ipv6Prefix)).to.include('http.throttle.ipv6Prefix');
      expect(await bad({ throttle: { rules: [{ limit: 5, windowSeconds: 60 }] } })).to.include('http.throttle.rules.0.path');
      expect(await bad({ throttle: { enabled: 'maybe' } })).to.include('http.throttle.enabled');
      expect(await bad({ throttle: { ipv6prefix: 56 } })).to.include('http.throttle.ipv6prefix');
    });
  });

  describe('routes.middlewares', () => {
    it('defaults to no global route middleware', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('http.routes.middlewares')).to.deep.eq([]);
    });

    it('accepts names, classes and { service, options } entries', async () => {
      class SomeMiddleware {}
      expect(await bad({ routes: { middlewares: ['RouteTiming', SomeMiddleware, { service: 'CacheControl', options: [60] }] } })).to.deep.eq([]);
    });

    it('names http.routes.middlewares when it is not a list', async () => {
      expect(await bad({ routes: { middlewares: { service: 'RouteTiming' } } })).to.include('http.routes.middlewares');
    });
  });

  it('leaves http.socket to the http-socket schema', async () => {
    expect(await bad({ socket: { maxPayloadBytes: 0 } })).to.deep.eq([]);
  });

  it('reports every violation, not the first', async () => {
    const found = await bad({ trustProxy: -1, cors: { origins: ['nope'] }, throttle: { rules: [{ path: '/a', limit: -1, windowSeconds: 60 }] } });
    expect(found).to.include.members(['http.trustProxy', 'http.cors.origins.0', 'http.throttle.rules.0.limit']);
  });
});

describe('http configuration schema registration', () => {
  it('registers the schema when the module loads', () => {
    const schemas = (DI.get(Array.ofType('__configurationSchema__' as never)) as unknown[] | null) ?? [];
    expect(schemas).to.include(HTTP_CONFIGURATION_SCHEMA);
  });
});

import { FrameworkConfiguration } from '@spinajs/configuration';
import { join, normalize, resolve } from 'path';
import os from 'os';
import chai from 'chai';
import chaiHttp from 'chai-http';
import chaiAsPromised from 'chai-as-promised';
import express from 'express';

import fragment from '../src/config/telemetry.js';

chai.use(chaiHttp);
chai.use(chaiAsPromised);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

export function srcDir(path: string) {
  return resolve(normalize(join(process.cwd(), 'src', path)));
}

/**
 * Port for the test HTTP server. Deliberately NOT one of the common ones —
 * common ports such as 1337 collide with a concurrent test run in
 * another checkout of this monorepo and fail these tests with connection
 * errors. Keep this distinctive.
 */
export const TEST_PORT = 34871;

export const TEST_TOKEN = 'test-token-123';

/** The `telemetry.auth` section of an app that configures nothing. */
export const TELEMETRY_AUTH = {
  token: '',
  skipInDevelopment: false,
  domain: 'root',
  policies: {
    metrics: 'AccessPolicy',
    stats: 'AccessPolicy',
    timeline: 'AccessPolicy',
    routes: 'AccessPolicy',
    perf: 'AccessPolicy',
    health: 'PublicPolicy',
    ready: 'PublicPolicy',
    probeDetail: 'AccessPolicy',
  },
  permissions: {
    metrics: 'telemetry:read',
    stats: 'telemetry:read',
    timeline: 'telemetry:read',
    routes: 'telemetry:read',
    perf: 'telemetry:read',
    probeDetail: 'telemetry:read',
  },
};

/**
 * Boots the telemetry controllers from `src` ( not the compiled `lib` ). The
 * checks are active: `telemetry.auth.skipInDevelopment` is false.
 */
export class TelemetryTestConfiguration extends FrameworkConfiguration {
  public async load(): Promise<void> {
    await super.load();

    this.Config = testConfig();
  }
}

// DI registers a type once per class name, and authz-testing's in-memory TestConfiguration has this
// name too, so the class carries its own name and the suites keep theirs.
export const TestConfiguration = TelemetryTestConfiguration;

/** The configuration every telemetry test app boots with. */
export function testConfig(): Record<string, any> {
  return {
    configuration: {
      isDevelopment: false,
    },
    system: {
      dirs: {
        // http's error-page pug templates render `__( )` translate helpers, so
        // the intl locales dir must be present or forbidden.pug / serverError.pug
        // fail to render and the framework falls back to a 500.
        locales: [resolve(normalize(join(process.cwd(), '..', 'http', 'src', 'locales')))],
        // http-swagger's controllers ship in its COMPILED dir ( that is the path
        // its own config declares ). Listed here for EVERY suite, not just the
        // openapi one, because reflection's `@ListFromFiles` memoizes the
        // file-scanned controller list for the life of the process — whichever
        // suite boots first fixes the list, so a directory added later is never
        // scanned and `docs/swagger.json` would 404 in a whole-suite run.
        controllers: [srcDir('./controllers'), resolve(normalize(join(process.cwd(), '..', 'http-swagger', 'lib', 'controllers')))],
      },
    },
    intl: {
      locales: ['en', 'pl'],
      defaultLocale: 'en',
      queryParameter: 'lang',
    },
    fs: {
      defaultProvider: 'fs-temp',
      providers: [
        { service: 'fsNative', name: 'fs-temp', basePath: dir('./cache') },
        { service: 'fsNative', name: '__file_upload_default_provider__', basePath: os.tmpdir() },
        { service: 'fsNative', name: '__fs_controller_cache__', basePath: dir('./cache') },
        { service: 'fsNative', name: '__fs_swagger_cache__', basePath: dir('./cache') },
        { service: 'fsNative', name: '__fs_swagger_views__', basePath: resolve(normalize(join(process.cwd(), '..', 'http-swagger', 'src', 'views'))) },
        { service: 'fsNative', name: '__fs_http_response_templates__', basePath: resolve(normalize(join(process.cwd(), '..', 'http', 'src', 'views', 'responses'))) },
        { service: 'fsNative', name: '__fs_http_templates__', basePath: dir('./cache') },
      ],
    },
    logger: {
      targets: [{ name: 'Empty', type: 'ConsoleTarget' }],
      rules: [{ name: '*', level: 'error', target: 'Empty' }],
    },
    http: {
      port: TEST_PORT,
      cookie: { secret: 'dsa12!@E#!$' },
      middlewares: [express.json({ limit: '5mb' }), express.urlencoded({ extended: true })],
      AcceptHeaders: 1 | 2,
      swagger: {
        enabled: true,
        title: 'Telemetry API',
        version: '1.0.0',
        ui: { cssUrl: '/docs/ui/swagger-ui.css', bundleUrl: '/docs/ui/swagger-ui-bundle.js', presetUrl: '/docs/ui/swagger-ui-standalone-preset.js', pageTitle: 'Telemetry API' },
      },
    },
    // As an app merges the telemetry and authz-http config fragments; this in-memory configuration applies no schema defaults.
    authz: {
      ...structuredClone(fragment.authz),
      http: { services: [], explainRoute: { enabled: false, permission: 'authz:explain' }, links: { query: 'link', header: 'X-Authz-Link', cookie: null }, access: { domain: 'root' }, admin: { domain: 'root' } },
      principals: { anonymous: { enabled: true } },
    },
    telemetry: {
      auth: {
        ...structuredClone(TELEMETRY_AUTH),
        token: TEST_TOKEN,
      },
      collectDefaultMetrics: false,
      prefix: 'http',
      buckets: [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000],
      apdexThresholdMs: 25,
      timeline: { length: 60, bucketMs: 60_000 },
      routes: { enabled: true, maxEntries: 500 },
      perf: { enabled: true, maxNames: 200 },
      health: { timeoutMs: 2000, failOnDegraded: false, version: '9.9.9' },
    },
  };
}

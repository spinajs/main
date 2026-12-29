/* eslint-disable @typescript-eslint/no-unsafe-call */
/* eslint-disable @typescript-eslint/no-floating-promises */
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVar, StaticConfigurationSource } from '@spinajs/configuration-common';

import { BrowserFrameworkConfiguration } from '../src/configuration.browser.js';
import * as browserEntry from '../src/index.browser.js';

function cfg() {
  return DI.resolve<Configuration>(Configuration);
}

/**
 * Track everything we register and unregister it afterwards. We must NOT use
 * DI.clearRegistry() here: it would wipe the import-time @Injectable
 * registrations other suites in this mocha process rely on ( JsFileSource,
 * JsonFileSource, config variables, ... ) — decorators only run once.
 */
const registered: unknown[] = [];

function track<T>(type: T): T {
  registered.push(type);
  return type;
}

describe('Browser configuration tests', () => {
  beforeEach(() => {
    DI.clearCache();
    // @Injectable(Configuration) already registered BrowserFrameworkConfiguration at
    // import time — BEFORE the node FrameworkConfiguration decorator ran — and
    // re-registering is name-deduped. Unregister first so ours is appended LAST
    // ( the container resolves the last registered implementation ).
    DI.unregister(BrowserFrameworkConfiguration);
    DI.register(track(BrowserFrameworkConfiguration)).as(Configuration);
  });

  afterEach(() => {
    DI.clearCache();
    registered.splice(0).forEach((t) => DI.unregister(t as never));
  });

  it('Should resolve with no sources registered', async () => {
    const config = await cfg();
    expect(config).to.be.instanceOf(BrowserFrameworkConfiguration);
    expect(config.get('anything', 'fallback')).to.eq('fallback');
  });

  it('Should load config from a static source', async () => {
    DI.register(track(StaticConfigurationSource({ a: 1, nested: { b: 2 } }))).as(ConfigurationSource);

    const config = await cfg();
    expect(config.get('a')).to.eq(1);
    expect(config.get('nested.b')).to.eq(2);
    expect(config.get(['nested', 'b'])).to.eq(2);
  });

  it('Should read a value and a named service with functions of the browser entry', async () => {
    class Sender {}
    class SmtpSender extends Sender {}
    DI.register(track(StaticConfigurationSource({ mail: { retries: 3, sender: 'SmtpSender' } }))).as(ConfigurationSource);
    DI.register(track(SmtpSender)).as(Sender);

    await cfg();
    expect(browserEntry.cfg('mail.retries')).to.eq(3);
    expect(await browserEntry.resolveNamedService(DI.RootContainer, 'mail.sender', Sender)).to.be.instanceOf(SmtpSender);
  });

  it('Should support set and merge at runtime', async () => {
    DI.register(track(StaticConfigurationSource({ a: 1, obj: { x: 1 } }))).as(ConfigurationSource);

    const config = await cfg();
    config.set('a', 42);
    expect(config.get('a')).to.eq(42);

    config.merge('obj', { y: 2 });
    expect(config.get('obj.x')).to.eq(1);
    expect(config.get('obj.y')).to.eq(2);
  });

  // Every object of the process reads from Object.prototype, so a write there leaks into all of them.
  describe('a change never reaches Object.prototype', () => {
    const inherited = () => ({}) as Record<string, unknown>;
    const parsed = (json: string): unknown => JSON.parse(json);

    afterEach(() => {
      delete (Object.prototype as Record<string, unknown>).polluted;
    });

    const changes: [string, (config: Configuration) => void][] = [
      ["merge('__proto__')", (c) => c.merge('__proto__', { polluted: true })],
      ["merge(['__proto__'])", (c) => c.merge(['__proto__'], { polluted: true })],
      ['merge() below an existing key', (c) => c.merge('obj.nested.__proto__', { polluted: true })],
      ['merge() through a constructor', (c) => c.merge('obj.constructor.prototype', { polluted: true })],
      ['merge() of a value that holds the key', (c) => c.merge('obj', parsed('{"nested":{"__proto__":{"polluted":true}}}'))],
      ['merge() of a value that holds a constructor', (c) => c.merge('obj', parsed('{"nested":{"constructor":{"prototype":{"polluted":true}}}}'))],
      ["set('__proto__.polluted')", (c) => c.set('__proto__.polluted', true)],
      ['set() below an existing key', (c) => c.set('obj.nested.__proto__.polluted', true)],
    ];

    for (const [name, change] of changes) {
      it(name, async () => {
        DI.register(track(StaticConfigurationSource({ obj: { nested: { x: 1 } } }))).as(ConfigurationSource);
        const config = await cfg();

        change(config);

        expect(inherited().polluted).to.eq(undefined);
        expect(config.get('obj.nested.x')).to.eq(1);
      });
    }
  });

  it('Should merge from the __configuration__ DI seam', async () => {
    DI.register(track(StaticConfigurationSource({ a: 1 }))).as(ConfigurationSource);
    DI.register(track({ seam: { value: 99 } })).asValue('__configuration__');

    const config = await cfg();
    expect(config.get('a')).to.eq(1);
    expect(config.get('seam.value')).to.eq(99);
  });

  it('Should keep no branches, neither of a source nor of a merged one', async () => {
    DI.register(track(StaticConfigurationSource({ a: 1, $branches: { 'region:eu': { a: 2 } } }))).as(ConfigurationSource);

    const config = (await cfg()) as BrowserFrameworkConfiguration;
    expect(config.get('$branches')).to.eq(undefined);

    await config.mergeSource(StaticConfigurationSource({ b: 1, $branches: { 'region:us': { b: 2 } } }));
    expect(config.get('b')).to.eq(1);
    expect(config.get('$branches')).to.eq(undefined);
    expect(Object.keys(config.RootConfig)).to.not.include('$branches');
  });

  it('Should respect source ordering ( higher Order overrides lower )', async () => {
    // lower Order loads first, higher Order merges after and wins scalar keys
    DI.register(track(StaticConfigurationSource({ v: 'low', low: true }, 0))).as(ConfigurationSource);
    DI.register(track(StaticConfigurationSource({ v: 'high', high: true }, 10))).as(ConfigurationSource);

    const config = await cfg();
    expect(config.get('v')).to.eq('high');
    expect(config.get('low')).to.eq(true);
    expect(config.get('high')).to.eq(true);
  });

  it('Should answer the default for a lazy value that is not ready', async () => {
    let value: string | null = null;
    const lazy = () => new ConfigVar(() => value);
    DI.register(track(StaticConfigurationSource({ root: lazy(), nested: { lazy: lazy(), empty: null }, 'mail.from': null }))).as(ConfigurationSource);

    const config = await cfg();
    expect(config.get('root', 'fallback')).to.eq('fallback');
    expect(config.get('nested.lazy', 'fallback')).to.eq('fallback');
    expect(config.get(['nested', 'lazy'], 'fallback')).to.eq('fallback');
    expect(config.get('nested.lazy')).to.eq(null);
    expect(config.get('nested.empty', 'fallback')).to.eq(null);
    expect(config.get('missing.path', null)).to.eq(null);
    expect(config.get('mail.from', 'fallback')).to.eq(null);

    value = 'ready';
    expect(config.get('root', 'fallback')).to.eq('ready');
    expect(config.get('nested.lazy', 'fallback')).to.eq('ready');
  });

  it('Should support a lazy factory static source', async () => {
    let called = 0;
    DI.register(
      track(
        StaticConfigurationSource(() => {
          called++;
          return { lazy: 'yes' };
        }),
      ),
    ).as(ConfigurationSource);

    const config = await cfg();
    expect(config.get('lazy')).to.eq('yes');
    expect(called).to.be.greaterThan(0);
  });
});

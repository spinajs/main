import { loadJsonModel, Templates, TemplateRenderer } from '../src/index.js';
import { RenderTemplateCommand } from '../src/cli/render.js';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { Perf, PerfSink, IPerfMetric } from '@spinajs/log';
import { FsBootstrapper, fs, fsService } from '@spinajs/fs';
import { join, normalize, resolve } from 'path';
import { writeFile, mkdir } from 'fs/promises';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';

const expect = chai.expect;
chai.use(chaiAsPromised);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

/**
 * The templates package ships no renderer of its own (renderers depend on it,
 * not the reverse), so tests exercise the base class through a stub that
 * records how many times it actually compiled.
 */
@Injectable(TemplateRenderer)
export class StubRenderer extends TemplateRenderer {
  public static CompileCount = 0;

  public get Type() {
    return 'stub';
  }

  public get Extension() {
    return '.test-tpl';
  }

  public async render(template: string, _model: unknown, _language?: string): Promise<string> {
    const compiled = await this.withCache(template, async () => {
      StubRenderer.CompileCount++;
      return await this.resolveContent(template);
    });

    return compiled;
  }

  public async renderToFile(): Promise<void> {
    // not exercised by these tests
  }

  /**
   * Per-test reset. The DI container is bootstrapped once for the whole suite
   * (see below), so state that would otherwise die with the container has to be
   * cleared by hand between tests.
   */
  public reset() {
    this.Cache.clear();
    StubRenderer.CompileCount = 0;
  }
}

const TOKEN = 'tok-3f9a/+=secret';
const LINK = `https://app.example.com/password-reset?token=${encodeURIComponent(TOKEN)}&email=alice%40example.com`;

interface SecretModel {
  Token: string;
  ResetUrl: string;
}

/** Fails the way a template helper that quotes its argument would. */
@Injectable(TemplateRenderer)
export class ThrowingRenderer extends TemplateRenderer {
  public static Thrown: Error | null = null;

  public get Type() {
    return 'throwing';
  }

  public get Extension() {
    return '.throw-tpl';
  }

  public async render(_template: string, model: SecretModel): Promise<string> {
    throw (ThrowingRenderer.Thrown = new Error(`helper failed on ${model.ResetUrl} (${model.Token})`, { cause: new Error(model.Token) }));
  }

  public async renderToFile(template: string, model: SecretModel): Promise<void> {
    await this.render(template, model);
  }
}

class ConfigurationForTests extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      logger: {
        targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
      templates: {},
      fs: {
        // The default provider is deliberately rooted somewhere that does NOT
        // hold the template. The bare-path regression test asserts that a plain
        // path is read straight from disk and never routed through a provider -
        // if the default provider were rooted at ./files, a misrouted absolute
        // path would still resolve (fsNative.resolvePath returns paths that
        // already start with its basePath untouched) and the test could not
        // fail. Rooted elsewhere, a misroute join()s under the wrong base and
        // ENOENTs, which is exactly the regression we want to catch.
        // The fs:// tests address the 'test' provider by name, so they are
        // unaffected by which provider is the default.
        defaultProvider: 'default-elsewhere',
        providers: [
          { service: 'fsNative', name: 'test', basePath: dir('./files') },
          { service: 'fsNative', name: 'default-elsewhere', basePath: dir('./files-2') },
        ],
      },
    };
  }
}

let Cfg: Configuration;
let TemplatesInstance: Templates;
let Renderer: StubRenderer;

/**
 * Bootstrapped exactly once, and the tests drive config through `Configuration.set(...)`
 * on the instance below rather than re-registering a fresh Configuration per test.
 *
 * This used to be mandatory: `@Config` memoized the resolved Configuration *instance*
 * in a decorator closure that outlived DI.clearCache(). That memoization has since been
 * removed — `@Config` now resolves Configuration from the container on every access, so
 * re-registering would in fact be picked up. The single-bootstrap shape is kept because
 * it is still the convention here: it is cheaper than rebuilding the container per test
 * and keeps the decorators and the config we mutate trivially in agreement.
 */
before(async () => {
  DI.resolve(FsBootstrapper).bootstrap();
  DI.register(ConfigurationForTests).as(Configuration);
  Cfg = await DI.resolve(Configuration);
  await DI.resolve(fsService);

  TemplatesInstance = await DI.resolve(Templates);
  Renderer = TemplatesInstance.getRendererFor('.test-tpl') as StubRenderer;
});

async function setup(cacheMode?: string) {
  Cfg.set('templates.cache.mode', cacheMode);
  // No NODE_ENV under mocha means development, where an unset mode is 'always'; the dev mode tests set it themselves.
  Cfg.set('configuration.isDevelopment', false);
  Renderer.reset();

  return TemplatesInstance;
}

async function writeTemplate(content: string) {
  await mkdir(dir('./files'), { recursive: true });
  await writeFile(dir('./files/stub.test-tpl'), content, 'utf-8');
}

describe('templates fs resolution', () => {
  beforeEach(async () => {
    await writeTemplate('hello');
  });

  it('should render from a bare local path (regression)', async () => {
    const t = await setup();
    const result = await t.render(dir('./files/stub.test-tpl'), {});

    expect(result).to.eq('hello');
  });

  it('should render from an fs:// uri', async () => {
    const t = await setup();
    const result = await t.render('fs://test/stub.test-tpl', {});

    expect(result).to.eq('hello');
  });

  it('should fail with InvalidArgument for an unregistered filesystem', async () => {
    const t = await setup();

    await expect(t.render('fs://not-registered/stub.test-tpl', {})).to.be.rejected;
  });
});

describe('templates cache modes', () => {
  beforeEach(async () => {
    await writeTemplate('hello');
  });

  it('cache mode should compile once and ignore source changes', async () => {
    const t = await setup('cache');

    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
    await writeTemplate('changed');
    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
    expect(StubRenderer.CompileCount).to.eq(1);
  });

  it('cache should be the default mode', async () => {
    const t = await setup();

    await t.render('fs://test/stub.test-tpl', {});
    await writeTemplate('changed');
    await t.render('fs://test/stub.test-tpl', {});

    expect(StubRenderer.CompileCount).to.eq(1);
  });

  it('concurrent first renders should compile once', async () => {
    const t = await setup('cache');

    await Promise.all([t.render('fs://test/stub.test-tpl', {}), t.render('fs://test/stub.test-tpl', {})]);

    expect(StubRenderer.CompileCount).to.eq(1);
  });

  it('revalidate mode should recompile only after the source changes', async () => {
    const t = await setup('revalidate');

    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
    expect(StubRenderer.CompileCount).to.eq(1);

    // mtime has 1s granularity on some filesystems; size differs here so the
    // token changes regardless
    await writeTemplate('changed content');

    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('changed content');
    expect(StubRenderer.CompileCount).to.eq(2);
  });

  it('always mode should recompile on every render', async () => {
    const t = await setup('always');

    await t.render('fs://test/stub.test-tpl', {});
    await t.render('fs://test/stub.test-tpl', {});

    expect(StubRenderer.CompileCount).to.eq(2);
  });

  it('dev mode should imply always when no mode is configured', async () => {
    const t = await setup();
    Cfg.set('configuration.isDevelopment', true);

    try {
      await t.render('fs://test/stub.test-tpl', {});
      await t.render('fs://test/stub.test-tpl', {});

      expect(StubRenderer.CompileCount).to.eq(2);
    } finally {
      // must run even if an assertion throws, otherwise dev mode leaks into
      // every test that runs after this one
      Cfg.set('configuration.isDevelopment', false);
    }
  });

  it('explicit mode should win over dev mode', async () => {
    const t = await setup('cache');
    Cfg.set('configuration.isDevelopment', true);

    try {
      expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
      await writeTemplate('changed');
      expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
      expect(StubRenderer.CompileCount).to.eq(1);
    } finally {
      Cfg.set('configuration.isDevelopment', false);
    }
  });

  it('revalidate should serve the cached entry when stat fails', async () => {
    const t = await setup('revalidate');

    expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');

    // provider stat now throws; the cached entry must still be served
    const provider = await DI.resolve<fs>('__file_provider__', ['test']);
    const original = provider.stat.bind(provider);
    provider.stat = () => Promise.reject(new Error('transient failure'));

    try {
      expect(await t.render('fs://test/stub.test-tpl', {})).to.eq('hello');
      expect(StubRenderer.CompileCount).to.eq(1);
    } finally {
      // must run even if an assertion throws, otherwise the patched stat leaks
      // into every test that runs after this one
      provider.stat = original;
    }
  });
});

/**
 * Collects every perf metric the facade emits so the test can assert on the
 * spans without touching any real sink.
 */
class RecordingSink extends PerfSink {
  public metrics: IPerfMetric[] = [];
  public collect(m: IPerfMetric): void {
    this.metrics.push(m);
  }
}

describe('templates perf instrumentation', () => {
  let sink: RecordingSink;

  beforeEach(async () => {
    await writeTemplate('hello');

    DI.register(RecordingSink).as(PerfSink);

    // the container caches the resolved PerfSink[] by type and does not re-check
    // for late registrations, so drop that cache to pick our sink up alongside
    // the real one registered during log bootstrap
    DI.uncache(Array.ofType(PerfSink));
    sink = (DI.resolve(Array.ofType(PerfSink)) as PerfSink[]).find((s) => s instanceof RecordingSink) as RecordingSink;
    sink.metrics = [];

    // the facade memoizes its resolved sinks too; force a re-resolve so our sink is seen
    Perf.refreshSinks();
  });

  it('emits one template.render span with the engine label and template field', async () => {
    const t = await setup();

    await t.render('fs://test/stub.test-tpl', {});

    const spans = sink.metrics.filter((m) => m.name === 'template.render');
    expect(spans).to.have.length(1);
    expect(spans[0].kind).to.eq('span');
    expect(spans[0].labels?.engine).to.eq('stub');
    expect(spans[0].fields?.template).to.eq('fs://test/stub.test-tpl');
  });

  const failure = (p: Promise<unknown>) =>
    p.then(
      () => {
        throw new Error('expected a rejection');
      },
      (e: Error) => e,
    );
  const holds = (text: string) => text.includes(TOKEN) || text.includes(encodeURIComponent(TOKEN));
  const dump = (e: unknown) => JSON.stringify(e instanceof Error ? { ...e, name: e.name, message: e.message, stack: e.stack, cause: e.cause } : e);

  it('with redact, a failed render reaches no sink and no caller with a secret value', async () => {
    const t = await setup();
    const model = { Token: TOKEN, ResetUrl: LINK };
    const options = { redact: [TOKEN, LINK] };

    const errors = [
      await failure(t.render('mail.throw-tpl', model, undefined, options)),
      await failure(t.renderToFile('mail.throw-tpl', model, 'out.html', undefined, options)),
      await failure(t.compile('mail.throw-tpl', 'throwing', model, undefined, options)),
      await failure(t.compileToFile('mail.throw-tpl', 'throwing', model, 'out.html', undefined, options)),
    ];

    for (const e of errors) {
      expect(e).to.not.equal(ThrowingRenderer.Thrown);
      expect(e.message).to.contain('helper failed on [redacted]');
      expect(e.cause).to.eq(undefined);
      expect(holds(dump(e))).to.eq(false);
    }
    const failed = sink.metrics.filter((m) => m.error !== undefined);
    expect(failed).to.have.length(4);
    for (const m of failed) {
      expect(holds(dump(m.error)), m.name).to.eq(false);
      expect(holds(JSON.stringify(m.fields, (_k, v) => (v instanceof Error ? dump(v) : v)))).to.eq(false);
    }
  });

  it('redacts secrets of one, two and three characters, raw and URI-encoded, in message and name', async () => {
    const t = await setup();
    const err = await failure(t.render('mail.throw-tpl', { Token: 'q', ResetUrl: 'x/y' }, undefined, { redact: ['q', 'x/y', 'ab'] }));

    expect(err).to.not.equal(ThrowingRenderer.Thrown);
    expect(err.name).to.eq('Error');
    expect(err.message).to.eq('helper failed on [redacted] ([redacted])');
    expect(err.cause).to.eq(undefined);

    const encoded = await failure(t.render('mail.throw-tpl', { Token: 'x%2Fy', ResetUrl: 'abab' }, undefined, { redact: ['x/y', 'ab'] }));
    expect(encoded.message).to.eq('helper failed on [redacted][redacted] ([redacted])');
  });

  it('without redact, a failed render keeps the original error', async () => {
    const t = await setup();
    const err = await failure(t.render('mail.throw-tpl', { Token: TOKEN, ResetUrl: LINK }));

    expect(err).to.equal(ThrowingRenderer.Thrown);
    const failed = sink.metrics.filter((m) => m.error !== undefined);
    expect(failed).to.have.length(1);
    expect(failed[0].error).to.equal(ThrowingRenderer.Thrown);
  });
});

describe('JSON model file of the render commands', () => {
  beforeEach(async () => {
    await writeTemplate('hello');
    await setup();
  });

  it('is an empty model when no path is given', () => {
    expect(loadJsonModel()).to.deep.equal({});
  });

  it('is an error when the file does not exist', () => {
    expect(() => loadJsonModel(dir('./files/missing.json'))).to.throw('missing.json');
  });

  it('fails template-render when the file does not exist', async () => {
    const command = await DI.resolve(RenderTemplateCommand);
    const exitCode = process.exitCode;
    try {
      await command.execute(dir('./files/stub.test-tpl'), { model: dir('./files/missing.json') });

      expect(process.exitCode).to.equal(1);
      expect(StubRenderer.CompileCount).to.equal(0);
    } finally {
      process.exitCode = exitCode;
    }
  });
});

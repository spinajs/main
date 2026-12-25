import { IMappableService } from '@spinajs/di';
import { AsyncService } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { Logger, Log } from '@spinajs/log';
import { fs, IStat, URI } from '@spinajs/fs';
import { readFile, stat as localStat, writeFile } from 'fs/promises';
import { normalize } from 'path';
import { ensureParentDir } from './io.js';
import { IRenderOptions } from './progress.js';

/**
 * How aggressively compiled templates are reused.
 *
 * cache      - compile once, reuse forever. Default.
 * revalidate - stat() the source and recompile only when its change token differs.
 * always     - recompile on every render.
 */
export type TemplateCacheMode = 'cache' | 'revalidate' | 'always';

export interface ITemplateCacheEntry {
  compiled: unknown;

  /**
   * Change token captured when this entry was compiled. Null when the mode does
   * not track one, or when the source could not be stat-ed.
   */
  token: string | null;
}

export abstract class TemplateRenderer extends AsyncService implements IMappableService {
  @Logger('renderer')
  protected Log: Log;

  @Config('templates.cache.mode')
  protected ConfiguredCacheMode: TemplateCacheMode;

  @Config('configuration.isDevelopment')
  protected DevMode: boolean;

  protected Cache: Map<string, ITemplateCacheEntry> = new Map<string, ITemplateCacheEntry>();

  protected Pending: Map<string, Promise<unknown>> = new Map<string, Promise<unknown>>();

  public abstract get Type(): string;

  public abstract get Extension(): string;

  public get ServiceName() {
    // we map this service by extension
    return this.Extension;
  }

  public abstract render(templatePath: string, model: unknown, language?: string, options?: IRenderOptions): Promise<string>;

  /** Writes the text `render()` returns. An engine with binary output overrides it. */
  public async renderToFile(templatePath: string, model: unknown, filePath: string, language?: string, options?: IRenderOptions): Promise<void> {
    const content = await this.render(templatePath, model, language, options);
    ensureParentDir(filePath);
    await writeFile(filePath, content);
  }

  /**
   * Explicit config wins; otherwise dev mode implies always-recompile.
   */
  protected get CacheMode(): TemplateCacheMode {
    if (this.ConfiguredCacheMode) {
      return this.ConfiguredCacheMode;
    }

    return this.DevMode ? 'always' : 'cache';
  }

  protected isUri(template: string): boolean {
    return /^fs:\/\//.test(template);
  }

  /**
   * Bare paths are normalized as before. URIs must be left alone - path.normalize
   * would turn fs://name/x into fs:\name\x on windows and break URI parsing.
   */
  protected normalizeTemplate(template: string): string {
    return this.isUri(template) ? template : normalize(template);
  }

  /**
   * Template source as text. Bare paths read from local disk exactly as before -
   * routing them through the default provider would re-resolve relative paths
   * against its basePath and break existing callers.
   */
  protected async resolveContent(template: string): Promise<string> {
    if (!this.isUri(template)) {
      return await readFile(template, 'utf-8');
    }

    const content = await fs.read(new URI(template), 'utf-8');
    return Buffer.isBuffer(content) ? content.toString('utf-8') : content;
  }

  /**
   * A real local path. For renderers that cannot compile from a string (pug),
   * remote sources are materialised to temp storage.
   */
  protected async resolveLocalPath(template: string): Promise<string> {
    if (!this.isUri(template)) {
      return template;
    }

    return await fs.download(new URI(template));
  }

  /**
   * Opaque token that changes when the source changes. Null means "cannot tell" -
   * callers must then trust whatever they already have cached.
   */
  protected async changeToken(template: string): Promise<string | null> {
    try {
      if (this.isUri(template)) {
        return this.tokenFromStat(await fs.stat(new URI(template)));
      }

      const s = await localStat(template);
      return `${s.mtimeMs}|${s.size}`;
    } catch (err) {
      this.Log.warn({ error: err, template }, 'Cannot stat template ${template}, any cached version will be reused');
      return null;
    }
  }

  protected tokenFromStat(s: IStat): string {
    if (s.Version) {
      return s.Version;
    }

    return `${s.ModifiedTime?.toMillis() ?? 0}|${s.Size ?? 0}`;
  }

  /**
   * Compiled-template cache honouring CacheMode. `compile` runs only on a miss.
   */
  protected async withCache<T>(template: string, compile: () => Promise<T>): Promise<T> {
    const mode = this.CacheMode;

    if (mode === 'always') {
      return await compile();
    }

    const key = this.normalizeTemplate(template);
    const entry = this.Cache.get(key);
    let token: string | null = null;

    if (mode === 'revalidate') {
      token = await this.changeToken(template);

      // null token => stat failed; prefer a stale entry over failing the render
      if (entry && (token === null || token === entry.token)) {
        return entry.compiled as T;
      }
    } else if (entry) {
      return entry.compiled as T;
    }

    // concurrent misses for one key share a single compilation
    const pending = this.Pending.get(key);
    if (pending) {
      return (await pending) as T;
    }

    const compiling = (async () => {
      const compiled = await compile();
      this.Cache.set(key, { compiled, token });
      return compiled;
    })();

    this.Pending.set(key, compiling);
    try {
      return await compiling;
    } finally {
      this.Pending.delete(key);
    }
  }
}

import * as fs from 'node:fs';
import * as path from 'node:path';
import { Autoinject, Container, DI, IContainer, Injectable } from '@spinajs/di';
import { Configuration, ConfigurationSource, IConfigLike, normalizeEnvironment } from '@spinajs/configuration-common';
import { InternalLogger } from '@spinajs/internal-logger';
import { loadRuntimeManifest, type ManifestMode } from '@spinajs/manifest';
import { effectiveManifestOf, MANIFEST, MANIFEST_SETTINGS, projectConfigDirs, registerManifest, registerManifestSettings, type ManifestSettings } from './manifest-runtime.js';
import { findBasePath } from './util.js';
import { listConfigFiles } from './config-files.js';
import { BaseFileSource } from './sources.js';
import { SYSTEM_CONFIGURATION_SCHEMA } from './schemas/system.js';

// Settings this source decided itself, to tell them from ones a host or `withManifest` registered beforehand.
const decided = new WeakSet<object>();

const MANIFEST_KEYS: ReadonlySet<string> = new Set(['path', 'mode']);

type ManifestSection = Partial<Record<string, unknown>>;
type WithManifest = { system?: { manifest?: ManifestSection } };

/**
 * Decides the effective `system.manifest` once, before any package config file loads ( Order 0 ):
 * `SPINAJS_MANIFEST` / `SPINAJS_MANIFEST_MODE` win, then `system.manifest` from the app's own config dirs ( read here,
 * without the node_modules walk ), then the defaults merged so far. It registers that value under `MANIFEST_SETTINGS`,
 * and the loaded manifest under `MANIFEST`, for the file sources, reflection, http and orm to read; the final
 * configuration's `system.manifest` is set to it as well.
 *
 * A decision already registered in the container's own registry ( by a host, or `withManifest` in tests ) wins over all
 * of the above and is kept as it is, together with its manifest.
 */
@Injectable(ConfigurationSource)
export class ManifestConfigurationSource extends ConfigurationSource {
  @Autoinject(Container)
  protected Container!: IContainer;

  // ConfigurationSource implementations receive ( RunApp, CustomConfigPaths, appBaseDir, Env )
  constructor(
    protected RunApp?: string,
    protected CustomConfigPaths?: string[],
    protected appBaseDir?: string,
    protected Env?: string,
  ) {
    super();
  }

  public get Order(): number {
    return 0;
  }

  public async Load(config: Configuration): Promise<IConfigLike> {
    // The app config files read below, and package configs later, build paths from it when they are imported.
    BaseFileSource.ensureWorkspaceRoot();

    const preset = this.presetSettings();
    if (preset) {
      this.warnOnBuildEnvMismatch(config);
      return { system: { manifest: { ...preset } } };
    }

    const settings = await this.effectiveSettings(config);

    // loadRuntimeManifest rejects an unknown mode, so a typo cannot silently turn the manifest off.
    const manifest = loadRuntimeManifest(settings, process.cwd());
    registerManifestSettings(this.Container, settings);
    decided.add(settings);

    if (manifest) {
      registerManifest(this.Container, manifest);
      InternalLogger.info({ ...settings, hash: manifest.hash.slice(0, 12) }, 'Manifest ${path} loaded ( ${mode}, ${hash} )', 'Configuration');
    } else {
      this.Container.uncache(MANIFEST.key);
    }

    this.warnOnBuildEnvMismatch(config);
    return { system: { manifest: { ...settings } } };
  }

  // A warning in both modes: the dirs may not differ between environments, and an image promoted from staging is legitimate.
  private warnOnBuildEnvMismatch(config: Configuration): void {
    const built = effectiveManifestOf(this.Container)?.manifest?.buildEnv;
    const running = config.get<string | undefined>('process.env.APP_ENV', undefined) ?? this.Env;
    if (built === undefined || normalizeEnvironment(built) === normalizeEnvironment(running)) return;
    InternalLogger.warn(
      { built, running },
      "Manifest was built under APP_ENV '${built}', running under '${running}': its system.dirs were read for the build environment. Rebuild with 'spinajs build' under the APP_ENV the app runs with",
      'Configuration',
    );
  }

  // The container's own registry only: the lineage and root also hold values copied there by other apps.
  private presetSettings(): ManifestSettings | undefined {
    const [registered] = this.Container.Registry.getValues(MANIFEST_SETTINGS.key) ?? [];
    return registered && !decided.has(registered) ? (registered as ManifestSettings) : undefined;
  }

  protected async effectiveSettings(config: Configuration): Promise<ManifestSettings> {
    const project = await this.projectSection(normalizeEnvironment(config.get<string | undefined>('process.env.APP_ENV', undefined) ?? this.Env));
    this.warnUnknownKeys(project);
    const defaults = config.get<ManifestSection | undefined>('system.manifest', undefined) ?? {};

    // Read before the schema check fills system.manifest, so its defaults are taken from the schema here.
    const schema = SYSTEM_CONFIGURATION_SCHEMA.properties.manifest.properties;
    const pick = (envKey: string, key: 'mode' | 'path'): string =>
      config.get<string | undefined>(`process.env.${envKey}`, undefined) ?? (project[key] as string | undefined) ?? (defaults[key] as string | undefined) ?? schema[key].default;

    return { mode: pick('SPINAJS_MANIFEST_MODE', 'mode') as ManifestMode, path: pick('SPINAJS_MANIFEST', 'path') };
  }

  /**
   * `system.manifest` merged from the app's own config files, in the order the file sources merge them. A JS file is
   * imported without its `onConfigLoad` hook; the file sources import the same module again from the ESM cache.
   */
  protected async projectSection(appEnv: string): Promise<ManifestSection> {
    const basePath = findBasePath(process.cwd()) ?? process.cwd();
    const absolute = projectConfigDirs(process.cwd(), this.RunApp, this.appBaseDir, this.CustomConfigPaths).map((d) => (path.isAbsolute(d) ? d : path.join(basePath, d)));
    const merged: ManifestSection = {};

    for (const pattern of ['!(*.*).{cjs,js}', `*.${appEnv}.{cjs,js}`, '!(*.*).json', `*.${appEnv}.json`]) {
      for (const file of absolute.flatMap((d) => listConfigFiles(path.join(d, `/**/${pattern}`).replace(/\\/g, '/')))) {
        Object.assign(merged, await manifestSectionOf(file));
      }
    }

    return merged;
  }

  private warnUnknownKeys(section: ManifestSection): void {
    const unknown = Object.keys(section).filter((k) => !MANIFEST_KEYS.has(k));
    if (unknown.length > 0) {
      InternalLogger.warn({ keys: unknown.join(', ') }, 'Unknown system.manifest keys ${keys} are ignored; allowed: path, mode', 'Configuration');
    }
  }
}

async function manifestSectionOf(file: string): Promise<ManifestSection | undefined> {
  try {
    const loaded = (file.endsWith('.json') ? JSON.parse(fs.readFileSync(file, 'utf-8')) : await DI.__spinajs_require__(file)) as (WithManifest & { default?: WithManifest }) | undefined;
    return (loaded?.default ?? loaded)?.system?.manifest;
  } catch {
    // the file sources load it again and report the error
    return undefined;
  }
}

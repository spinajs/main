import { AsyncService, Class, token } from '@spinajs/di';
import type { ConfigPath, ConfigPaths } from './typed.js';

export interface IConfigLike {
  [val: string]: unknown;

  onConfigLoad?(config: any): Promise<IConfigLike> | undefined;
}

export interface IConfigurationSchema {
  $configurationModule: string;
}

export interface IConfigurable {
  configure(this: Configuration): void;
}

export interface ConfigurationOptions {
  /**
   * application name, pass it when you run in application mode
   */
  app?: string;

  /**
   * configuration base dir, where to look for application configs
   */
  appBaseDir?: string;

  /**
   * custom cfg paths eg. to load config from non standard folders ( usefull in tests )
   */
  cfgCustomPaths?: string[];
}

export abstract class Configuration extends AsyncService {
  /**
   * Root config object, contains whole app configuration
   */
  public abstract get RootConfig(): IConfigLike;

  /**
   * Current running app name
   */
  public RunApp: string;

  /**
   * Apps configuration base dir, where to look for app config
   */
  public AppBaseDir: string;

  /**
   * The app env a source named when the configuration loaded (`--env`, APP_ENV of the `process.env` DI value,
   * NODE_ENV); undefined when none did and `process.env.APP_ENV` fell back to `development`. Read it through
   * `explicitAppEnv()`.
   */
  public NamedEnv?: string;

  /**
   * Returns the value at `path`, or `defaultValue` ( `undefined` when not given ) when the path has none.
   *
   * @param path - path to property eg. ["system","dirs"] or "system" or "system.dirs"
   */
  public abstract get<P extends ConfigPath>(path: P): ConfigPaths[P];
  public abstract get<P extends ConfigPath>(path: P, defaultValue: ConfigPaths[P]): ConfigPaths[P];
  public abstract get<T>(path: string[] | string, defaultValue?: T): T;

  /**
   * Sets at given path configuration value. Use when you want to override config
   * loaded from files programatically
   *
   * @param path - config path
   * @param value - value to set
   */
  public abstract set(path: string[] | string, value: unknown): void;

  /**
   * Merge existing config value with new options instead overriding
   *
   * @param path - cfg path
   * @param value - value to merge
   */
  public abstract merge(path: string[] | string, value: unknown): void;

  /** Whether a config file of the application sets `path`, also when a later source, `set()` or `merge()` replaced the value. */
  public isSetByFile(_path: string[] | string): boolean {
    return false;
  }

  /** Whether a read of `path` can answer differently in a configuration branch. */
  public isBranched(_path: string[] | string): boolean {
    return false;
  }

  /** The configuration branches the current unit of work reads, the weakest first. */
  public activeBranches(): readonly string[] {
    return [];
  }

  /**
   * Runs `fn` as if no branch were active: every configuration read inside it, also after an `await`, answers the shared
   * value. For a value that serves every unit of work, such as one a service keeps.
   */
  public withoutBranches<T>(fn: () => T): T {
    return fn();
  }

  /** Sets one value of a branch without a reload; false when this configuration keeps no branches. */
  public setBranch(_branch: string, _path: string, _value: unknown): boolean {
    return false;
  }

  /**
   *
   * Loads & merge configuration loaded from specific source.
   * Use it when you want load configuration not at startup
   * eg. becouse it depends on other module, or some runtime action
   *
   * When there is need for load configuration from source at startup,
   * simply decorate ConfigurationSource class with 'Autoinject' decorator.
   * it will be registered in container and configuration module will resolve and
   * load it automatically
   *
   * @param source - configuration source to load from
   */
  public abstract mergeSource(source: Class<ConfigurationSource>): Promise<void>;

  /**
   * loads configuration from all avaible sources
   */
  public abstract load(): Promise<void>;

  /**
   *
   * Called after configuration reload.
   * Use it to merge custom configuration in custom configuration module.
   * Usefull when writting tests
   *
   */
  protected abstract onLoad(): unknown;
}

export abstract class ConfigurationSource {
  /**
   * Order of cfg sources loading.
   * Some sources need to be loaded before others eg. load db configuration
   * from json, then load config from database using credentials
   * from loaded file
   */
  public abstract get Order(): number;

  public abstract Load(configuration: Configuration): Promise<IConfigLike>;
}

export interface IConfigEntryOptions {
  defaultValue?: unknown;
  required?: boolean;
  /** `false`: the property answers the shared value in every configuration branch, see {@link Configuration.withoutBranches}. */
  branches?: false;
}

/** Plain config objects that are package defaults: they lead the package layer, below the app's files and `onLoad()`; resolve as `Array.ofType(CONFIGURATION_SOURCES.key)`. */
export const CONFIGURATION_SOURCES = token<IConfigLike>('__configuration__');

/** JSON schemas of the configuration, one value per module. */
export const CONFIGURATION_SCHEMA = token<IConfigurationSchema>('__configurationSchema__');

/** One `@Config` property declaration, registered as a value when the decorator runs. */
export const CONFIGURATION_PROPERTY = token<{ path: string; options?: IConfigEntryOptions }>('__configuration_property__');

/** Optional `{ value }` override of the config watch interval in milliseconds. */
export const CONFIG_WATCH_INTERVAL = token<{ value: number }>('__config_watch_interval__');

/**
 * wrapper for lazy load config vars from protocols
 * it allow to calculate vars only when needed / all modules are resolved
 */
export class ConfigVar {
  protected cache: any;

  constructor(protected lazyVal: () => any) {}

  public get() {
    if (!this.cache) {
      this.cache = this.lazyVal();
    }

    return this.cache;
  }
}

export abstract class ConfigVarProtocol extends AsyncService {
  /**
   * Protocol to handle eg. aws:// or db://
   */
  public abstract get Protocol(): string;

  /**
   *
   *
   *
   * @param path var path to load eg. secretmanager:someval
   * @param configuration - acces to whole configuration object ( sometimes we need to use other config vars to access it)
   */
  public abstract getVar(path: string, configuration: any): Promise<string | number | boolean | ConfigVar | {} | undefined>;
}

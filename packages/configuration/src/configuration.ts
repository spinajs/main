/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
/* eslint-disable @typescript-eslint/ban-ts-comment */
/* eslint-disable prettier/prettier */
/* eslint-disable @typescript-eslint/no-var-requires */
/* eslint-disable @typescript-eslint/no-unsafe-call */
import { join, normalize, resolve } from 'path';
import Ajv, { ErrorObject } from 'ajv';
import _ from 'lodash';
import { InternalLogger } from '@spinajs/internal-logger';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import {
  ConfigurationSource,
  IConfigLike,
  ConfigPath,
  ConfigPaths,
  Configuration,
  ConfigurationOptions,
  IConfigurable,
  IConfigurationSchema,
  ConfigVarProtocol,
  ConfigVar,
  CONFIGURATION_SOURCES,
  CONFIGURATION_SCHEMA,
  BRANCHES_KEY,
  BRANCH_NAME_PATTERN,
  ConfigurationBranchProvider,
  ConfigurationBranchResolver,
  isBranchName,
  normalizeEnvironment,
} from '@spinajs/configuration-common';
import { Autoinject, Class, Container, IContainer, Injectable } from '@spinajs/di';
import { isPathPrefix, isUnsafeKey, unsafeKeyIn } from '@spinajs/util';
import { reportUsage, type UsageOptions } from '@spinajs/usage';

import { ConfigurationViolation, InvalidConfiguration } from './exception.js';
import { findNonFinite } from './non-finite.js';
import { parseArgv, sameSchema, schemaNameOf } from './util.js';
import { mapObject, mergeConfig, mergeInto, pickObjects, pickString } from './util-common.js';
import config, { buildEnvironmentFlags } from './config/configuration.js';
import { isLayeredSource, type ConfigLayers } from './sources.js';
import { checkPendingProperties, MANIFEST_SETTINGS, preloadPropertyTypes } from './manifest-runtime.js';
import { countPackageConfigDirs, registeredPackageConfigDirs, type PackageConfigDir } from './package-config-dirs.js';
import { declaredKeysAt, droppedKeys, keysAt, nearestKey } from './dropped-keys.js';
import { branchedValue, flattenBranch, splitValues, stackValues, valuesUnder, type BranchedValue, type BranchValues, type ValueTree } from './branches.js';

import { default as ajvFormats } from 'ajv-formats';
import { addKeywordPluginsOnUse } from './ajv-plugins.js';

const PROTOCOL_REGEXP = /^([a-zA-Z0-9\-]+:\/\/)+(.+)$/gm;
const COMMON_WEB_PROTOCOLS = ['http://', 'https://', 'ws://', 'wss://', 'ftp://', 'ftps://', 'file://', 'data://', 'blob://', 'mailto:'];

// A Configuration whose check ran but which DI has not cached yet (the microtasks after resolve() returns), by container.
const CHECKED = new WeakMap<IContainer, FrameworkConfiguration>();

// The target of each lazy-var proxy load() builds, by proxy: copying a proxy property by property would load every var.
const LAZY_TARGETS = new WeakMap<object, object>();

// Set while Ajv validates the stored value in place: it writes coerced values back through the proxies.
let keepUnresolvedVars = false;

// _.set skips these keys, but _.get resolves them, so merge() into `__proto__` would write to Object.prototype.
function assertSafePath(path: string[] | string) {
  const unsafe = _.toPath(path).find(isUnsafeKey);
  if (unsafe !== undefined) throw new InvalidArgument(`Configuration path '${_.toPath(path).join('.')}' contains the reserved segment '${unsafe}'`);
}

const isUnresolved = (v: unknown) => v instanceof ConfigVar && (v.get() ?? null) === null;

// True when one path is a prefix of the other: a module at, under or above a path.
function overlaps(a: string[], b: string[]) {
  return isPathPrefix(a, b) || isPathPrefix(b, a);
}

const violationKey = (v: ConfigurationViolation) => `${v.schema}\u0000${v.path}\u0000${v.message}`;

function withLazyVars<T extends object>(obj: T): T {
  const proxy = new Proxy(obj, {
    get: (o: any, prop) => (o[prop] instanceof ConfigVar ? o[prop].get() : o[prop]),
    set: (o: any, prop, value) => {
      // A var that is not ready yet reads as null; its coercion ('' for a string) must not replace it for good.
      if (!(keepUnresolvedVars && isUnresolved(o[prop]))) o[prop] = value;
      return true;
    },
  });
  LAZY_TARGETS.set(proxy, obj);
  return proxy;
}

const ownerOf = (source: object, member: string): object | undefined => {
  for (let proto: object | null = source; proto; proto = Object.getPrototypeOf(proto) as object | null) {
    if (Object.hasOwn(proto, member)) return proto;
  }
  return undefined;
};

// A 3.x subclass of a file source that changes what it loads by overriding Load() alone, for example to decrypt values.
const overridesLoadOnly = (source: object): boolean => {
  const load = ownerOf(source, 'Load');
  const layers = ownerOf(source, 'LoadLayers');
  return load !== undefined && layers !== undefined && load !== layers && Object.prototype.isPrototypeOf.call(layers, load);
};

const isClassInstance = (v: unknown): boolean => Object.prototype.toString.call(v) === '[object Object]' && !_.isPlainObject(v);

// A copy that validates as the stored value does: behind a copied lazy-var proxy only the vars the schema reads load,
// and a class instance (a ConfigVar, one with #private fields a copy would lack) is kept by reference. With `unwrap`, a
// lazy-var proxy becomes a copy of its target instead, so a walk over the copy loads no var.
function copyForCheck(value: unknown, unwrap = false): unknown {
  return _.cloneDeepWith(value, function copy(v: unknown): unknown {
    const target = typeof v === 'object' && v !== null ? LAZY_TARGETS.get(v) : undefined;
    if (target) return unwrap ? _.cloneDeepWith(target, copy) : withLazyVars(_.cloneDeepWith(target, copy));
    if (isClassInstance(v)) return v;
    return undefined;
  });
}

const unwrapLazy = (value: object): object => LAZY_TARGETS.get(value) ?? value;

// One object on the way to a branch value: a lazy-var proxy stays lazy, a class instance keeps its prototype.
function copyOnPath(node: unknown): object {
  if (typeof node !== 'object' || node === null) return {};
  const target = LAZY_TARGETS.get(node);
  return target === undefined ? _.clone(node) : withLazyVars(_.clone(target));
}

// Not _.set: copyForCheck keeps the class instances of the shared tree by reference, and _.set would write the value,
// and then the schemas' coercion, into them. `laid` is marked before the walk reads through a copied class instance.
function layIntoCopy(root: object, paths: readonly string[], valueOf: (path: string) => unknown, laid: { copiedInstance: boolean }): void {
  const fresh = new Set<object>();
  for (const path of paths) {
    const at = path.split('.');
    let node = root;
    for (const key of at.slice(0, -1)) {
      const existing: unknown = Reflect.get(node, key);
      const reuse = typeof existing === 'object' && existing !== null && fresh.has(existing);
      if (!reuse && isClassInstance(existing)) laid.copiedInstance = true;
      const child = reuse ? existing : copyOnPath(existing);
      fresh.add(child);
      Reflect.set(node, key, child);
      node = child;
    }
    Reflect.set(node, at[at.length - 1], valueOf(path));
  }
}

const NO_PACKAGES: readonly string[] = [];

const MAX_PARSED_PATHS = 10_000;

const MAX_STACKED = 10_000;

// The file sources no longer tag root sections with their files, but a tree built by hand may still carry the tag; it is never a section.
const FILE_TAG = '__file__';

// A branch is never part of the shared tree: it is taken out before the tree is checked or wrapped.
function takeBranchesOf(tree: Record<string, unknown>): Map<string, unknown> {
  const raw: unknown = tree[BRANCHES_KEY];
  Reflect.deleteProperty(tree, BRANCHES_KEY);
  const branches = new Map<string, unknown>();
  if (raw === undefined || raw === null) return branches;
  if (!_.isPlainObject(raw)) {
    throw new InvalidConfiguration(`${BRANCHES_KEY} holds configuration branches by name (<kind>:<id>), and a source gave a value that is no object`);
  }
  for (const [name, values] of Object.entries(raw as Record<string, unknown>)) {
    if (name === FILE_TAG) continue;
    if (!isBranchName(name)) {
      throw new InvalidConfiguration(`Configuration branch ${JSON.stringify(name)} is not named <kind>:<id> in lower case (${BRANCH_NAME_PATTERN})`);
    }
    branches.set(name, values);
  }
  return branches;
}

const rootOf = (path: string): string => path.split('.')[0];

/** `path` is at, under or above `module`. The root goes first: most modules share none with a branch value. */
function touches(path: string, module: readonly string[]): boolean {
  if (module.length !== 0 && rootOf(path) !== module[0]) return false;
  const segments = path.split('.');
  return isPathPrefix(segments, module) || isPathPrefix(module, segments);
}

// The roots a branch tree sets, also when it cannot be flattened (a dotted root key names its first segment).
const rootsOfTree = (tree: unknown): Set<string> =>
  new Set(_.isPlainObject(tree) ? Object.keys(tree as Record<string, unknown>).filter((key) => key !== FILE_TAG).map(rootOf) : []);

/** A configuration branch that was refused when it was checked. Exported: it types a protected member. */
export interface RefusedBranch {
  roots: ReadonlySet<string>;
  error: InvalidConfiguration;
}

const DROPPED_KEY_MESSAGE = 'Configuration key ${path} is not declared by schema ${schema} and was removed${?suggestion}; did you mean ${suggestion}?${/suggestion}';
const nonFiniteError = (instancePath: string): ErrorObject => ({ keyword: 'type', instancePath, schemaPath: '#', params: { type: 'finite number' }, message: 'must be a finite number' });

const decodePointer = (segment: string) => segment.replace(/~1/g, '/').replace(/~0/g, '~');

// Ajv tags the sub-errors of a propertyNames check with `propertyName`; the check itself reports the key in `params`.
const isNameError = (e: ErrorObject) => e.propertyName !== undefined;

const keyOf = (e: ErrorObject) => {
  const p = e.params as Record<string, unknown>;
  return p.missingProperty ?? p.additionalProperty ?? p.propertyName;
};

function toViolations(module: string, schema: string, errors: ErrorObject[]): ConfigurationViolation[] {
  const violations: ConfigurationViolation[] = [];

  for (const e of errors) {
    if (isNameError(e)) continue;

    const segments = e.instancePath.split('/').filter((p) => p !== '').map(decodePointer);
    const key = keyOf(e);
    if (key !== undefined) segments.push(String(key));

    let message = e.message ?? e.keyword;
    if (e.keyword === 'propertyNames') {
      const detail = errors.filter((n) => isNameError(n) && n.instancePath === e.instancePath && n.propertyName === key).map((n) => n.message ?? n.keyword);
      message = `property name is invalid${detail.length ? `: ${detail.join(', ')}` : ''}`;
    }

    violations.push({ path: [module, ...segments].join('.'), schema, message });
  }

  return violations;
}

/**
 * HACK:
 * Becouse of ajv not supporting esm default exports we need to
 * check for default export module property and if not provided use module itself
 */

@Injectable(Configuration)
export class FrameworkConfiguration extends Configuration {
  /**
   * Apps configuration base dir, where to look for app config
   */
  public AppBaseDir = './';

  /**
   * Env passed via CLI args  ( in case if NODE_ENV var is not set )
   */
  public Env : string | undefined;

  /**
   * Current running app name
   */
  public RunApp = '';

  /**
   * Loaded & merged configuration
   */
  protected Config: Record<string, unknown> = {};

  protected CustomConfigPaths: string[];

  protected Sources: ConfigurationSource[];

  /**
   * We ignore this error because ajv have problems with
   * commonjs / esm default exports
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected Validator: any;

  protected ValidationSchemas: IConfigurationSchema[];

  /** Schemas applied after boot that refused the loaded value, by schema; a read of their module throws. */
  protected RefusedModules = new Map<string, { module: string[]; error: InvalidConfiguration }>();

  /** The checked values of each branch the sources gave, by dotted path. */
  protected Branches = new Map<string, BranchValues>();

  /** Branches that were refused, with the roots they set; a read inside one of those roots throws. */
  protected RefusedBranches = new Map<string, RefusedBranch>();

  protected BranchResolvers: ConfigurationBranchResolver[] = [];

  protected BranchProviders: ConfigurationBranchProvider[] = [];

  private ProviderRoots = new Map<ConfigurationBranchProvider, ReadonlySet<string>>();

  /** A provider's map as the schemas accepted it, by the map; a new one each attachBranches(), so a reload checks again. */
  private CheckedProvided = new WeakMap<BranchValues, BranchValues>();

  /** Branch trees the last load took out, checked by attachBranches() once the shared tree is checked. */
  private PendingBranches: Map<string, unknown> | undefined;

  /** Roots any branch sets; a read of another root never asks a resolver. */
  private BranchRoots = new Set<string>();

  /** Stacked values of one root by the active branch names, then by that root; kept while every layer is the same map. */
  private Stacked = new Map<string, Map<string, { from: readonly BranchValues[]; values: ValueTree | undefined }>>();

  private ParsedPaths = new Map<string, readonly string[]>();

  private Loading = false;

  /** Removed keys already reported, by schema and path: a reload or a polled set() removes the same key again. */
  private ReportedDrops = new Set<string>();

  /** What the last successful load read. */
  private ReadPackageDirs: { count: number; packages: ReadonlySet<string> } | undefined;

  /** Why the last load() failed, for the reads that wait for a load. */
  private LoadFailure: { error: unknown } | undefined;

  /** The config dirs that packages registered in this container or an ancestor. */
  public get PackageConfigDirs(): readonly PackageConfigDir[] {
    return registeredPackageConfigDirs(this.Container);
  }

  /** Packages that registered a config dir after the last load; reads throw while it is not empty. */
  public get PendingPackageConfigDirs(): readonly string[] {
    const read = this.ReadPackageDirs;
    if (read === undefined) return NO_PACKAGES;
    const count = countPackageConfigDirs(this.Container);
    if (count === read.count) return NO_PACKAGES;
    const pending = this.PackageConfigDirs.map((e) => e.package).filter((name) => !read.packages.has(name));
    // The registrations changed (a parent repeated one of its child, a container was cleared), but none is new.
    if (pending.length === 0) read.count = count;
    return pending;
  }

  public get RootConfig() {
    this.throwIfStale();
    return this.Config as IConfigLike;
  }

  @Autoinject()
  protected Container: Container;

  /**
   *
   * @param app - application name, pass it when you run in application mode
   * @param baseDir - configuration base dir, where to look for application configs
   * @param cfgCustomPaths - custom cfg paths eg. to load config from non standard folders ( usefull in tests )
   */
  constructor(options?: ConfigurationOptions) {
    super();
    const customPath = parseArgv('--config-path');
    this.CustomConfigPaths = options?.cfgCustomPaths ?? (customPath ? [resolve(customPath)] : []);
    this.RunApp = options?.app ?? parseArgv('--app') ?? '';
    this.AppBaseDir = options?.appBaseDir ?? parseArgv('--apppath') ?? join(process.cwd(), '../apps/');
    this.Env = parseArgv('--env') ?? process.env.APP_ENV;
  }

  /**
   * Get config value for given property. If value not exists it returns default value, if default value is not provided returns undefined
   *
   * @param path - path to property eg. ["system","dirs"]
   * @param defaultValue - optional, if value at specified path not exists returns default value
   */
  public get<P extends ConfigPath>(path: P): ConfigPaths[P];
  public get<P extends ConfigPath>(path: P, defaultValue: ConfigPaths[P]): ConfigPaths[P];
  public get<T>(path: string[] | string, defaultValue?: T): T;
  public get<T>(path: string[] | string, defaultValue?: T): T {
    this.throwIfStale();
    if (this.RefusedModules.size !== 0) this.throwIfRefused(path);
    if (this.BranchRoots.size !== 0) {
      const branched = this.branched(path);
      // As merged() does for the shared tree: the null of a lazy value that is not ready gives way to a default.
      if (branched !== undefined) return (branched.value === undefined || (branched.unready === true && defaultValue !== undefined) ? defaultValue : branched.value) as T;
    }
    return this.merged(path, defaultValue);
  }

  public override isBranched(path: string[] | string): boolean {
    const segments = this.segmentsOf(path);
    return segments.length !== 0 && this.BranchRoots.has(segments[0]);
  }

  public override activeBranches(): readonly string[] {
    const names: string[] = [];
    for (const resolver of this.BranchResolvers) {
      const name = resolver.current();
      if (isBranchName(name) && !names.includes(name)) names.push(name);
    }
    return names;
  }

  private merged<T>(path: string[] | string, defaultValue?: T): T {
    const value = _.get(this.Config, path, defaultValue) as T;
    if (value === null && defaultValue !== undefined && this.isUnresolvedVar(path)) return defaultValue;
    return value;
  }

  private branched(path: string[] | string): BranchedValue | undefined {
    const segments = this.segmentsOf(path);
    if (segments.length === 0 || !this.BranchRoots.has(segments[0])) return undefined;
    const names = this.activeBranches();
    if (names.length === 0) return undefined;
    const values = this.valuesOfBranches(names, segments[0]);
    return values === undefined ? undefined : branchedValue(this.Config, segments, values, copyOnPath);
  }

  private valuesOfBranches(names: readonly string[], root: string): ValueTree | undefined {
    const layers: BranchValues[] = [];
    for (const name of names) {
      const refused = this.RefusedBranches.get(name);
      if (refused?.roots.has(root) === true) throw new InvalidConfiguration(refused.error.message, refused.error.validationExceptions, refused.error.violations);
      const loaded = this.Branches.get(name);
      if (loaded !== undefined) layers.push(loaded);
      this.providedLayers(name, root, layers);
    }
    return this.stacked(names, root, layers);
  }

  private providedLayers(name: string, root: string, layers: BranchValues[]): void {
    for (const provider of this.BranchProviders) {
      if (!provider.provides(name) || this.ProviderRoots.get(provider)?.has(root) !== true) continue;
      const provided = provider.valuesOf(name);
      if (provided !== undefined && provided.size !== 0) layers.push(this.checkedProvided(name, provided));
    }
  }

  private checkedProvided(branch: string, values: BranchValues): BranchValues {
    const known = this.CheckedProvided.get(values);
    if (known !== undefined) return known;
    if (this.Loading) throw new InvalidOperation(`Configuration branch ${branch}: its values are checked once the configuration has loaded; read again then`);
    const accepted = this.acceptProvided(branch, values);
    this.CheckedProvided.set(values, accepted);
    return accepted;
  }

  // Root by root: values the schemas refuse under one root leave the branch its values under the others.
  private acceptProvided(branch: string, values: BranchValues): BranchValues {
    const byRoot = new Map<string, Map<string, unknown>>();
    for (const [path, value] of values) {
      const root = rootOf(path);
      const group = byRoot.get(root) ?? new Map<string, unknown>();
      group.set(path, value);
      byRoot.set(root, group);
    }
    const accepted = new Map<string, unknown>();
    for (const [root, group] of byRoot) for (const [path, value] of this.acceptRoot(branch, root, group)) accepted.set(path, value);
    return accepted;
  }

  // A value the schemas refuse alone is dropped for its path only. Values that pass alone but not together (a
  // cross-field rule) are all dropped: serving any subset could pass a combination the schemas refuse.
  private acceptRoot(branch: string, root: string, values: BranchValues): BranchValues {
    const together = this.checkedOrRefused(values);
    if (!(together instanceof InvalidConfiguration)) {
      this.reportDropped(branch, values, together);
      return together;
    }
    const alone = this.acceptedAlone(branch, values);
    const again = alone.size === values.size ? together : alone.size === 0 ? new Map<string, unknown>() : this.checkedOrRefused(alone);
    if (!(again instanceof InvalidConfiguration)) return again;
    InternalLogger.warn({ branch, root, error: again }, 'Configuration branch ${branch}: its values under ${root} are refused together; none of them is served', 'Configuration');
    return new Map();
  }

  /** The given values of the paths the schemas accept alone. */
  private acceptedAlone(branch: string, values: BranchValues): Map<string, unknown> {
    const passed = new Map<string, unknown>();
    for (const [path, value] of values) {
      const one = new Map([[path, value]]);
      const checked = this.checkedOrRefused(one);
      if (checked instanceof InvalidConfiguration) {
        InternalLogger.warn({ branch, path, error: checked }, 'Configuration branch ${branch}: its value of ${path} is refused; the weaker value applies', 'Configuration');
      } else {
        this.reportDropped(branch, one, checked);
        if (checked.has(path)) passed.set(path, value);
      }
    }
    return passed;
  }

  private checkedOrRefused(values: BranchValues): BranchValues | InvalidConfiguration {
    try {
      return this.checkBranchValues(values);
    } catch (e) {
      if (e instanceof InvalidConfiguration) return e;
      throw e;
    }
  }

  // By root: the layers of a read depend on its root (a provider answers its own roots only), and a read then walks
  // the values of that root alone.
  private stacked(names: readonly string[], root: string, layers: readonly BranchValues[]): ValueTree | undefined {
    // join builds and hashes a new string on every read, about 30 ns; one active branch is the common read.
    const key = names.length === 1 ? names[0] : names.join('|');
    let byRoot = this.Stacked.get(key);
    if (byRoot === undefined) {
      if (this.Stacked.size >= MAX_STACKED) this.Stacked.clear();
      byRoot = new Map();
      this.Stacked.set(key, byRoot);
    }
    const known = byRoot.get(root);
    if (known !== undefined && known.from.length === layers.length && known.from.every((layer, i) => layer === layers[i])) return known.values;
    const stackedValues = stackValues(layers.map((layer) => valuesUnder(layer, root)));
    const values = stackedValues === undefined ? undefined : splitValues(stackedValues);
    byRoot.set(root, { from: layers, values });
    return values;
  }

  private segmentsOf(path: string[] | string): readonly string[] {
    return typeof path === 'string' ? this.parsedPath(path) : _.toPath(path);
  }

  // _.toPath copies the path on every call; with branches present every read parses it.
  private parsedPath(path: string): readonly string[] {
    let segments = this.ParsedPaths.get(path);
    if (segments === undefined) {
      segments = Object.freeze(_.toPath(path));
      if (this.ParsedPaths.size < MAX_PARSED_PATHS) this.ParsedPaths.set(path, segments);
    }
    return segments;
  }

  private isUnresolvedVar(path: string[] | string) {
    const segments = _.toPath(path);
    if (segments.length === 0) return false;
    const parent: unknown = segments.length === 1 ? this.Config : _.get(this.Config, segments.slice(0, -1));
    const target = typeof parent === 'object' && parent !== null ? (LAZY_TARGETS.get(parent) as Record<string, unknown> | undefined) : undefined;
    return target !== undefined && isUnresolved(target[segments[segments.length - 1]]);
  }

  // Resolved here, not injected: a resolver may read the configuration, so it cannot be built before it. Everything
  // that can throw runs before the first assignment, so a reload that fails here keeps the branches it had (load()).
  private attachBranches(): void {
    const resolvers = this.Container.hasRegistered(ConfigurationBranchResolver)
      ? [...this.Container.resolve(Array.ofType(ConfigurationBranchResolver))].sort((a, b) => a.priority - b.priority)
      : [];
    const refused = new Map<string, RefusedBranch>();
    const branches = this.PendingBranches === undefined ? undefined : this.checkBranches(this.PendingBranches, refused);
    const providers = this.Container.hasRegistered(ConfigurationBranchProvider) ? [...this.Container.resolve(Array.ofType(ConfigurationBranchProvider))] : [];
    const providerRoots = new Map<ConfigurationBranchProvider, ReadonlySet<string>>();
    for (const provider of providers) {
      provider.attach(this);
      providerRoots.set(provider, new Set(provider.roots()));
    }

    if (branches !== undefined) {
      this.Branches = branches;
      this.RefusedBranches = refused;
      this.PendingBranches = undefined;
    }
    this.BranchResolvers = resolvers;
    this.BranchProviders = providers;
    this.ProviderRoots = providerRoots;
    this.CheckedProvided = new WeakMap();
    this.Stacked = new Map();
    this.BranchRoots = this.branchRoots();
  }

  private checkBranches(trees: ReadonlyMap<string, unknown>, refused: Map<string, RefusedBranch>): Map<string, BranchValues> {
    const checked = new Map<string, BranchValues>();
    for (const [name, tree] of trees) {
      try {
        // Inside the try: a tree that cannot be flattened (CB-D12, or no object) refuses its branch alone too.
        const values = flattenBranch(tree);
        const accepted = this.checkBranchValues(values);
        this.reportDropped(name, values, accepted);
        checked.set(name, accepted);
      } catch (e) {
        if (!(e instanceof InvalidConfiguration)) throw e;
        refused.set(name, this.refusal(name, e, rootsOfTree(tree)));
      }
    }
    return checked;
  }

  private refusal(name: string, e: InvalidConfiguration, roots: Set<string>): RefusedBranch {
    const error = new InvalidConfiguration(`Configuration branch ${name}: ${e.message}`, e.validationExceptions, e.violations);
    InternalLogger.error({ branch: name, error }, 'Configuration branch ${branch} is refused: a read inside it of a root it sets throws until a reload accepts it', 'Configuration');
    return { roots, error };
  }

  // The branch values of a module whose schema came after boot, or whose refusal a change lifted, were checked without
  // that schema. While a load runs, the load checks them itself once it attaches its branches.
  private checkBranchesAgain(module: readonly string[]): void {
    if (this.ValidationSchemas === undefined || this.Loading) return;
    for (const [name, values] of [...this.Branches]) {
      if (this.RefusedBranches.has(name) || ![...values.keys()].some((path) => touches(path, module))) continue;
      try {
        const accepted = this.checkBranchValues(values);
        this.reportDropped(name, values, accepted);
        this.Branches.set(name, accepted);
      } catch (e) {
        if (!(e instanceof InvalidConfiguration)) throw e;
        this.Branches.delete(name);
        this.RefusedBranches.set(name, this.refusal(name, e, new Set([...values.keys()].map(rootOf))));
      }
    }
    this.forgetChecked();
    this.BranchRoots = this.branchRoots();
  }

  // Provider maps were checked against the schemas and the tree as they were; the stacked values hold those checks.
  private forgetChecked(): void {
    this.CheckedProvided = new WeakMap();
    this.Stacked = new Map();
  }

  // The shared tree warns for a key its closed schema removed (a typo); a branch value must not vanish unseen either.
  private reportDropped(branch: string, given: BranchValues, accepted: BranchValues): void {
    for (const path of given.keys()) {
      if (!accepted.has(path)) {
        InternalLogger.warn({ branch, path }, 'Configuration key ${path} of branch ${branch} is not declared by its schema and was removed', 'Configuration');
      }
    }
  }

  // A source merged after boot lies over the branch values already there.
  private addBranches(trees: ReadonlyMap<string, unknown>): void {
    for (const [name, values] of this.checkBranches(trees, this.RefusedBranches)) {
      this.Branches.set(name, stackValues([this.Branches.get(name) ?? new Map(), values]) ?? new Map());
    }
    this.BranchRoots = this.branchRoots();
  }

  private branchRoots(): Set<string> {
    const roots = new Set<string>();
    for (const values of this.Branches.values()) for (const path of values.keys()) roots.add(rootOf(path));
    for (const refused of this.RefusedBranches.values()) for (const root of refused.roots) roots.add(root);
    for (const listed of this.ProviderRoots.values()) for (const root of listed) roots.add(root);
    return roots;
  }

  // The sources read the configuration while a load runs.
  private throwIfStale() {
    if (this.Loading) return;
    const pending = this.PendingPackageConfigDirs;
    if (pending.length === 0) return;
    const names = pending.join(', ');
    const failed = this.LoadFailure === undefined ? '' : ` The last load() failed: ${this.LoadFailure.error instanceof Error ? this.LoadFailure.error.message : String(this.LoadFailure.error)}`;
    throw new InvalidOperation(
      `Configuration was loaded before ${names} registered ${pending.length === 1 ? 'its config dir' : 'their config dirs'}. Call "await configuration.load()" after the last import, or import ${names} in the entry before the bootstrappers run.${failed}`,
      this.LoadFailure?.error,
    );
  }

  // A schema applied after boot cannot fail the boot; reading the value it refused, or a part of it, must still fail.
  private throwIfRefused(path: string[] | string) {
    const segments = _.toPath(path);
    // An empty path names no module (and reads nothing): it must not match every refused one.
    if (segments.length === 0) return;
    for (const { module, error } of this.RefusedModules.values()) {
      if (isPathPrefix(module, segments) || isPathPrefix(segments, module)) {
        throw new InvalidConfiguration(error.message, error.validationExceptions, error.violations);
      }
    }
  }

  /**
   * Sets at given path configuration value. Use when you want to override config
   * loaded from files programatically
   *
   * @param path - config path
   * @param value - value to set
   */
  public set(path: string[] | string, value: unknown) {
    // The load() that must follow would drop the value.
    this.throwIfStale();
    assertSafePath(path);
    const schemas = this.schemasAt(path);
    this.checkChange(schemas, path, (root) => _.set(root, path, copyForCheck(value)));
    this.Config = _.set(this.Config, path, value);
    this.applySchemas(schemas);
  }

  /**
   * Merge existing config value with new options instead overriding
   *
   * @param path - cfg path
   * @param value - value to merge
   */
  public merge(path: string[] | string, value: unknown) {
    this.throwIfStale();
    assertSafePath(path);
    const schemas = this.schemasAt(path);
    this.checkChange(schemas, path, (root) => mergeInto(_.get(root, path), copyForCheck(value)));
    if (this.RefusedModules.size !== 0) this.throwIfRefused(path);
    mergeInto(this.merged(path), value);
    this.applySchemas(schemas);
  }

  /**
   * `values` (by dotted path) as the configuration schemas accept them together: coerced, defaults filled, undeclared
   * keys removed (a path the schemas removed is not in the answer); a copy where no schema applies. Writes no value
   * into the shared tree; a class instance of it beside a path is checked in place, so a schema rule that depends on
   * these values (a conditional default) can apply to it.
   * Throws InvalidConfiguration naming the key when a schema refuses them or a path or value holds `__proto__`,
   * `constructor` or `prototype`, and InvalidOperation while the configuration loads.
   */
  public checkBranchValues(values: ReadonlyMap<string, unknown>): Map<string, unknown> {
    if (this.ValidationSchemas === undefined || this.Loading) {
      throw new InvalidOperation('Configuration values cannot be checked while the configuration loads: its schemas apply once it is loaded');
    }
    const copies = new Map<string, unknown>();
    const accepted = new Map<string, unknown>();
    for (const [path, value] of values) {
      const segments = path.split('.');
      if (segments.includes('')) throw new InvalidArgument(`${JSON.stringify(path)} is not a dotted configuration path`);
      const segment = segments.find(isUnsafeKey);
      if (segment !== undefined) throw new InvalidConfiguration(`${path}: '${segment}' is a reserved key`);
      // The wording PR #1233's tests match.
      const held = unsafeKeyIn(value);
      if (held !== undefined) throw new InvalidConfiguration(`${path}: the value holds the reserved key '${held}'`);
      // A lazy value that is not ready has nothing to check yet (CB-D6b): it is answered as it is, and served unchecked.
      if (value instanceof ConfigVar) accepted.set(path, value);
      else copies.set(path, copyForCheck(value));
    }
    // A more specific path is set last, so it lies over the object a parent path set.
    const paths = [...copies.keys()].sort((a, b) => a.split('.').length - b.split('.').length);
    for (const [root, group] of Object.entries(_.groupBy(paths, rootOf))) {
      const schemas = _.uniqBy(group.flatMap((p) => this.schemasAt(p.split('.'))), schemaNameOf);
      const checked = this.checkLaidIn(schemas, root, group, copies);
      for (const p of group) accepted.set(p, checked === undefined ? copies.get(p) : _.get(checked, p.split('.')));
    }
    // removeAdditional deletes a key a closed schema does not declare: that path is left out, never answered as undefined.
    const kept = [...values.keys()].filter((p) => accepted.get(p) !== undefined || values.get(p) === undefined);
    return new Map(kept.map((p) => [p, accepted.get(p)]));
  }

  // A copied class instance lacks its #private fields, so a getter over one throws a TypeError on the copy, whether the
  // walk to a path or the schemas read it.
  private checkLaidIn(schemas: IConfigurationSchema[], root: string, paths: readonly string[], copies: ReadonlyMap<string, unknown>): Record<string, unknown> | undefined {
    const laid = { copiedInstance: false };
    try {
      return this.checkChange(schemas, [root], (r) => layIntoCopy(r, paths, (p) => copies.get(p), laid));
    } catch (e) {
      if (!(e instanceof TypeError) || !laid.copiedInstance) throw e;
      throw new InvalidConfiguration(`${paths.join(', ')}: a class instance above the value could not be copied for the check (${e.message})`);
    }
  }

  /** The one-value form of checkBranchValues: `check('mail.enabled', 'false')` answers `false`. */
  public check(path: string[] | string, value: unknown): unknown {
    const segments = _.toPath(path);
    if (segments.length === 0) throw new InvalidArgument('Configuration.check() needs a non-empty path');
    const key = segments.join('.');
    return this.checkBranchValues(new Map([[key, value]])).get(key);
  }

  /**
   * Sets one value of a branch without a reload, checked as checkBranchValues checks it; the branch's paths below `path`
   * are removed. For a source that refreshes its values (the database watch poll).
   */
  public override setBranch(branch: string, path: string, value: unknown): boolean {
    if (!isBranchName(branch)) throw new InvalidArgument(`${JSON.stringify(branch)} is not a configuration branch name`);
    const current = this.Branches.get(branch) ?? new Map<string, unknown>();
    const below = [...current.keys()].some((key) => key.startsWith(`${path}.`));
    // A poll sets every watched row on every run: an unchanged value is neither checked nor copied, and the same map
    // keeps the stacked values of the branch.
    if (!below && current.has(path) && _.isEqual(current.get(path), value)) return true;
    const accepted = this.checkBranchValues(new Map([[path, value]]));
    if (!accepted.has(path)) throw new InvalidConfiguration(`${path}: the configuration schema does not declare this key`);
    const next = new Map([...current].filter(([key]) => key !== path && !key.startsWith(`${path}.`)));
    next.set(path, accepted.get(path));
    this.Branches.set(branch, next);
    this.BranchRoots.add(rootOf(path));
    return true;
  }

  public async resolve(): Promise<void> {

    await super.resolve();

    if (!this.Container.hasRegistered(ConfigurationSource)) {
      throw new InvalidOperation(
        'No configuration sources configured. Please ensure that config module have any source to read from !',
      );
    }

    if (this.CustomConfigPaths) {
      // when using DI for resolving, options are injected and not type checked
      // double check for this
      if (!Array.isArray(this.CustomConfigPaths)) {
        throw new InvalidArgument(`ConfigurationConfigPaths should be an array`);
      }

      this.CustomConfigPaths.forEach((p) => {
        InternalLogger.trace({ path: p }, 'Custom config path at: ${path}', 'Configuration');
      });
    }

    if (this.RunApp) {
      InternalLogger.info({ runApp: this.RunApp }, 'Run app is ${runApp}', 'Configuration');
    }

    InternalLogger.info({ appBaseDir: this.AppBaseDir }, 'App base dir is ${appBaseDir}', 'Configuration');

    this.initValidator();

    /**
     * Load and validate data from cfg sources
     * in proper order
     */
    this.loadSources();
    await this.load();

    try {
      this.validate();
      this.configure();
      this.attachBranches();
    } catch (e) {
      this.abandonResolve();
      throw e;
    }

    await preloadPropertyTypes(this.Container);
    // The classes imported above, or a section's configure(), may belong to a package that registered its config dir.
    if (this.PendingPackageConfigDirs.length !== 0) {
      try {
        await this.load();
      } catch (e) {
        this.abandonResolve();
        throw e;
      }
    }
    checkPendingProperties(this.Container);
    this.reportUsage();
  }

  private abandonResolve(): void {
    // DI does not cache a Configuration whose resolve failed: a schema registered later must not be checked against it.
    if (CHECKED.get(this.Container) === this) CHECKED.delete(this.Container);
    // No logger comes up without a Configuration, and the exit dump never runs when the app calls process.exit().
    InternalLogger.flush();
  }

  public async mergeSource(sType: Class<ConfigurationSource>) {
    const source = this.Container.resolve(sType);
    // A copy: a source may answer the same object on every Load(), and the next load() must find its $branches there.
    const sCfg = { ...(await source.Load(this)) };
    const branches = sCfg ? takeBranchesOf(sCfg) : new Map<string, unknown>();
    const schemas = sCfg ? _.uniq(Object.keys(sCfg).flatMap((k) => this.schemasAt([k]))) : [];
    this.checkChange(schemas, [], (root) => mergeConfig(root, copyForCheck(sCfg), 'replace'));

    this.Sources.push(source);

    if (sCfg) {
      mergeConfig(this.Config, sCfg, 'replace');
    }
    this.applySchemas(schemas);
    if (branches.size !== 0) this.addBranches(branches);
    this.forgetChecked();
  }

  /**
   * Reloads configuration data. What `set()`, `merge()` and the `configure()` hooks wrote is gone; the hooks run again
   * only when the load reads a package config dir registered after the last one.
   */
  public async load() {
    const previous = this.Config;
    const readBefore = this.ReadPackageDirs;
    let branches: Map<string, unknown>;
    let read: { count: number; packages: ReadonlySet<string> };
    this.Loading = true;
    try {
      do {
        // A config file may import a package that registers its config dir: the sources are read again, so the dir is
        // loaded whole. It ends, because a module registers once per process.
        read = this.packageDirsNow();
        branches = await this.loadTree();
      } while (this.PackageConfigDirs.some((e) => !read.packages.has(e.package)));
      // resolve() checks the first load itself.
      if (this.ValidationSchemas !== undefined) this.checkAll();
    } catch (e) {
      this.Config = previous;
      this.LoadFailure = { error: e };
      throw e;
    } finally {
      this.Loading = false;
    }
    this.PendingBranches = branches;
    // Before the hooks and the branches: both read the configuration.
    this.ReadPackageDirs = read;
    this.LoadFailure = undefined;
    // resolve() attaches the branches of the first load itself, once the tree is checked.
    if (this.ValidationSchemas === undefined) return;
    try {
      // An import made it late, not the application: a late package must not cost the values the hooks wrote.
      if (readBefore !== undefined && [...read.packages].some((name) => !readBefore.packages.has(name))) this.configure();
      this.attachBranches();
    } catch (e) {
      // A resolver or provider that cannot attach refuses the reload as a refused tree does: the previous tree stays,
      // and attachBranches() assigns nothing before everything that can throw has run.
      this.Config = previous;
      this.PendingBranches = undefined;
      this.ReadPackageDirs = readBefore;
      this.LoadFailure = { error: e };
      throw e;
    }
  }

  private packageDirsNow() {
    return { count: countPackageConfigDirs(this.Container), packages: new Set(this.PackageConfigDirs.map((e) => e.package)) };
  }

  private async loadTree(): Promise<Map<string, unknown>> {
    this.Config = {};
    this.NamedEnv = this.Env ?? this.Container.get<NodeJS.ProcessEnv>('process.env')?.APP_ENV ?? process.env.NODE_ENV;

    // add env variables to config
    const env = this.Container.get<NodeJS.ProcessEnv>('process.env');
    const appEnv = this.Env ?? env?.APP_ENV ?? process.env.NODE_ENV ?? 'development';
    this.set('process.env', {
      ...process.env,
      ...env,
      APP_ENV: appEnv,
    });

    // Defaults of this module, which sources may override. The flags follow the APP_ENV that selects the config files.
    mergeConfig(this.Config, _.cloneDeep(config), 'concat');
    mergeConfig(this.Config, { configuration: buildEnvironmentFlags({ APP_ENV: appEnv }) }, 'concat');

    InternalLogger.info({ appEnv: this.merged<string>('process.env.APP_ENV') }, 'APP_ENV set to ${appEnv}', 'Configuration');

    /**
     * Package defaults of modules without config files, eg. in a webpack environment.
     * Merged at the root: merge() writes nothing at a key no source defines.
     */
    const defaults: IConfigLike = {};
    this.Container.resolve(Array.ofType<IConfigLike>(CONFIGURATION_SOURCES.key)).forEach((c: IConfigLike) => mergeConfig(defaults, c, 'concat'));

    await this.mergeSources(defaults);

    mergeConfig(this.Config, this.onLoad(), 'replace');


    // Every source, onLoad and DI value may set system.manifest; what was decided before the package configs loaded wins.
    const manifestSettings = this.Container.get(MANIFEST_SETTINGS, false);
    if (manifestSettings) {
      _.set(this.Config, ['system', 'manifest'], { ...manifestSettings });
    }

    this.applyAppDirs();

    // load config vars from various protocols
    await this.loadProtocolVars();
    const branches = takeBranchesOf(this.Config);

    /**
     * Each object in config replace with proxy to
     * handle protocols etc.
     */
    const proxyFunc = (obj: any) => {
      const haveProtoVals = Object.values(obj).some((v) => {
        if (v instanceof ConfigVar) {
          return true;
        }
        return false;
      });

      if (!haveProtoVals) {
        return obj;
      }

      return withLazyVars(obj);
    };

    // omit system config prop couse dir dynamic loading.
    // NOTE: the root object must be wrapped by proxyFunc AFTER merging - spreading
    // a proxied object would enumerate through the proxy get trap and eagerly
    // dereference ( and inline ) every root-level ConfigVar, breaking their laziness.
    // mapObject returns a plain object, so spreading it copies raw ConfigVar refs.
    this.Config = proxyFunc({
      system: { ...(this.Config.system as {}) },
      ...mapObject(_.omit(this.Config, ['system']), proxyFunc),
    });
    return branches;
  }

  private async mergeSources(defaults: IConfigLike) {
    let files: ConfigLayers[] = [];
    let packageDefaults = defaults;

    // Merged over the tree, the package layer would replace defaults already there: they join the first one instead.
    if (!this.Sources.some(isLayeredSource)) {
      mergeConfig(this.Config, packageDefaults, 'concat');
    }

    const mergeFiles = () => {
      if (files.length === 0) return;
      this.mergeFileLayers(files, packageDefaults);
      files = [];
      packageDefaults = {};
    };

    for (const source of this.Sources) {
      if (isLayeredSource(source)) {
        if (overridesLoadOnly(source)) {
          InternalLogger.warn(
            { source: source.constructor.name },
            'Configuration source ${source} overrides Load(), which the boot does not call for a file source: it loads LoadLayers(). Override LoadLayers() instead',
            'Configuration',
          );
        }
        files.push(await source.LoadLayers(this));
        continue;
      }

      mergeFiles();

      const rCfg = await source.Load(this);
      if (rCfg) {
        mergeConfig(this.Config, rCfg, 'replace');
      }
    }

    mergeFiles();
  }

  // Packages of every format below the app of every format, so a package JSON cannot drop what a package JS file added.
  private mergeFileLayers(files: ConfigLayers[], packages: IConfigLike) {
    files.forEach((f) => mergeConfig(packages, f.packages, 'concat'));
    mergeConfig(this.Config, packages, 'replace');
    files.forEach((f) => mergeConfig(this.Config, f.app, 'replace'));
  }

  protected async loadProtocolVars() {
    const configProtocols = await this.Container.resolve(Array.ofType(ConfigVarProtocol));

    if (!configProtocols || configProtocols.length === 0) {
      InternalLogger.warn(`No configuration protocols registered`, 'Configuration');
      return;
    }

    // Build protocol map for O(1) lookup
    const protocolMap = new Map<string, ConfigVarProtocol>();
    configProtocols.forEach((p) => {
      InternalLogger.info({ protocol: p.Protocol }, 'Registered configuration protocol: ${protocol}', 'Configuration');
      protocolMap.set(p.Protocol, p);
    });

    // Build common web protocol prefix set for fast checking
    const webProtocolSet = new Set(COMMON_WEB_PROTOCOLS.map(p => p.toLowerCase()));

    const resolveString = async (obj: { [key: string]: unknown }, key: string, val: string, currentPath: string[]) => {
      // Quick check: does it contain ://?
      const protocolIndex = val.indexOf('://');
      if (protocolIndex === -1) {
        return;
      }

      // Extract potential protocol (everything before ://)
      const potentialProtocol = val.substring(0, protocolIndex + 3).toLowerCase();

      // Skip common web protocols using Set lookup (O(1))
      if (webProtocolSet.has(potentialProtocol)) {
        return;
      }

      // Use regex only if we passed initial checks
      PROTOCOL_REGEXP.lastIndex = 0;
      const match = PROTOCOL_REGEXP.exec(val);
      if (!match) {
        return;
      }

      // O(1) protocol lookup using Map
      const protocol = protocolMap.get(match[1]);

      if (!protocol) {
        InternalLogger.warn({ protocol: match[1] }, 'Protocol ${protocol} used in configuration is not registered.', 'Configuration');
        return;
      }

      const fullPath = [...currentPath, key].join('.');
      try {
        obj[key] = await protocol.getVar(match[2], this.Config);
      } catch (err) {
        InternalLogger.error({ error: err, key: fullPath, protocol: protocol.Protocol, value: val }, 'Error loading configuration var for key ${key} using protocol ${protocol}, value: ${value}', 'Configuration');
      }
    };

    const iterate = async (obj: { [key: string]: unknown }, currentPath: string[] = []) => {
      if (!obj) {
        return;
      }

      if (Array.isArray(obj)) {
        await Promise.all(
          obj.map((c, index) => (typeof c === 'string' ? resolveString(obj, String(index), c, currentPath) : iterate(c, [...currentPath, `[${index}]`]))),
        );
        return;
      }

      const stringEntries = pickString(obj);
      const objectEntries = pickObjects(obj);

      // Process strings in parallel
      await Promise.all(stringEntries.map(([key, val]) => resolveString(obj, key, val, currentPath)));

      // Process nested objects in parallel
      await Promise.all(objectEntries.map(([key, val]) => iterate(val, [...currentPath, key])));
    };

    await iterate(this.Config);
  }

  protected onLoad(): unknown {
    return null;
  }

  protected usageOptions(): UsageOptions {
    const env = this.get<Record<string, string | undefined>>('process.env', {});
    return {
      // Not AppBaseDir: it points at the apps folder, while the git remote and node_modules belong to where the app runs.
      cwd: process.cwd(),
      enabled: this.get<boolean>('system.usage.enabled', true),
      environment: normalizeEnvironment(env.APP_ENV),
      env,
    };
  }

  protected reportUsage(): void {
    reportUsage(this.usageOptions());
  }

  protected loadSources() {
    const sources = this.Container.resolve(Array.ofType(ConfigurationSource), [
      this.RunApp,
      this.CustomConfigPaths,
      this.AppBaseDir,
      this.Env,
    ]);

    // A copy: the resolved list is the container's shared collection, and mergeSource() pushes into Sources.
    this.Sources = [...sources].sort((a, b) => {
      return a.Order < b.Order ? -1 : a.Order > b.Order ? 1 : 0;
    });
  }

  protected validate() {
    this.checkAll();

    const container = this.Container;
    CHECKED.set(container, this);
    container.once('di.resolved.Configuration', () => {
      if (CHECKED.get(container) === this) CHECKED.delete(container);
    });
  }

  /** The Configuration of `container` that has run its check but is not resolved (cached) yet. */
  public static checkedIn(container: IContainer): FrameworkConfiguration | undefined {
    return CHECKED.get(container);
  }

  private checkAll() {
    this.ValidationSchemas = this.schemasOfLineage();
    const errors: ErrorObject[] = [];
    const violations: ConfigurationViolation[] = [];
    for (const s of this.ValidationSchemas) {
      const r = this.checkModule(s);
      errors.push(...r.errors);
      violations.push(...r.violations);
    }
    this.throwIfInvalid(errors, violations);
    this.RefusedModules.clear();
  }

  // The registered schemas whose module is at, under or above `path`. None before the boot check, and none while load()
  // rebuilds the tree: it checks the whole tree once it is complete.
  private schemasAt(path: string[] | string): IConfigurationSchema[] {
    if (this.ValidationSchemas === undefined || this.Loading) return [];
    const target = _.toPath(path);
    return this.schemasOfLineage().filter((s) => {
      const module = _.toPath(s.$configurationModule);
      return isPathPrefix(module, target) || isPathPrefix(target, module);
    });
  }

  /**
   * The violations that merging `value` at `path` would add to the modules a schema covers there, on the tree as it is
   * now with `over` merged into it. Changes nothing; while a source loads, the tree is what the earlier sources loaded.
   */
  public violationsAdded(path: string[] | string, value: unknown, over: IConfigLike = {}): ConfigurationViolation[] {
    const target = _.toPath(path);
    if (target.length === 0 || this.Validator === undefined) return [];
    const schemas = this.schemasOfLineage().filter((s) => overlaps(_.toPath(s.$configurationModule), target));
    if (schemas.length === 0) return [];

    const top = _.minBy([target, ...schemas.map((s) => _.toPath(s.$configurationModule))], (p) => p.length) ?? target;
    const subtree = (tree: unknown) => _.set({}, top, copyForCheck(_.get(tree, top))) as Record<string, unknown>;
    // Ajv rewrites what it checks, so each check gets a copy of its own.
    const base = () => mergeConfig(subtree(this.Config), subtree(over), 'replace');
    const known = new Set(this.violationsIn(schemas, base()).map(violationKey));
    return this.violationsIn(schemas, mergeConfig(base(), _.set({}, target, copyForCheck(value)), 'replace')).filter((v) => !known.has(violationKey(v)));
  }

  // An absent module is checked as `{}`, so that a key the tree gets later (onLoad()) is not blamed on a change.
  private violationsIn(schemas: IConfigurationSchema[], root: Record<string, unknown>): ConfigurationViolation[] {
    return schemas.flatMap((s) => {
      const refusal = this.refusalOf(s, _.get(root, s.$configurationModule) ?? {});
      return refusal === undefined ? [] : this.failureOf(s, refusal).violations;
    });
  }

  // Runs `change` on a copy of the modules of `schemas` and throws when one of them would become invalid, so that a
  // refused change is never applied. Returns the copy as the schemas left it; undefined when no schema applies.
  private checkChange(schemas: IConfigurationSchema[], path: string[] | string, change: (root: Record<string, unknown>) => void): Record<string, unknown> | undefined {
    if (schemas.length === 0) return undefined;
    const top = _.minBy([_.toPath(path), ...schemas.map((s) => _.toPath(s.$configurationModule))], (p) => p.length) ?? [];
    const root = (top.length === 0 ? copyForCheck(this.Config) : _.set({}, top, copyForCheck(_.get(this.Config, top)))) as Record<string, unknown>;
    change(root);

    const errors: ErrorObject[] = [];
    const violations: ConfigurationViolation[] = [];
    for (const s of schemas) {
      const value = _.get(root, s.$configurationModule);
      const refusal = value === undefined ? undefined : this.refusalOf(s, value);
      if (refusal === undefined) continue;
      const r = this.failureOf(s, refusal);
      errors.push(...r.errors);
      violations.push(...r.violations);
    }
    this.throwIfInvalid(errors, violations);
    return root;
  }

  // Fills the defaults and coercion of the modules a change that passed checkChange() reached.
  private applySchemas(schemas: IConfigurationSchema[]) {
    for (const s of schemas) {
      const r = this.checkModule(s);
      this.throwIfInvalid(r.errors, r.violations);
      if (this.RefusedModules.delete(schemaNameOf(s))) this.checkBranchesAgain(_.toPath(s.$configurationModule));
    }
  }

  /** Validates one module after boot; a refused module stays refused for reads until a later check passes. */
  public validateModule(s: IConfigurationSchema) {
    // The defaults of the pending package are missing here; load() checks every registered schema.
    if (this.PendingPackageConfigDirs.length !== 0) return;
    const key = schemaNameOf(s);
    const r = this.checkModule(s);
    try {
      this.throwIfInvalid(r.errors, r.violations);
    } catch (e) {
      this.RefusedModules.set(key, { module: _.toPath(s.$configurationModule), error: e as InvalidConfiguration });
      // A branch value cannot be judged over a refused module, whose reads throw anyway; applySchemas() checks the
      // branches once a change lifts the refusal.
      this.forgetChecked();
      throw e;
    }
    this.RefusedModules.delete(key);
    this.checkBranchesAgain(_.toPath(s.$configurationModule));
  }

  private throwIfInvalid(errors: ErrorObject[], violations: ConfigurationViolation[]) {
    if (violations.length === 0) return;
    violations.forEach((v) => InternalLogger.error({ path: v.path, schema: v.schema, violation: v.message }, 'Invalid configuration at ${path} ( schema ${schema} ): ${violation}', 'Configuration'));
    throw new InvalidConfiguration(`Invalid configuration: ${violations.map((v) => `${v.path} ${v.message} ( schema ${v.schema} )`).join('; ')}`, errors, violations);
  }

  private checkModule(s: IConfigurationSchema): { errors: ErrorObject[]; violations: ConfigurationViolation[] } {
    // Not this.get: a refused module is read here to check it again.
    const config = _.get(this.Config, s.$configurationModule);

    if (config === undefined) {
      // An unconfigured module still gets its schema defaults, unless the schema needs values from the app.
      const empty = {};
      if (this.Validator.validate(s, empty)) {
        // A schema over this path that refuses an empty section would judge one nobody set, and its verdict would depend
        // on which module is checked first.
        if (!_.isEmpty(empty) || this.ownersAcceptEmpty(s)) _.set(this.Config, s.$configurationModule, empty);
      } else {
        InternalLogger.warn({ module: s.$configurationModule }, 'Cannot validate configuration for module ${module}, configuration is not set', 'Configuration');
      }
      return { errors: [], violations: [] };
    }

    // Ajv coerces and fills defaults in place, and evaluates `if` before `properties` coerces. Checking the stored value
    // directly would rewrite a refused value (a null guard's null into 0) so that the next check of it passes; only a
    // value whose copy passes gets its defaults and coercion.
    const checked = copyForCheck(config);
    const refusal = this.refusalOf(s, checked);
    if (refusal !== undefined) return this.failureOf(s, refusal);
    // The copy lost what removeAdditional drops; the stored value keeps it until it is validated in place.
    const dropped = droppedKeys(config, checked, unwrapLazy);
    if (!this.validateInPlace(s, config)) return this.failureOf(s, this.lastErrors());
    this.reportDrops(s, dropped, checked);
    return { errors: [], violations: [] };
  }

  // removeAdditional deletes a key a closed schema does not declare instead of refusing it: a typo would fall back to
  // the default unseen.
  private reportDrops(s: IConfigurationSchema, dropped: string[][], validated: unknown) {
    const module = _.toPath(s.$configurationModule);
    const schema = schemaNameOf(s);
    for (const relative of dropped) {
      const segments = [...module, ...relative];
      const path = segments.join('.');
      const seen = JSON.stringify([schema, path]);
      if ((segments.length === 2 && segments[1] === FILE_TAG) || this.ReportedDrops.has(seen)) continue;
      this.ReportedDrops.add(seen);
      const parent = relative.slice(0, -1);
      const suggestion = nearestKey(relative[relative.length - 1], [...declaredKeysAt(s, parent), ...keysAt(validated, parent, unwrapLazy)]);
      InternalLogger.warn({ path, schema, ...(suggestion === undefined ? {} : { suggestion }) }, DROPPED_KEY_MESSAGE, 'Configuration');
    }
  }

  private ownersAcceptEmpty(s: IConfigurationSchema): boolean {
    const path = _.toPath(s.$configurationModule);
    return this.schemasOfLineage().every((owner) => {
      const module = _.toPath(owner.$configurationModule);
      if (module.length >= path.length || !isPathPrefix(module, path)) return true;
      const value = copyForCheck(_.get(this.Config, module) ?? {}) as object;
      return this.Validator.validate(owner, _.set(value, path.slice(module.length), {}));
    });
  }

  // undefined when `value` passes. Ajv coerces a string such as '1e999' to a non-finite number and then skips every
  // numeric limit on it, so a value that passes is also walked for one.
  private refusalOf(s: IConfigurationSchema, value: unknown): ErrorObject[] | undefined {
    if (!this.Validator.validate(s, value)) return this.lastErrors();
    const paths = findNonFinite(copyForCheck(value, true), true);
    return paths.length === 0 ? undefined : paths.map(nonFiniteError);
  }

  private lastErrors(): ErrorObject[] {
    const errors: ErrorObject[] = this.Validator.errors ?? [];
    return errors;
  }

  private failureOf(s: IConfigurationSchema, errors: ErrorObject[]): { errors: ErrorObject[]; violations: ConfigurationViolation[] } {
    const schema = schemaNameOf(s);
    let violations = toViolations(s.$configurationModule, schema, errors);
    if (violations.length === 0) {
      // An invalid configuration must never pass, whatever shape Ajv reported.
      violations = errors.map((e) => ({ path: [s.$configurationModule, ...e.instancePath.split('/').filter((p) => p !== '').map(decodePointer)].join('.'), schema, message: e.message ?? e.keyword }));
    }
    return { errors, violations };
  }

  private validateInPlace(s: IConfigurationSchema, config: unknown): boolean {
    keepUnresolvedVars = true;
    try {
      return this.Validator.validate(s, config);
    } finally {
      keepUnresolvedVars = false;
    }
  }

  protected initValidator() {
    const options = {
      logger: {
        log: (msg: string) => InternalLogger.info(msg, 'Configuration'),
        warn: (msg: string) => InternalLogger.warn(msg, 'Configuration'),
        error: (msg: string) => InternalLogger.error(msg, 'Configuration'),
      },

      // enable all errors on  validation, not only first one that occurred
      allErrors: true,

      // remove properties that are not defined in schema
      removeAdditional: true,

      // set default values if possible
      useDefaults: true,

      // The option coerceTypes allows you to have your data types coerced to the types specified in your schema type keywords
      coerceTypes: true,

      // allow rules across fields, eg. minimum: { $data: '1/min' }
      $data: true,
    };

    // @ts-ignore
    if (Ajv.default) {
      // @ts-ignore
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      this.Validator = new Ajv.default(options);
    } else {
      // @ts-ignore
      this.Validator = new Ajv(options);
    }

    // add common formats validation eg: date time
    ajvFormats.default(this.Validator);

    // in strict mode ajv will throw when
    // unknown keyword in schema is met
    // we use $configurationModule keyword to identify
    // to match config module with config schema
    this.Validator.addKeyword('$configurationModule');

    // Last: the keywords added above would otherwise install the plugins at once.
    addKeywordPluginsOnUse(this.Validator);
  }

  // A child that registers a schema of its own must not hide the schemas of its ancestors.
  private schemasOfLineage(): IConfigurationSchema[] {
    const found: IConfigurationSchema[] = [];
    for (let c: IContainer | undefined = this.Container; c; c = c.Parent) {
      for (const s of (c.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as IConfigurationSchema[]) {
        if (!found.some((f) => sameSchema(f, s))) found.push(s);
      }
    }
    return found;
  }

  protected dir(toJoin: string) {
    return normalize(join(resolve(this.AppBaseDir), toJoin));
  }

  /**
   * adds app dirs to system.dirs config
   */
  protected applyAppDirs() {
    if (!this.RunApp) {
      return;
    }

    for (const prop of Object.keys(this.merged(['system', 'dirs'], {}))) {
      const dirs = this.merged<unknown>(['system', 'dirs', prop]);
      if (Array.isArray(dirs)) dirs.push(this.dir(`/${this.RunApp}/${prop}`));
    }
  }

  /**
   * runs configuration func on files
   * eg. when you want to configure stuff at beginning eq. external libs
   */
  protected configure() {
    for (const prop of Object.keys(this.Config)) {
      const subconfig = this.Config[`${prop}`] as IConfigurable;

      if (!subconfig) {
        InternalLogger.warn({ section: prop }, 'Configuration for ${section} not exists, check configuration file', 'configuration');
        continue;
      }

      if (subconfig.configure && typeof subconfig.configure === 'function') {
        subconfig.configure.apply(this);
      }
    }
  }
}

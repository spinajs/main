import { DI } from '@spinajs/di';
import type { Class, ContainerSnapshot, Factory, IContainer } from '@spinajs/di';
import { CONFIGURATION_SCHEMA, Configuration } from '@spinajs/configuration';
import type { ConfigurationSource, IConfigLike, IConfigurationSchema } from '@spinajs/configuration';

import { AuthorizationModel, AuthzDomains, DefaultAuthzDomains, DefaultAuthzService } from '@spinajs/authz';
import { isPlainObject as isRecord } from '@spinajs/util';

import { TestLog, installTestLog } from './log.js';

type Path = string | readonly string[];

const segments = (path: Path): string[] => (Array.isArray(path) ? [...path] : (path as string).split('.').filter((s) => s !== ''));

const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

// `cur['__proto__']` is Object.prototype, which passes isRecord, so a write through it would pollute every object.
function writableSegments(path: Path): string[] {
  const segs = segments(path);
  const unsafe = segs.find((s) => UNSAFE_SEGMENTS.has(s));
  if (unsafe !== undefined) throw new Error(`TestConfiguration: path '${segs.join('.')}' contains the reserved segment '${unsafe}'`);
  return segs;
}

interface SchemaNode {
  readonly default?: unknown;
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly additionalProperties?: boolean | SchemaNode;
  readonly items?: SchemaNode;
  readonly required?: readonly string[];
}

function childOf(node: SchemaNode, key: string): SchemaNode | undefined {
  if (node.properties !== undefined && Object.hasOwn(node.properties, key)) return node.properties[key];
  return typeof node.additionalProperties === 'object' ? node.additionalProperties : undefined;
}

// An app boot reads many keys no test set, each a walk over every registered schema.
const moduleSegments = new WeakMap<IConfigurationSchema, readonly string[]>();

function moduleOf(schema: IConfigurationSchema): readonly string[] {
  let module = moduleSegments.get(schema);
  if (module === undefined) {
    module = typeof schema.$configurationModule === 'string' ? schema.$configurationModule.split('.') : [];
    moduleSegments.set(schema, module);
  }
  return module;
}

/**
 * `value`, or the default of `node` when undefined, with the defaults of the keys it leaves out, as Ajv's `useDefaults`
 * fills them. What needs no default is returned as it is: code under test may key a cache on the configured object.
 */
function filled(node: SchemaNode, value: unknown = structuredClone(node.default)): unknown {
  const { items } = node;
  if (Array.isArray(value)) {
    const rows: unknown[] = items === undefined ? value : value.map((item) => filled(items, item));
    return rows.some((row, i) => row !== value[i]) ? rows : value;
  }
  if (!isRecord(value)) return value;
  let out = value;
  for (const key of new Set([...Object.keys(node.properties ?? {}), ...Object.keys(value)])) {
    const child = childOf(node, key);
    const held = child ? filled(child, value[key]) : value[key];
    if (held !== value[key]) out = { ...out, [key]: held };
  }
  return out;
}

/** What an unset section holds after boot: the defaults of its schema, or nothing when there are none or the schema needs values from the app. */
function sectionDefault(schema: SchemaNode): unknown {
  const value = filled(schema, schema.default ?? {});
  return isRecord(value) && Object.keys(value).length > 0 && (schema.required ?? []).every((key) => value[key] !== undefined) ? value : undefined;
}

/** `value` with the section of `schema` that lies at `path` in it filled. */
function withSection(value: unknown, [key, ...rest]: readonly string[], schema: SchemaNode): unknown {
  if (key === undefined) return value === undefined ? sectionDefault(schema) : filled(schema, value);
  if (value !== undefined && !isRecord(value)) return value;
  const section = withSection(value?.[key], rest, schema);
  return section === value?.[key] ? value : { ...value, [key]: section };
}

/**
 * What the real Configuration holds at `segs` after its boot-time validation when `value` was configured there: the
 * schemas registered in root fill what it leaves out. Schemas inside `anyOf` and the like fill nothing, as in Ajv.
 */
function withSchemaDefaults(segs: readonly string[], value: unknown): unknown {
  for (const schema of (DI.RootContainer.Cache.get(CONFIGURATION_SCHEMA.key, false) ?? []) as (IConfigurationSchema & SchemaNode)[]) {
    const module = moduleOf(schema);
    if (module.length === 0 || module.some((s, i) => i < segs.length && s !== segs[i])) continue;
    if (module.length >= segs.length) {
      value = withSection(value, module.slice(segs.length), schema);
      continue;
    }
    let node: SchemaNode | undefined = schema;
    for (const seg of segs.slice(module.length)) node = node && childOf(node, seg);
    if (node !== undefined) value = filled(node, value);
  }
  return value;
}

/**
 * In-memory Configuration over a plain object; paths are dotted strings or segment arrays. A key it does not hold, also
 * one missing in a section it holds, reads as the default of a registered schema, then as `defaultValue`.
 */
export class TestConfiguration extends Configuration {
  private data: Record<string, unknown> = {};

  public get RootConfig(): IConfigLike {
    return this.data as IConfigLike;
  }

  public get<T>(path: string[] | string, defaultValue?: T): T {
    const segs = segments(path);
    let cur: unknown = this.data;
    for (const seg of segs) {
      if (!isRecord(cur) || !Object.hasOwn(cur, seg)) {
        cur = undefined;
        break;
      }
      cur = cur[seg];
    }
    const value = withSchemaDefaults(segs, cur);
    return (value === undefined ? defaultValue : value) as T;
  }

  public set(path: string[] | string, value: unknown): void {
    const segs = writableSegments(path);
    if (segs.length === 0) {
      this.data = isRecord(value) ? value : {};
      return;
    }
    let cur = this.data;
    for (const seg of segs.slice(0, -1)) {
      if (!isRecord(cur[seg])) cur[seg] = {};
      cur = cur[seg] as Record<string, unknown>;
    }
    cur[segs[segs.length - 1]] = value;
  }

  public merge(path: string[] | string, value: unknown): void {
    if (value === null || value === undefined) return;
    const existing = this.get<unknown>(path);
    if (Array.isArray(existing)) {
      this.set(path, existing.concat(value));
      return;
    }
    this.set(path, isRecord(existing) && isRecord(value) ? { ...existing, ...value } : value);
  }

  public unset(path: Path): void {
    const segs = writableSegments(path);
    let cur: unknown = this.data;
    for (const seg of segs.slice(0, -1)) {
      if (!isRecord(cur)) return;
      cur = cur[seg];
    }
    if (isRecord(cur)) delete cur[segs[segs.length - 1]];
  }

  public reset(): void {
    this.data = {};
  }

  public async mergeSource(_source: Class<ConfigurationSource>): Promise<void> {}

  public async load(): Promise<void> {}

  protected onLoad(): unknown {
    return undefined;
  }
}

interface RootRegistration {
  readonly token: Class<unknown> | string;
  readonly factory: Factory<unknown> | Class<unknown>;
}

let installed: { snapshot: ContainerSnapshot; config: TestConfiguration } | undefined;
const rootRegistrations: RootRegistration[] = [];

/** The installed TestConfiguration; throws before `installHost()`. */
export function config(): TestConfiguration {
  if (!installed) throw new Error('test host is not installed: call installHost() in a before hook');
  return installed.config;
}

/** Sets a config key; the returned function puts back what was there and removes the parents this call created and left empty. */
export function setConfig(path: Path, value: unknown): () => void {
  const cfg = config();
  const key = segments(path);
  const created: string[][] = [];
  for (let i = 1; i < key.length; i++) {
    const parent = key.slice(0, i);
    if (cfg.get(parent) === undefined) created.push(parent);
  }
  const before = cfg.get<unknown>(key);
  cfg.set(key, value);
  return () => {
    if (before !== undefined) cfg.set(key, before);
    else cfg.unset(key);
    for (const parent of created.reverse()) {
      const held = cfg.get<unknown>(parent);
      if (isRecord(held) && Object.keys(held).length === 0) cfg.unset(parent);
    }
  };
}

/** Registers TestConfiguration in root (last, so it wins) and resolves it, and {@link TestLog} when no Log is registered. */
export async function installHost(): Promise<TestConfiguration> {
  if (installed) return installed.config;
  const snapshot = DI.snapshot();
  installTestLog();
  DI.register(TestConfiguration).as(Configuration);
  const cfg = (await DI.resolve(Configuration)) as unknown;
  if (!(cfg instanceof TestConfiguration)) throw new Error('container.resolve(Configuration) did not return the TestConfiguration');
  installed = { snapshot, config: cfg };
  return cfg;
}

/** Puts root back as it was before {@link installHost}: what was registered or resolved since is gone, its services and child containers disposed. */
export async function uninstallHost(): Promise<void> {
  if (!installed) return;
  try {
    await DI.restore(installed.snapshot);
  } finally {
    installed = undefined;
    // One made before installHost() is part of the snapshot.
    for (const r of rootRegistrations.splice(0)) DI.unregister(r.token, r.factory);
    TestLog.clear();
  }
}

/** Between tests: no child domains, no root service, no root registrations of the tests, an empty config. */
export async function resetHost(): Promise<void> {
  await disposeDomains();
  await resetRoot();
  for (const r of rootRegistrations.splice(0)) DI.unregister(r.token, r.factory);
  config().reset();
  TestLog.clear();
}

/** The root AuthzDomains if root has created it, without creating it. */
export function rootDomains(): DefaultAuthzDomains | undefined {
  const d = DI.RootContainer.Cache.has(DefaultAuthzDomains) ? DI.get(AuthzDomains) : undefined;
  return d instanceof DefaultAuthzDomains ? d : undefined;
}

export async function domains(): Promise<DefaultAuthzDomains> {
  const d = await DI.resolve(AuthzDomains);
  if (!(d instanceof DefaultAuthzDomains)) throw new Error('AuthzDomains is not the DefaultAuthzDomains');
  return d;
}

/** Disposes the live child domains (parents dispose their children). */
export async function disposeDomains(): Promise<void> {
  const d = rootDomains();
  if (!d) return;
  for (const name of [...d.names()].reverse()) {
    if (name === 'root' || !d.names().includes(name)) continue;
    await d.container(name).dispose();
  }
}

/** Disposes and uncaches the root AuthzService so the next resolve boots root again. */
export async function resetRoot(): Promise<void> {
  const root = DI.RootContainer;
  if (root.Cache.has(DefaultAuthzService)) {
    const svc = root.get(DefaultAuthzService);
    root.uncache(DefaultAuthzService);
    if (svc) await svc.dispose();
  }
}

/** Registers a factory or class in root; uninstallHost, resetHost or the returned function removes exactly that registration. */
export function registerInRoot<T>(token: Class<T> | string, factory: Factory<T> | Class<T>): () => void {
  DI.register(factory).as(token);
  const entry: RootRegistration = { token: token as Class<unknown> | string, factory: factory as Factory<unknown> | Class<unknown> };
  rootRegistrations.push(entry);
  return () => {
    const i = rootRegistrations.indexOf(entry);
    if (i >= 0) rootRegistrations.splice(i, 1);
    DI.unregister(entry.token, entry.factory);
  };
}

/** A factory registration for one instance: `c.register(instance(x)).as(Token)`. */
export const instance =
  <T>(value: T): Factory<T> =>
  () =>
    value;

/** Gives a factory the name an `authz.models` list activates it by: `c.register(named('A', instance(m))).as(AuthorizationModel)`. */
export const named = <T>(name: string, factory: Factory<T>): Factory<T> => Object.defineProperty(factory, 'name', { value: name });

/**
 * Registers `model` in `container` under its model name and appends that name to the domain's models list
 * (`authz.models` for 'root', else `authz.domains.<domain>.models`). In root it goes through registerInRoot, so
 * resetHost removes it.
 */
export function activate(container: IContainer, domain: string, model: AuthorizationModel): void {
  const factory = named(model.name, instance(model));
  if (container === DI.RootContainer) registerInRoot(AuthorizationModel, factory);
  else container.register(factory).as(AuthorizationModel);
  const path = domain === 'root' ? ['authz', 'models'] : ['authz', 'domains', domain, 'models'];
  config().set(path, [...(config().get<string[] | undefined>(path) ?? []), model.name]);
}

import type { ControllerEntry, Diagnostic, SocketControllerEntry, SourceRef } from '@spinajs/manifest';
import {
  OBJECT_SECTIONS,
  SECTIONS,
  isArraySectionName,
  isObjectSectionName,
  sectionOf,
  type ArraySectionName,
  type CompilerApiStamp,
  type EntryHooks,
  type EntryOf,
  type KeyedSections,
  type ListSections,
  type ObjectSection,
  type ObjectSectionName,
  type PluginContext,
  type PluginOutput,
  type SchemaHooks,
  type SectionRef,
} from '@spinajs/compiler-api';
import { DIR_SECTIONS, type DirSection } from '../extractors/declared-dirs.js';
import { compareStrings } from '@spinajs/util';
import { sortBySource } from '../sort.js';
import { errorMessage } from '@spinajs/exceptions';
import { errorDiagnostic } from './order.js';

/** A discovered plugin or an engine step, as the pass runs it. `C` is the context its hooks receive. */
export interface Runnable<C extends PluginContext = PluginContext> {
  readonly name: string;
  readonly writes?: readonly SectionRef[];
  readonly reads?: readonly SectionRef[];
  readonly amend?: EntryHooks<C>;
  readonly publish?: EntryHooks<C>;
  readonly schema?: SchemaHooks;
  analyze?(ctx: C): PluginOutput | void;
  /** Present on a discovered plugin. An engine step has none, and what it throws fails the compile as it always did. */
  readonly api?: CompilerApiStamp;
}

export interface RunHost<C extends PluginContext> {
  /** The context of one plugin; `sections` is what it declared in `reads` and what it amends. */
  contextFor(plugin: Runnable<C>, sections: Readonly<PluginOutput>): C;
  /** Whether an entry of a dir section is under a dir the package declares. Always true without `declaredDirsOnly`. */
  listed(section: DirSection, entry: { source: SourceRef }): boolean;
  report(diagnostic: Diagnostic): void;
}

const LISTS = Object.keys(SECTIONS).filter(isArraySectionName);
const OBJECTS = Object.keys(SECTIONS).filter(isObjectSectionName);
const DIRS: ReadonlySet<string> = new Set(Object.values(DIR_SECTIONS));

const isDirSection = (name: string): name is DirSection => DIRS.has(name);

// The store is typed by the generic S, not by ArraySectionName: an indexed write to ListSections takes only what fits every section.
function put<S extends ArraySectionName>(store: { [P in S]?: Array<EntryOf<P>> }, name: S, entries: Array<EntryOf<S>>): void {
  store[name] = entries;
}

const isPlainData = (value: object): boolean => Array.isArray(value) || [Object.prototype, null].includes(Object.getPrototypeOf(value));

/**
 * Every hook sees the same entries; frozen, a hook that writes into one throws (PLG011) instead of changing it for every plugin.
 * Frozen before its fields, so a cycle ends; a class instance (a ts node or type, which the checker writes to later) is left alone.
 */
function frozen<T extends object>(value: T): T {
  Object.freeze(value);
  for (const field of Object.values(value)) if (typeof field === 'object' && field !== null && isPlainData(field) && !Object.isFrozen(field)) frozen(field);
  return value;
}

const isObject = (value: unknown): value is object => typeof value === 'object' && value !== null;

/**
 * The schema hooks of a discovered plugin, each reporting its first throw against the plugin (PLG011) and then answering as
 * if it had no answer. They run inside whatever step derives a schema, which would otherwise take the blame. An engine
 * step's hooks are returned as they are: what they throw fails the compile.
 */
export function guardedSchemaHooks<C extends PluginContext>(plugin: Runnable<C>, report: (diagnostic: Diagnostic) => void): SchemaHooks | undefined {
  const hooks = plugin.schema;
  if (hooks === undefined || plugin.api === undefined) return hooks;
  const reported = new Set<string>();
  const guard =
    <A extends unknown[], R>(hook: string, call: (...args: A) => R, fallback: R) =>
    (...args: A): R => {
      try {
        return call(...args);
      } catch (err) {
        if (!reported.has(hook)) report(errorDiagnostic('PLG011', `compiler plugin ${plugin.name} threw in schema.${hook}: ${errorMessage(err)}`));
        reported.add(hook);
        return fallback;
      }
    };
  return {
    excludeMember: guard('excludeMember', (...args: Parameters<NonNullable<SchemaHooks['excludeMember']>>) => hooks.excludeMember?.(...args) ?? false, false),
    ...(hooks.handlers && { handlers: hooks.handlers.map((handler) => guard('handlers', handler, undefined)) }),
    wrapper: guard('wrapper', (...args: Parameters<NonNullable<SchemaHooks['wrapper']>>) => hooks.wrapper?.(...args), undefined),
  };
}

/** Every field of `before` is still in `after` with the same value. */
function keepsFields(before: object, after: object): boolean {
  return Object.entries(before).every(([key, value]) => JSON.stringify(Reflect.get(after, key)) === JSON.stringify(value));
}

/** One pass over the ordered plugins: analyze, join, list, amend, publish. */
export class PluginRun<C extends PluginContext> {
  private readonly written: ListSections = {};
  private readonly keys: KeyedSections = {};
  private readonly settledLists: ListSections = {};
  private readonly finalLists: ListSections = {};
  /** By dir section: the entries its declared dirs do not list, as their writers left them. */
  private readonly unlisted: ListSections = {};
  private readonly contexts = new Map<Runnable<C>, C>();
  private readonly reported = new Set<string>();
  private readonly byName: ReadonlyArray<Runnable<C>>;

  constructor(
    private readonly plugins: ReadonlyArray<Runnable<C>>,
    private readonly host: RunHost<C>,
  ) {
    this.byName = [...plugins].sort((a, b) => compareStrings(a.name, b.name));
  }

  /** Runs `analyze` of every plugin, in the order given. */
  run(): this {
    for (const plugin of this.plugins) this.analyze(plugin);
    return this;
  }

  /** A list section as the fragment gets it: sorted by source, listed, amended, published. */
  list<S extends ArraySectionName>(name: S): Array<EntryOf<S>> {
    return this.final(name).map((entry) => this.published(name, entry));
  }

  /** The bases plugins wrote, and the controllers the declared dirs do not list: a subclass elsewhere inherits their routes. */
  controllerBases(): ControllerEntry[] {
    this.settled('controllers');
    return sortBySource([...this.list('controllerBases'), ...(this.unlisted.controllers ?? []).map((entry) => this.published('controllers', entry))]);
  }

  socketControllerBases(): SocketControllerEntry[] {
    this.settled('socketControllers');
    return sortBySource([...this.list('socketControllerBases'), ...(this.unlisted.socketControllers ?? []).map((entry) => this.published('socketControllers', entry))]);
  }

  /** An object section with every key in fragment order; `undefined` when no plugin wrote a key or the section's rule says it does not exist. */
  keyed<S extends ObjectSectionName>(name: S): ObjectSection<S> | undefined {
    const written = this.keys[name];
    if (written === undefined) return undefined;
    const rule = OBJECT_SECTIONS[name];
    const section = rule.empty();
    const optional: readonly string[] = rule.optional;
    for (const [key, value] of Object.entries(written)) if (value !== undefined && !optional.includes(key)) Reflect.set(section, key, value);
    for (const key of optional) {
      const value: unknown = Reflect.get(written, key);
      // Left out while empty, so a fragment without the key keeps its bytes.
      if (value !== undefined && !(Array.isArray(value) && value.length === 0)) Reflect.set(section, key, value);
    }
    return rule.present(section) ? section : undefined;
  }

  private analyze(plugin: Runnable<C>): void {
    const ctx = this.host.contextFor(plugin, this.viewFor(plugin));
    this.contexts.set(plugin, ctx);
    const result = this.guarded(plugin, 'analyze', () => plugin.analyze?.(ctx));
    // A plugin is JavaScript at run time: `null` is an object to `typeof` and must not reach the section reads below.
    const output: PluginOutput = result !== null && typeof result === 'object' ? result : {};
    for (const name of LISTS) this.collect(plugin, name, output);
    for (const name of OBJECTS) this.collectKeys(plugin, name, output);
  }

  private collect<S extends ArraySectionName>(plugin: Runnable<C>, name: S, output: ListSections): void {
    const entries = output[name];
    if (entries === undefined) return;
    if (!(plugin.writes ?? []).includes(name)) {
      this.refuse(plugin, name);
      return;
    }
    put(this.written, name, [...(this.written[name] ?? []), ...entries]);
  }

  private collectKeys<S extends ObjectSectionName>(plugin: Runnable<C>, name: S, output: KeyedSections): void {
    const part = output[name];
    if (part === undefined) return;
    const optional: readonly string[] = OBJECT_SECTIONS[name].optional;
    const known = [...Object.keys(OBJECT_SECTIONS[name].empty()), ...optional];
    const writes: readonly string[] = plugin.writes ?? [];
    const outside = Object.keys(part).filter((key) => !known.includes(key) || !(writes.includes(name) || writes.includes(`${name}.${key}`)));
    if (outside.length > 0) {
      this.refuse(plugin, outside.map((key) => `${name}.${key}`).join(', '));
      return;
    }
    this.keys[name] = frozen({ ...this.keys[name], ...part });
  }

  private refuse(plugin: Runnable<C>, what: string): void {
    this.host.report(errorDiagnostic('PLG007', `compiler plugin ${plugin.name} returned ${what}, which it does not declare in writes; it is left out`));
  }

  /** What `ctx.sections` of `plugin` shows: the lists it amends as their writers left them, the lists it reads after every amender, and the keys written so far of the object sections it reads. */
  private viewFor(plugin: Runnable<C>): Readonly<PluginOutput> {
    const lists: ListSections = {};
    const keyed: KeyedSections = {};
    const amends = Object.keys(plugin.amend ?? {}).filter(isArraySectionName);
    for (const name of amends) put(lists, name, this.settled(name));
    for (const ref of plugin.reads ?? []) {
      const section = sectionOf(ref);
      if (!isArraySectionName(section)) this.showKeys(keyed, section);
      else if (!amends.includes(section)) put(lists, section, this.final(section));
    }
    return frozen({ ...lists, ...keyed });
  }

  private showKeys<S extends ObjectSectionName>(into: KeyedSections, name: S): void {
    const written = this.keys[name];
    if (written !== undefined) into[name] = written;
  }

  /** The list as its writers left it: joined in run order, sorted by source, without what the declared dirs do not list. */
  private settled<S extends ArraySectionName>(name: S): Array<EntryOf<S>> {
    const known = this.settledLists[name];
    if (known !== undefined) return known;
    const all = frozen(sortBySource(this.written[name] ?? []));
    const kept = isDirSection(name) ? frozen(all.filter((entry) => this.host.listed(name, entry))) : all;
    put(this.settledLists, name, kept);
    put(this.unlisted, name, all.filter((entry) => !kept.includes(entry)));
    return kept;
  }

  /** The settled list after every amender, in plugin-name order. */
  private final<S extends ArraySectionName>(name: S): Array<EntryOf<S>> {
    const known = this.finalLists[name];
    if (known !== undefined) return known;
    let list = this.settled(name);
    for (const plugin of this.byName) {
      const amend = plugin.amend?.[name];
      if (amend !== undefined) list = list.map((entry) => this.amended(plugin, name, entry, amend));
    }
    put(this.finalLists, name, frozen(list));
    return list;
  }

  private amended<S extends ArraySectionName>(plugin: Runnable<C>, name: S, entry: EntryOf<S>, amend: (entry: EntryOf<S>, ctx: C) => EntryOf<S>): EntryOf<S> {
    const ctx = this.contexts.get(plugin);
    if (ctx === undefined) return entry;
    const result = this.guarded(plugin, `amend.${name}`, () => {
      const amended = amend(entry, ctx);
      // A fragment is JSON: an entry it cannot hold (a cycle, a bigint) fails here, as the plugin's error, not when the fragment is written.
      JSON.stringify(amended);
      return amended;
    });
    if (result === undefined) return entry;
    if (!isObject(result)) {
      this.reportOnce(`PLG009:${plugin.name}:${name}`, errorDiagnostic('PLG009', `compiler plugin ${plugin.name} returned no ${name} entry from amend, so the entry is kept as it was`));
      return entry;
    }
    if (keepsFields(entry, result)) return frozen(result);
    this.reportOnce(`PLG009:${plugin.name}:${name}`, errorDiagnostic('PLG009', `compiler plugin ${plugin.name} changed or removed a field of a ${name} entry in amend; amend may only add fields, so the entry is kept as it was`));
    return entry;
  }

  private published<S extends ArraySectionName>(name: S, entry: EntryOf<S>): EntryOf<S> {
    let current = entry;
    for (const plugin of this.byName) {
      const publish = plugin.publish?.[name];
      const ctx = this.contexts.get(plugin);
      if (publish === undefined || ctx === undefined) continue;
      const before = current;
      current = this.guarded(plugin, `publish.${name}`, () => publish(before, ctx)) ?? before;
    }
    return current;
  }

  private guarded<T>(plugin: Runnable<C>, hook: string, call: () => T): T | undefined {
    if (plugin.api === undefined) return call();
    try {
      return call();
    } catch (err) {
      this.reportOnce(`PLG011:${plugin.name}:${hook}`, errorDiagnostic('PLG011', `compiler plugin ${plugin.name} threw in ${hook}: ${errorMessage(err)}`));
      return undefined;
    }
  }

  private reportOnce(key: string, diagnostic: Diagnostic): void {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.host.report(diagnostic);
  }
}

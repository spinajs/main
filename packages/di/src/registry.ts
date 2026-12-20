import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { TypedArray } from './array.js';
import { getTypeName, isConstructor, isFactory, isObject } from './helpers.js';
import { IChainRegistration, IContainer, RegisterOptions, RegistrationCondition } from './interfaces.js';
import { Class, Factory } from './types.js';
import { BindException } from './exceptions.js';

const sourceOf = (type: Class<unknown>) => Function.prototype.toString.call(type);

/**
 * A package loaded twice ( a linked checkout, an install in two places ) evaluates its classes again: another
 * identity, the same source. Two different classes whose source is identical cannot be told from such a copy.
 */
function isSameClass(a: Class<unknown>, b: Class<unknown>) {
  return a === b || sourceOf(a) === sourceOf(b);
}

const shorten = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}...` : text);

/**
 * The text before the class body; a `{` inside the heritage clause, eg. `extends mixin({ ... })`, is not the body.
 * Brackets inside string literals are counted too, so when no body brace is found the first line stands in.
 */
function declarationOf(source: string) {
  let depth = 0;
  let end = -1;
  for (let i = 0; i < source.length; i++) {
    const c = source.charAt(i);
    if (c === '(' || c === '[') {
      depth++;
    } else if (c === ')' || c === ']') {
      depth--;
    } else if (c === '{' && depth === 0) {
      end = i;
      break;
    }
  }
  const head = end === -1 ? source.split('\n')[0] : source.slice(0, end);
  return shorten(head.replace(/\s+/g, ' ').trim());
}

function describeBoth(registered: Class<unknown>, refused: Class<unknown>) {
  const [a, b] = [sourceOf(registered), sourceOf(refused)];
  const [headA, headB] = [declarationOf(a), declarationOf(b)];
  if (headA !== headB) {
    return `registered: ${headA}; refused: ${headB}`;
  }

  const [linesA, linesB] = [a, b].map((s) => s.split('\n').map((l) => l.trim()));
  const count = Math.max(linesA.length, linesB.length);
  let at = 0;
  while (at < count && linesA.at(at) === linesB.at(at)) {
    at++;
  }
  if (at === count) {
    return `both ${headA}, they differ in whitespace only`;
  }
  const line = (lines: string[]) => {
    const text = lines.at(at);
    return text === undefined ? 'the end of the class' : `"${shorten(text)}"`;
  };
  return `both ${headA}, they differ at line ${at + 1}: registered has ${line(linesA)}, refused has ${line(linesB)}`;
}

function duplicateName(key: string, registered: Class<unknown>, refused: Class<unknown>) {
  const name = getTypeName(refused);
  return new BindException(
    `Two different classes named ${name} cannot both be registered as ${key} (${describeBoth(registered, refused)}). ` +
      `Give one of them another name. To replace a registered class, register the new class under another name: DI.register(New${name}).as(${name}).`,
  );
}

export type ValueMapContents = Map<Map<unknown, unknown>, [unknown, unknown][]>;

/** By key, then by implementation ( class or factory, by identity ). */
export type RegistrationConditions = Map<string, Map<unknown, RegistrationCondition>>;

function copyLists(source: ReadonlyMap<string, unknown[]>): Map<string, any[]> {
  return new Map([...source].map(([key, list]) => [key, [...list]]));
}

function copyConditions(source: RegistrationConditions): RegistrationConditions {
  return new Map([...source].map(([key, byImplementation]) => [key, new Map(byImplementation)]));
}

export class Registry {
  protected registry: Map<string, any[]> = new Map<string, any[]>();

  /** Plain values bound with asValue / asMapValue. They are registrations, not resolved instances, so clearCache leaves them. */
  protected values: Map<string, unknown[]> = new Map<string, unknown[]>();

  /** `when` of each registration; absent = unconditional. */
  protected conditions: RegistrationConditions = new Map();

  /** Class names `warnSameName` reported already: once per name, not per registration or resolve. */
  protected sameNameWarned = new Set<string>();

  constructor(protected container: IContainer) { }

  /**
   * A second class with the name of a registered or cached one is served as the first (keys are names, see the docs on
   * registering services); that cannot be refused, since a child container replaces an ancestor class by name on
   * purpose, so it is made visible instead.
   */
  public warnSameName(key: string, className: string): void {
    if (this.sameNameWarned.has(className)) return;
    this.sameNameWarned.add(className);
    process.emitWarning(`DI: another class named ${className} is already registered or cached under '${key}'; the second class is served the first one's registration and instance. Give one of them another name`, { code: 'SPINAJS_DI_SAME_NAME' });
  }

  public clear() {
    this.registry.clear();
    this.values.clear();
    this.conditions.clear();
  }

  public conditionOf(key: string, implementation: unknown): RegistrationCondition | undefined {
    return this.conditions.get(key)?.get(implementation);
  }

  private setCondition(key: string, implementation: unknown, when: RegistrationCondition | undefined): void {
    const forKey = this.conditions.get(key);
    if (when === undefined) {
      forKey?.delete(implementation);
      if (forKey?.size === 0) {
        this.conditions.delete(key);
      }
      return;
    }

    if (forKey) {
      forKey.set(implementation, when);
    } else {
      this.conditions.set(key, new Map([[implementation, when]]));
    }
  }

  /** `maps`: the entries of every Map value ( asMapValue ), so restoreState can refill the same Map objects. */
  public snapshotState(): { registry: Map<string, unknown[]>; values: Map<string, unknown[]>; maps: ValueMapContents; conditions: RegistrationConditions } {
    const maps: ValueMapContents = new Map();
    for (const { value } of this.valueEntries()) {
      if (value instanceof Map && !maps.has(value)) {
        maps.set(value, [...value]);
      }
    }

    return { registry: copyLists(this.registry), values: copyLists(this.values), maps, conditions: copyConditions(this.conditions) };
  }

  public restoreState(registry: ReadonlyMap<string, unknown[]>, values: ReadonlyMap<string, unknown[]>, maps?: ValueMapContents, conditions?: RegistrationConditions): void {
    this.registry = copyLists(registry);
    this.values = copyLists(values);
    this.conditions = copyConditions(conditions ?? new Map());
    for (const [map, entries] of maps ?? []) {
      map.clear();
      for (const [key, value] of entries) {
        map.set(key, value);
      }
    }
  }

  public registerValue(name: string, value: unknown, override = false): void {
    const list = override ? undefined : this.values.get(name);
    if (!list) {
      this.values.set(name, [value]);
      return;
    }
    if (!list.includes(value)) {
      list.push(value);
    }
  }

  public hasValue(name: string): boolean {
    return this.values.has(name);
  }

  public getValues(name: string): unknown[] | undefined {
    return this.values.get(name);
  }

  public removeValue(name: string): boolean {
    return this.values.delete(name);
  }

  public *valueEntries(): Iterable<{ key: string; value: unknown }> {
    for (const [key, list] of this.values) {
      for (const value of list) {
        yield { key, value };
      }
    }
  }

  /** This registry's own registrations by key, in registration order; ancestors are not included. */
  public *entries(): IterableIterator<[string, readonly unknown[]]> {
    for (const [key, list] of this.registry) {
      yield [key, [...list]];
    }
  }

  /**
   * True when this registry ( not an ancestor ) holds an entry for `service`.
   */
  public ownsRegistration<T>(service: TypedArray<T> | Class<T> | string): boolean {
    return this.registry.has(getTypeName(service));
  }

  /**
   * Without `implementation`: removes every entry named like `type`, under any key.
   * With it: removes `implementation` itself ( by identity, so one of several arrow factories ) from the `type` key only.
   */
  public unregister(type: any, implementation?: unknown) {
    const tname = getTypeName(type);
    const byIdentity = implementation !== undefined;

    for (const [key, value] of [...this.registry]) {
      if (byIdentity && key !== tname) {
        continue;
      }

      const index = byIdentity ? value.indexOf(implementation) : value.findIndex((x) => getTypeName(x) === tname);
      if (index === -1) {
        continue;
      }

      const [removed] = value.splice(index, 1);
      // A factory can be listed twice under one key; the remaining copy keeps the condition.
      if (!value.includes(removed)) {
        this.setCondition(key, removed, undefined);
      }
      // An empty list would still count as a registration and hide the default
      // resolution ( the type itself, or the parent's entries ).
      if (value.length === 0) {
        this.registry.delete(key);
      }
    }
  }

  public register(name: string | Class<any> | TypedArray<any>, type: any, options?: RegisterOptions) {
    if (!isConstructor(type) && !isFactory(type) && !isObject(type)) {
      throw new InvalidOperation('cannot register type if its not an class or factory function');
    }

    const tname = getTypeName(name);
    if (this.addToList(tname, type, getTypeName(type), options?.replace)) {
      this.setCondition(tname, type, options?.when);
    }
  }

  /** False when the list keeps another class of the same name instead of `type`. */
  private addToList(key: string, type: unknown, typeName: string, replace?: boolean): boolean {
    const value = this.registry.get(key);
    if (!value) {
      this.registry.set(key, [type]);
      return true;
    }

    // factory functions are always appended: they all have the name 'Function', so duplicates cannot be told apart
    if (isFactory(type)) {
      value.push(type);
      return true;
    }

    const index = value.findIndex((v) => getTypeName(v) === typeName);
    if (index === -1) {
      value.push(type);
      return true;
    }

    const registered: unknown = value.at(index);
    if (replace) {
      value.splice(index, 1);
      this.setCondition(key, registered, undefined);
      value.push(type);
      return true;
    }

    if (registered !== type && isConstructor(type) && isConstructor(registered)) {
      if (!isSameClass(registered, type)) {
        throw duplicateName(key, registered, type);
      }
      this.warnSameName(key, typeName);
    }
    return registered === type;
  }

  public hasRegisteredType(source: Class<any> | string | TypedArray<any>, type: Class<any> | string | TypedArray<any> | object, parent?: boolean) {
    const sourceName = getTypeName(source);
    const targetName = getTypeName(type);
    if (this.registry.has(sourceName)) {
      return this.registry.get(sourceName)!.find((s) => s.name === targetName) !== undefined;
    } else if (parent && this.container.Parent) {
      return this.container.Parent.hasRegisteredType(source, type, parent);
    }
    return false;
  }

 public getTypes<T>(service: string | Class<T> | TypedArray<T>, parent = true): Array<Class<unknown> | Factory<unknown>> {
    if (!service) {
      throw new InvalidArgument('argument "service" cannot be null or empty');
    }

    const name = getTypeName(service);

    if (this.registry.has(name)) {
      return this.registry.get(name)!;
    }

    if (this.container.Parent && parent) {
      return this.container.Parent.getRegisteredTypes(service, parent);
    }

    return null as any;
  }

  public getTypesChain<T>(service: string | Class<T> | TypedArray<T>): IChainRegistration[] {
    if (!service) {
      throw new InvalidArgument('argument "service" cannot be null or empty');
    }

    const lineage: IContainer[] = [];
    for (let c: IContainer | undefined = this.container; c; c = c.Parent) {
      lineage.unshift(c);
    }

    const chain: IChainRegistration[] = [];
    for (const container of lineage) {
      for (const type of container.Registry.getTypes(service, false) ?? []) {
        const name = isFactory(type) ? null : getTypeName(type);
        const replaced = name === null ? -1 : chain.findIndex((e) => !isFactory(e.type) && getTypeName(e.type) === name);

        if (replaced === -1) {
          chain.push({ type, container });
        } else {
          chain[replaced] = { type, container };
        }
      }
    }

    return chain;
  }

  public hasRegistered<T>(service: TypedArray<T> | Class<T> | string, parent = true): boolean {
    if (this.registry.has(getTypeName(service))) {
      return true;
    } else if (parent && this.container.Parent) {
      return this.container.Parent.hasRegistered(service, parent);
    }

    return false;
  }
}

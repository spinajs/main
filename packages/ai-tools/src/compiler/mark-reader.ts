import { isFunctionOf, literalValue, propertyInitializer, resolveAlias, ts, unwrapExpression, valueSymbolAt } from '@spinajs/compiler-api';
import type { PluginContext } from '@spinajs/compiler-api';
import type { AiToolAccessEntry, AiToolEntry, AiToolResource } from '@spinajs/manifest';
import { asString, isPlainObject, isStringArray, omitUndefined, toArray } from '@spinajs/util';
// Not from the package entry: that would load the marks, and with them `@spinajs/di`, into every build.
import { AI_TOOL_DEFAULTS } from '../options.js';

export const AI_TOOLS = '@spinajs/ai-tools';

const EFFECTS: ReadonlyArray<AiToolEntry['effect']> = ['read', 'write'];
const ORIGINS: ReadonlyArray<AiToolEntry['origin']> = ['trusted', 'untrusted'];

/** What the options of a mark give its entry. `effect` is absent when the mark leaves it to its target. */
type MarkFacts = Pick<AiToolEntry, 'name' | 'origin' | 'access' | 'inputSchema' | 'outputSchema' | 'description' | 'title'> & { effect?: AiToolEntry['effect'] };

const oneOf =
  <T extends string>(allowed: readonly T[]) =>
  (value: unknown): T | undefined =>
    allowed.find((item) => item === value);

/** One permission, or a list of them that is not empty. */
function permissionsOf(value: unknown): string[] | undefined {
  const list = toArray(value);
  return isStringArray(list) && list.length > 0 ? list : undefined;
}

/** `fromArg(arg, type)` stands for `{ from: 'arg', arg, type }`; a fixed resource is `{ type, id }`. */
function resourceOf(value: unknown): AiToolResource | undefined {
  if (!isPlainObject(value)) return undefined;
  const { type, arg, id } = value;
  if (typeof type !== 'string') return undefined;
  if (typeof arg === 'string') return { type, arg };
  return typeof id === 'string' ? { type, id } : undefined;
}

/** The class declaration an expression names, through an import. */
export function classNamed(expr: ts.Expression | undefined, checker: ts.TypeChecker): ts.ClassDeclaration | undefined {
  const name = expr === undefined ? undefined : unwrapExpression(expr);
  if (name === undefined || !ts.isIdentifier(name)) return undefined;
  return resolveAlias(checker, valueSymbolAt(checker, name))?.declarations?.find(ts.isClassDeclaration);
}

/** Reads the options of one mark. What it cannot read is an `AIT100` error, and the mark then gets no entry. */
export class MarkReader {
  private refused = false;

  constructor(
    private readonly mark: ts.Node,
    private readonly ctx: PluginContext,
  ) {}

  /** What the options give the entry, or `undefined` when the mark was refused. */
  public read(options: ts.Expression | undefined): MarkFacts | undefined {
    const object = this.literal(options, this.mark, 'its options');
    if (object === undefined) return undefined;
    const name = this.option(object, 'name', asString, 'a string');
    if (name === undefined) return undefined;
    const facts: MarkFacts = {
      name,
      origin: this.option(object, 'origin', oneOf(ORIGINS), "'trusted' or 'untrusted'") ?? AI_TOOL_DEFAULTS.origin,
      ...omitUndefined({
        effect: this.option(object, 'effect', oneOf(EFFECTS), "'read' or 'write'"),
        access: this.access(propertyInitializer(object, 'access')),
        inputSchema: this.schema(propertyInitializer(object, 'input'), 'input', name),
        outputSchema: this.schema(propertyInitializer(object, 'output'), 'output', name),
        description: this.option(object, 'description', asString, 'a string'),
        title: this.option(object, 'title', asString, 'a string'),
      }),
    };
    return this.refused ? undefined : facts;
  }

  /** The object literal `expr` is. A member written in another way than `name: value` is refused: `propertyInitializer` would not see it. */
  private literal(expr: ts.Expression | undefined, at: ts.Node, subject: string): ts.ObjectLiteralExpression | undefined {
    const object = expr === undefined ? undefined : unwrapExpression(expr);
    if (object === undefined || !ts.isObjectLiteralExpression(object)) return this.refuse(at, `${subject} must be an object literal at the mark`);
    for (const member of object.properties) {
      // The body of a function tool is often a method, and the manifest holds nothing of it.
      if (ts.isPropertyAssignment(member) || member.name?.getText() === 'run') continue;
      this.refuse(member, `the member '${member.getText()}' must be written as name: value`);
    }
    return object;
  }

  /** The value of `name: expr` in `object` as `accept` takes it; `undefined` when the member is absent, or refused. */
  private option<T>(object: ts.Expression, name: string, accept: (value: unknown) => T | undefined, expected: string): T | undefined {
    const stated = propertyInitializer(object, name);
    if (stated === undefined) return undefined;
    return accept(literalValue(stated, this.ctx)) ?? this.refuse(stated, `${name} must be ${expected}, as a literal or a constant`);
  }

  /** `{ permission, resource?, domain? }` or `{ public: reason }`, written at the mark. */
  private access(stated: ts.Expression | undefined): AiToolAccessEntry | undefined {
    if (stated === undefined) return undefined;
    const access = this.literal(stated, stated, 'access');
    if (access === undefined) return undefined;
    const reason = this.option(access, 'public', asString, 'a string');
    if (reason !== undefined) return { public: reason };
    const permissions = this.option(access, 'permission', permissionsOf, 'a permission or a list of permissions');
    if (permissions === undefined) return undefined;
    const resource = this.resource(propertyInitializer(access, 'resource'));
    const domain = this.option(access, 'domain', asString, 'a string');
    return { permissions, ...omitUndefined({ resource, domain }) };
  }

  private resource(stated: ts.Expression | undefined): AiToolResource | undefined {
    if (stated === undefined) return undefined;
    const call = unwrapExpression(stated);
    const value =
      ts.isCallExpression(call) && isFunctionOf(call.expression, 'fromArg', AI_TOOLS, this.ctx.checker)
        ? { arg: literalValue(call.arguments.at(0), this.ctx), type: literalValue(call.arguments.at(1), this.ctx) }
        : literalValue(stated, this.ctx);
    return resourceOf(value) ?? this.refuse(stated, 'resource must be fromArg(arg, type) or { type, id }, with literal values');
  }

  /** The `$id` of the schema `input` or `output` names: the derived schema of a class, or a JSON Schema literal published under the tool's name. */
  private schema(stated: ts.Expression | undefined, option: 'input' | 'output', tool: string): string | undefined {
    if (stated === undefined) return undefined;
    // Before `literalValue`: it reads the name of a class as a string.
    const cls = classNamed(stated, this.ctx.checker);
    if (cls !== undefined) return this.ctx.typeRef(this.ctx.checker.getTypeAtLocation(cls), stated).schema;
    // `literalValue` leaves out a part it cannot read and notes it; a schema without that part would accept or reject other values.
    let partial = false;
    const info: PluginContext['info'] = (...note) => {
      partial = true;
      this.ctx.info(...note);
    };
    const literal = literalValue(stated, { checker: this.ctx.checker, info });
    if (partial ||!isPlainObject(literal)) return this.refuse(stated, `${option} must be a class or a JSON Schema of literal values`);
    const id = `spinajs/${this.ctx.packageName}/aiTools/${tool}/${option}`;
    this.ctx.publishSchema(id, { ...literal, $id: id });
    return id;
  }

  private refuse(at: ts.Node, problem: string): undefined {
    this.refused = true;
    this.ctx.error('AIT100', `this AI tool mark cannot be read: ${problem}; the tool is left out of the manifest`, at);
    return undefined;
  }
}

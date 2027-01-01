import { declaredDecorator, declaringPackage, isFunctionOf, literalValue, programDeclares, ts } from '@spinajs/compiler-api';
import type { PluginContext } from '@spinajs/compiler-api';
import { routeKey } from '@spinajs/manifest';
import type { AiToolEntry, AiToolTarget, ControllerEntry, RouteEntry } from '@spinajs/manifest';
import { AI_TOOL_DEFAULTS } from '../options.js';
import { AI_TOOLS, MarkReader, classNamed } from './mark-reader.js';

const READ_VERBS = new Set<RouteEntry['method']>(['get', 'head', 'file']);
const NEVER_READ = new Set<RouteEntry['method']>(['put', 'patch', 'delete']);

const routeTarget = (controller: string, route: RouteEntry): AiToolTarget => ({ kind: 'route', controller, handler: route.handler, route: routeKey(route) });

/** The name `export const <name> = defineAiTool(...)` exports the tool under. */
function exportedAs(call: ts.CallExpression): string | undefined {
  const declaration = call.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  const statement = declaration.parent.parent;
  const exported = ts.isVariableStatement(statement) && statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;
  return exported ? declaration.name.text : undefined;
}

/** Reads every AI tool mark in the source of the package that is built into an entry of the section `aiTools`. */
export class AiToolMarks {
  private readonly tools: AiToolEntry[] = [];
  private readonly controllers = new Map<ts.ClassDeclaration, ControllerEntry>();

  constructor(private readonly ctx: PluginContext) {}

  public entries(): AiToolEntry[] {
    if (!programDeclares(this.ctx.program, AI_TOOLS)) return [];
    for (const entry of this.ctx.sections.controllers ?? []) {
      const cls = this.ctx.nodeAt(entry.source, ts.isClassDeclaration);
      if (cls !== undefined) this.controllers.set(cls, entry);
    }
    const visit = (node: ts.Node): void => {
      if (ts.isMethodDeclaration(node)) this.methodMark(node);
      else if (ts.isCallExpression(node)) this.callMark(node);
      ts.forEachChild(node, visit);
    };
    this.ctx.sourceFiles.forEach(visit);
    return this.tools;
  }

  /** A route tool when the method is the handler of a route of its controller, a service tool otherwise. `access` plays no part. */
  private methodMark(method: ts.MethodDeclaration): void {
    const mark = declaredDecorator(method, AI_TOOLS, ['AiTool'], this.ctx);
    const cls = method.parent;
    if (mark === undefined || !ts.isClassDeclaration(cls) || cls.name === undefined) return;
    const member = method.name.getText();
    const route = this.controllers.get(cls)?.routes.find((r) => r.handler === member);
    const target: AiToolTarget = route === undefined ? { kind: 'service', className: cls.name.text, member } : routeTarget(cls.name.text, route);
    this.add(mark.decorator.node, mark.decorator.args.at(0), target, route);
  }

  private callMark(call: ts.CallExpression): void {
    if (isFunctionOf(call.expression, 'aiToolForRoute', AI_TOOLS, this.ctx.checker)) this.routeMark(call);
    else if (isFunctionOf(call.expression, 'defineAiTool', AI_TOOLS, this.ctx.checker)) this.functionMark(call);
  }

  private functionMark(call: ts.CallExpression): void {
    const name = exportedAs(call);
    this.add(call, call.arguments.at(0), name === undefined ? { kind: 'function' } : { kind: 'function', export: name });
  }

  private routeMark(call: ts.CallExpression): void {
    const cls = classNamed(call.arguments.at(0), this.ctx.checker);
    const handler = literalValue(call.arguments.at(1), this.ctx);
    const route = cls === undefined ? undefined : this.controllerOf(cls)?.routes.find((r) => r.handler === handler);
    if (cls?.name === undefined || route === undefined) {
      const named = call.arguments.slice(0, 2).map((arg) => arg.getText()).join(', ');
      this.ctx.error('AIT101', `aiToolForRoute(${named}) names no route the build knows; the tool is left out of the manifest`, call);
      return;
    }
    this.add(call, call.arguments.at(2), routeTarget(cls.name.text, route), route);
  }

  /** The controller entry of a class: of this package by its declaration, of a dependency from the fragment that package ships. */
  private controllerOf(cls: ts.ClassDeclaration): ControllerEntry | undefined {
    const own = this.controllers.get(cls);
    const owner = declaringPackage(cls);
    if (own !== undefined || owner === this.ctx.packageName) return own;
    const fragment = this.ctx.dependencyFragment(owner);
    // A package lists a controller outside its declared dirs under `controllerBases`; an app can still mount it.
    return [...(fragment?.controllers ?? []), ...(fragment?.controllerBases ?? [])].find((c) => c.className === cls.name?.text);
  }

  private add(mark: ts.Node, options: ts.Expression | undefined, target: AiToolTarget, route?: RouteEntry): void {
    const facts = new MarkReader(mark, this.ctx).read(options);
    if (facts === undefined) return;
    const { name, origin, effect: stated, ...rest } = facts;
    if (route !== undefined && stated === 'read' && NEVER_READ.has(route.method)) {
      this.ctx.error('AIT102', `this AI tool is marked effect: 'read' on ${routeKey(route)}; a PUT, PATCH or DELETE route is never a read. Remove the effect or mark it 'write'; the tool is left out of the manifest`, mark);
      return;
    }
    const effect = stated ?? (route !== undefined && READ_VERBS.has(route.method) ? 'read' : AI_TOOL_DEFAULTS.effect);
    this.tools.push({ name, target, effect, origin, ...rest, source: this.ctx.sourceRef(mark) });
  }
}

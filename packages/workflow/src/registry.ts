import { AsyncService, Autoinject, ClassInfo, Container, DI, getTypeName, Injectable, LazyInject, Singleton, token, type Constructor, type IContainer } from '@spinajs/di';
import { normalizeRetry } from '@spinajs/durable';
import { InvalidArgument } from '@spinajs/exceptions';
import { ListFromFiles, SCAN_GLOB } from '@spinajs/reflection';
import { parseDuration } from '@spinajs/util';
import { WorkflowConnection } from './connection.js';
import type { WorkflowContext, WorkflowOptions, WorkflowStatus } from './contract.js';
import { DuplicateWorkflowDefinition, WorkflowNotRegistered } from './errors.js';
import { identifierProblem } from './identifier.js';
import { WORKFLOW_RETRY_DEFAULTS } from './policy.js';
import type { MissingVersion } from './service.js';

export abstract class WorkflowDefinition<TInput = unknown, TResult = unknown> {
  public abstract run(ctx: WorkflowContext<TInput>): Promise<TResult>;
}

interface WorkflowDeclaration {
  name: string;
  options: WorkflowOptions;
}

export interface RegisteredWorkflow {
  name: string;
  version: number;
  options: WorkflowOptions;
  target: Constructor<WorkflowDefinition>;
  timeoutMs: number | null;
}

/** Every class `@Workflow()` declared. */
const DECLARED_WORKFLOWS = token<WorkflowDefinition>('__workflows__');
const DECLARATIONS = Symbol('workflow:declarations');
const MAX_NAME = 128;
// listed rather than NOT IN the terminal ones, so the (Status, WakeAt) index applies
const UNFINISHED: WorkflowStatus[] = ['running', 'sleeping', 'waiting', 'compensating'];

const declarationsOf = (target: object): WorkflowDeclaration[] => (Reflect.getOwnMetadata(DECLARATIONS, target) ?? []) as WorkflowDeclaration[];

/** Declares a workflow class under `name` and `options.version`. A class may be declared more than once. */
export function Workflow(name: string, options: WorkflowOptions = {}): ClassDecorator {
  return (target) => {
    const workflow = target as unknown as Constructor<WorkflowDefinition>;
    DI.register(workflow).asToken(DECLARED_WORKFLOWS);
    // the container keeps the first of two copies of one class: that one would run for both
    if (!(DI.getRegisteredTypes<unknown>(DECLARED_WORKFLOWS.key) ?? []).includes(workflow)) throw new InvalidArgument(`workflow '${name}': another workflow class is named ${getTypeName(workflow)} too; rename one of them, or load its file once`);
    Reflect.defineMetadata(DECLARATIONS, [...declarationsOf(target), { name, options }], target);
  };
}

function normalize(target: Constructor<WorkflowDefinition>, d: WorkflowDeclaration): RegisteredWorkflow {
  const problem = identifierProblem(d.name, MAX_NAME);
  if (problem) throw new InvalidArgument(`workflow name ${problem}, got ${JSON.stringify(d.name.slice(0, 40))}`);
  const version = d.options.version ?? 1;
  if (!Number.isInteger(version) || version < 1) {
    throw new InvalidArgument(`workflow '${d.name}': version must be an integer >= 1, got ${version}`);
  }
  if (d.options.retry) normalizeRetry(d.options.retry, WORKFLOW_RETRY_DEFAULTS, `workflow '${d.name}'`);
  const timeoutMs = d.options.timeout === undefined ? null : Math.ceil(parseDuration(d.options.timeout, `workflow '${d.name}' timeout`));
  return { name: d.name, version, options: d.options, target, timeoutMs };
}

@Singleton()
@Injectable()
export class WorkflowRegistry extends AsyncService {
  @Autoinject(Container)
  protected Container: IContainer;

  @ListFromFiles(SCAN_GLOB, 'system.dirs.workflows')
  protected WorkflowFiles: Promise<ClassInfo<unknown>[]>;

  /** Lazy: listing the registered classes needs no database. */
  @LazyInject(WorkflowConnection)
  protected Connection: Promise<WorkflowConnection>;

  protected byKey = new Map<string, RegisteredWorkflow>();

  public async resolve(): Promise<void> {
    // From the files too: DI.restore() drops a registration made on import, and a file is imported once.
    const files = (await this.WorkflowFiles).map((f): unknown => f.type);
    const declared = this.Container.getRegisteredTypes<unknown>(DECLARED_WORKFLOWS.key) ?? [];
    const byKey = new Map<string, RegisteredWorkflow>();
    for (const target of new Set([...declared, ...files]) as Set<Constructor<WorkflowDefinition>>) {
      for (const d of declarationsOf(target)) {
        const w = normalize(target, d);
        const key = `${w.name}@${w.version}`;
        const existing = byKey.get(key);
        if (existing && existing.target !== target) throw new DuplicateWorkflowDefinition(w.name, w.version, existing.target.name, target.name);
        byKey.set(key, w);
      }
    }
    this.byKey = byKey;
    await super.resolve();
  }

  public all(): RegisteredWorkflow[] {
    return [...this.byKey.values()];
  }

  public find(name: string, version: number): RegisteredWorkflow | undefined {
    return this.byKey.get(`${name}@${version}`);
  }

  /** Unfinished instances whose workflow version no registered class provides; the engine never touches them. */
  public async missing(): Promise<MissingVersion[]> {
    // count() first: it clears the selected columns
    const rows = (await (await this.Connection).root
      .select()
      .from('__workflow')
      .count('Id', 'n')
      .select('Workflow')
      .select('Version')
      .whereIn('Status', UNFINISHED)
      .groupBy('Workflow')
      .groupBy('Version')) as Array<{ Workflow: string; Version: number | string; n: number | string }>;
    return rows
      .map((r) => ({ workflow: r.Workflow, version: Number(r.Version), instances: Number(r.n) }))
      .filter((m) => !this.find(m.workflow, m.version))
      .sort((a, b) => a.workflow.localeCompare(b.workflow) || a.version - b.version);
  }

  public latest(name: string): RegisteredWorkflow | undefined {
    let best: RegisteredWorkflow | undefined;
    for (const w of this.byKey.values()) if (w.name === name && (!best || w.version > best.version)) best = w;
    return best;
  }

  public forClass(target: Constructor<unknown>): RegisteredWorkflow | undefined {
    for (const w of this.byKey.values()) if (w.target === target) return w;
    return undefined;
  }

  public resolveForStart(workflow: string | Constructor<unknown>, version?: number): RegisteredWorkflow {
    if (typeof workflow !== 'string') {
      const own = this.forClass(workflow);
      if (!own) throw new WorkflowNotRegistered(workflow.name);
      return own;
    }
    const found = version === undefined ? this.latest(workflow) : this.find(workflow, version);
    if (!found) throw new WorkflowNotRegistered(workflow, version);
    return found;
  }
}

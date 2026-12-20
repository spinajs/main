import { InvalidArgument } from '@spinajs/exceptions';
import { RelationType, extractModelDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, IRelationDescriptor, ModelBaseClass } from '@spinajs/orm';

export interface GraphModel {
  readonly id: string;
  readonly table: string;
  /** '' when the model has no primary key or a composite one: its rows have no single key to write by. */
  readonly pk: string;
  readonly connection: string | undefined;
}

/** `from.column` holds a key of `to.toColumn`: an edge always points from the referencing table to the referenced one. */
export interface GraphEdge {
  readonly from: string;
  readonly column: string;
  readonly to: string;
  readonly toColumn: string;
  /** undefined: the table info was not loaded. */
  readonly nullable: boolean | undefined;
  /** The junction model of the many-to-many relation the edge was read from. */
  readonly via?: string;
}

export interface RelationGraph {
  readonly models: ReadonlyMap<string, GraphModel>;
  readonly edges: readonly GraphEdge[];
}

type Nodes = Map<string, GraphModel>;

function descriptorOf(model: unknown, nodes: Nodes, at: string): IModelDescriptor {
  const d = extractModelDescriptor(model);
  if (!d) throw new InvalidArgument(`graphFromOrm: ${at} is no model; read the graph once the ORM has loaded its models`);
  nodes.set(d.Name, { id: d.Name, table: d.TableName, pk: d.PrimaryKey.length === 1 ? d.PrimaryKey[0] : '', connection: d.Connection || undefined });
  return d;
}

function edge(from: IModelDescriptor, column: string, to: IModelDescriptor, toColumn: string, via?: string): GraphEdge {
  const c = from.Columns.find((x) => x.Name === column);
  // As in the registry: only a column the database described has a known Nullable.
  const nullable = c?.NativeType ? c.Nullable : undefined;
  return { from: from.Name, column, to: to.Name, toColumn, nullable, ...(via === undefined ? {} : { via }) };
}

function edgesOf(source: IModelDescriptor, r: IRelationDescriptor, nodes: Nodes): GraphEdge[] {
  if (r.Type !== RelationType.One && r.Type !== RelationType.Many && r.Type !== RelationType.ManyToMany) return [];
  const at = `relation ${source.Name}.${r.Name}`;
  const target = descriptorOf(r.TargetModel, nodes, at);
  if (r.Type === RelationType.One) return [edge(source, r.ForeignKey, target, r.PrimaryKey)];
  if (r.Type === RelationType.Many) return [edge(target, r.ForeignKey, source, r.PrimaryKey)];
  const junction = descriptorOf(r.JunctionModel, nodes, `junction of ${at}`);
  return [edge(junction, r.JunctionModelSourceModelFKey_Name ?? '', source, r.PrimaryKey, junction.Name), edge(junction, r.JunctionModelTargetModelFKey_Name ?? '', target, r.ForeignKey, junction.Name)];
}

/** Code-point order: `localeCompare` depends on the host locale, and a plan must not. */
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const keyOf = (e: GraphEdge): string => `${e.from}.${e.column}>${e.to}.${e.toColumn}`;

/** One edge per key, sorted: a key declared from both sides is one edge, and a direct relation wins over a junction's. */
export function uniqueEdges(found: Iterable<GraphEdge>): GraphEdge[] {
  const edges = new Map<string, GraphEdge>();
  for (const e of found) {
    const known = edges.get(keyOf(e));
    if (!known || (known.via !== undefined && e.via === undefined)) edges.set(keyOf(e), e);
  }
  return [...edges.values()].sort((a, b) => byText(keyOf(a), keyOf(b)));
}

/** The relation graph of `models` and of every model their relations name, from `IModelDescriptor.Relations`. */
export function graphFromOrm(models: readonly ModelBaseClass[]): RelationGraph {
  const nodes: Nodes = new Map();
  const edges: GraphEdge[] = [];
  for (const model of models) {
    const d = descriptorOf(model, nodes, String(model.name));
    for (const r of d.Relations.values()) edges.push(...edgesOf(d, r, nodes));
  }
  return { models: nodes, edges: uniqueEdges(edges) };
}

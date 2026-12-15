import type { Manifest, ModelEntry, PersonalDataEntry } from './types.js';

export interface DataMapColumn { readonly column: string; readonly category: string; readonly retention?: string; readonly purpose?: string }
export interface DataMapModel {
  readonly model: string;
  readonly table: string;
  readonly connection?: string;
  readonly erase: 'blank' | 'delete';
  readonly columns: readonly DataMapColumn[];
  readonly accessResource?: string;
  readonly tenant?: boolean;
  readonly retention?: string;
  readonly purpose?: string;
}
export interface DataMap { readonly subjects: readonly { readonly model: string; readonly type: string }[]; readonly models: readonly DataMapModel[]; readonly manifestHash: string }

/** What the build could not read as a literal, as `manifest:diff` prints it. */
const UNREAD = '?';

interface Declared {
  subject?: PersonalDataEntry;
  model?: PersonalDataEntry;
  columns: Map<string, PersonalDataEntry>;
}

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Dependencies come before the app in a merged manifest, so a later declaration of the same key wins, as at run time. */
function declaredByModel(entries: readonly PersonalDataEntry[]): Map<string, Declared> {
  const out = new Map<string, Declared>();
  for (const entry of entries) {
    const declared = out.get(entry.model) ?? { columns: new Map<string, PersonalDataEntry>() };
    if (entry.column !== undefined) declared.columns.set(entry.column, entry);
    else if (entry.subject) declared.subject = entry;
    else declared.model = entry;
    out.set(entry.model, declared);
  }
  return out;
}

function columnOf(column: string, entry: PersonalDataEntry): DataMapColumn {
  return {
    column,
    category: entry.category ?? UNREAD,
    ...(entry.retention !== undefined ? { retention: entry.retention } : {}),
    ...(entry.purpose !== undefined ? { purpose: entry.purpose } : {}),
  };
}

function modelOf(id: string, declared: Declared, entry: ModelEntry | undefined): DataMapModel {
  const columns = [...declared.columns].map(([column, c]) => columnOf(column, c)).sort((a, b) => compareCodeUnits(a.column, b.column));
  const model = declared.model;
  return {
    model: id,
    table: entry?.tableName ?? '',
    ...(entry?.connection !== undefined ? { connection: entry.connection } : {}),
    erase: model?.erase ?? 'blank',
    columns,
    ...(entry?.accessResource !== undefined ? { accessResource: entry.accessResource } : {}),
    ...(entry?.tenant !== undefined ? { tenant: true } : {}),
    ...(model?.retention !== undefined ? { retention: model.retention } : {}),
    ...(model?.purpose !== undefined ? { purpose: model.purpose } : {}),
  };
}

/**
 * The personal data of an application from its manifest's `personalData` section: the data subjects, and every model with
 * a personal column or a model-level declaration, sorted by model id. A model the manifest does not list has an empty `table`.
 */
export function dataMap(manifest: Manifest): DataMap {
  const declared = declaredByModel(manifest.personalData ?? []);
  const models = new Map(manifest.models.map((m) => [m.id, m]));
  const ids = [...declared.keys()].sort(compareCodeUnits);
  return {
    subjects: ids.flatMap((id) => {
      const subject = declared.get(id)?.subject;
      return subject ? [{ model: id, type: subject.subjectType ?? models.get(id)?.tableName ?? id }] : [];
    }),
    models: ids.flatMap((id) => {
      const d = declared.get(id);
      return d && (d.model || d.columns.size > 0) ? [modelOf(id, d, models.get(id))] : [];
    }),
    manifestHash: manifest.hash,
  };
}

/** A table cell: a pipe or a line break in free text would end the cell or the row. */
const cell = (text: string | undefined): string => (text ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function factsOf(model: DataMapModel): string[] {
  return [
    `Table: \`${model.table}\``,
    ...(model.connection !== undefined ? [`Connection: \`${model.connection}\``] : []),
    `Erasure: ${model.erase}`,
    ...(model.retention !== undefined ? [`Retention: ${model.retention}`] : []),
    ...(model.purpose !== undefined ? [`Purpose: ${cell(model.purpose)}`] : []),
    ...(model.accessResource !== undefined ? [`Access resource: \`${model.accessResource}\``] : []),
    ...(model.tenant ? ['Tenant model'] : []),
  ];
}

/** The data map as Markdown: the data subjects, then one section with a column table per model. */
export function dataMapMarkdown(map: DataMap): string {
  const lines = ['# Personal data map', '', `Manifest \`${map.manifestHash}\`.`, ''];
  if (map.subjects.length === 0 && map.models.length === 0) return [...lines, 'No personal data is declared.', ''].join('\n');
  lines.push('## Data subjects', '');
  if (map.subjects.length === 0) lines.push('None declared.', '');
  else lines.push('| Model | Type |', '| --- | --- |', ...map.subjects.map((s) => `| ${cell(s.model)} | ${cell(s.type)} |`), '');
  for (const model of map.models) {
    lines.push(`## ${model.model}`, '', ...factsOf(model).map((fact) => `- ${fact}`), '');
    if (model.columns.length === 0) continue;
    lines.push('| Column | Category | Retention | Purpose |', '| --- | --- | --- | --- |');
    lines.push(...model.columns.map((c) => `| ${cell(c.column)} | ${cell(c.category)} | ${cell(c.retention)} | ${cell(c.purpose)} |`), '');
  }
  return lines.join('\n');
}

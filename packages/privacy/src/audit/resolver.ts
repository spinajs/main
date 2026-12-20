import { DataSubjectResolver } from '@spinajs/audit';
import type { AuditInput } from '@spinajs/audit';
import { DI, Injectable } from '@spinajs/di';

import { graphFromOrm } from '../graph.js';
import { PersonalDataRegistry, dataSubjectKey } from '../registry.js';

interface SubjectKey {
  readonly column: string;
  readonly type: string;
}

interface SubjectIndex {
  readonly registry: PersonalDataRegistry;
  /** Table of a `@DataSubject` model to its data-subject type. */
  readonly subjects: ReadonlyMap<string, string>;
  /** Table of a personal model to its columns that hold a subject's primary key. */
  readonly keys: ReadonlyMap<string, readonly SubjectKey[]>;
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);

function indexOf(registry: PersonalDataRegistry): SubjectIndex {
  const subjects = registry.subjects();
  // A key declared on either side is an edge: from the personal model's relations or from the subject's.
  const graph = graphFromOrm([...registry.personalModels().map((p) => p.model), ...subjects.map((s) => s.model)]);
  const keys = new Map<string, SubjectKey[]>();
  for (const personal of registry.personalModels()) {
    const own = graph.edges.flatMap((e) => {
      const subject = e.from === personal.id ? subjects.find((s) => s.id === e.to && s.pk === e.toColumn) : undefined;
      return subject ? [{ column: e.column, type: subject.type }] : [];
    });
    if (own.length > 0) keys.set(personal.table, own);
  }
  return { registry, subjects: new Map(subjects.map((s) => [s.table, s.type])), keys };
}

function keyIn(data: unknown, column: string): string | number | undefined {
  const value: unknown = isRecord(data) ? Reflect.get(data, column) : undefined;
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
}

/**
 * `orders` with after/before `{ UserId: 42 }` gives `'users:42'`: the subject row itself, or a row of a personal model one hop
 * from it, whose key column names the subject. Subject types are table names, as the history trail names its subjects.
 */
@Injectable(DataSubjectResolver)
export class PersonalDataSubjectResolver extends DataSubjectResolver {
  private index: SubjectIndex | undefined;

  protected subjectIndex(): SubjectIndex | undefined {
    const registry = DI.get(PersonalDataRegistry);
    if (!registry?.Resolved) return undefined;
    if (this.index?.registry !== registry) this.index = indexOf(registry);
    return this.index;
  }

  public of(input: AuditInput): string | undefined {
    const subject = input.subject;
    if (!subject) return undefined;
    const index = this.subjectIndex();
    if (!index) return undefined;
    const type = index.subjects.get(subject.type);
    if (type !== undefined) return dataSubjectKey(type, subject.id);
    for (const key of index.keys.get(subject.type) ?? []) {
      // `after` is the row as written; a delete has only `before`.
      const id = keyIn(input.data?.after, key.column) ?? keyIn(input.data?.before, key.column);
      if (id !== undefined) return dataSubjectKey(key.type, id);
    }
    return undefined;
  }
}

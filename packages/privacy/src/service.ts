import { Config } from '@spinajs/configuration';
import { DI, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Log } from '@spinajs/log-common';
import { Orm, captureReadScope } from '@spinajs/orm';

import { erase, refusals } from './erase.js';
import type { EraseOptions } from './erase.js';
import { contributions, exportedRows, subjectRows } from './export.js';
import type { SubjectExport, SubjectRef } from './export.js';
import { graphFromOrm } from './graph.js';
import type { RelationGraph } from './graph.js';
import { tellPrivacyListeners } from './listener.js';
import { cascadePlan } from './plan.js';
import type { ErasureReport } from './listener.js';
import type { ErasurePlan, PersonalModels } from './plan.js';
import { PersonalDataRegistry, dataSubjectKey } from './registry.js';
import { ModelRows } from './rows.js';

/**
 * Export and erasure of a data subject's rows. A privileged operation: it reads through the capture read scope, past
 * the authorization filters of the ORM, so expose it only behind an access check of your own.
 */
export abstract class PrivacyService {
  public abstract plan(subjectType: string): ErasurePlan;
  public abstract export(subject: SubjectRef): Promise<SubjectExport>;
  public abstract erase(subject: SubjectRef, options?: EraseOptions): Promise<ErasureReport>;
}

export function personalModelsOf(registry: PersonalDataRegistry): PersonalModels {
  return {
    subjects: new Set(registry.subjects().map((s) => s.id)),
    personal: new Map(registry.personalModels().map((p) => [p.id, { erase: p.erase, columns: p.columns.map((c) => c.column) }])),
  };
}

@Singleton()
@Injectable(PrivacyService)
export class DefaultPrivacyService extends PrivacyService {
  @Config('privacy.erase.chunk', { defaultValue: 500 })
  protected chunk: number;

  private logger: Log | undefined;

  protected get log(): Log {
    return (this.logger ??= DI.resolve(Log, ['privacy']));
  }

  protected planned(subjectType: string): { readonly plan: ErasurePlan; readonly graph: RelationGraph; readonly registry: PersonalDataRegistry; readonly rows: ModelRows } {
    const registry = DI.get(PersonalDataRegistry);
    const orm = DI.get(Orm);
    if (!registry || !orm) throw new InvalidOperation('privacy: the ORM and PersonalDataRegistry are not resolved yet; resolve PersonalDataRegistry once at boot');
    const subject = registry.subject(subjectType);
    const rows = new ModelRows(orm, this.chunk);
    const graph = graphFromOrm(rows.models());
    return { plan: cascadePlan(graph, subject.id, personalModelsOf(registry)), graph, registry, rows };
  }

  public plan(subjectType: string): ErasurePlan {
    return this.planned(subjectType).plan;
  }

  public async export(subject: SubjectRef): Promise<SubjectExport> {
    await DI.resolve(PersonalDataRegistry);
    const { plan, graph, registry, rows } = this.planned(subject.type);
    const models = await captureReadScope().run(async () => exportedRows(rows, registry, plan, await subjectRows(rows, graph, plan, subject.id)));
    const key = dataSubjectKey(registry.subject(subject.type).type, subject.id);
    const extra = await contributions(key);
    await tellPrivacyListeners({ type: 'exported', subject: key, rows: Object.values(models).reduce((n, list) => n + list.length, 0) }, this.log);
    return { subject: key, generatedAt: new Date().toISOString(), models, extra };
  }

  public async erase(subject: SubjectRef, options: EraseOptions = {}): Promise<ErasureReport> {
    await DI.resolve(PersonalDataRegistry);
    const { plan, graph, registry, rows } = this.planned(subject.type);
    const key = dataSubjectKey(registry.subject(subject.type).type, subject.id);
    const erasure = { rows, registry, graph, plan, subject: key, key: subject.id, log: this.log };
    await refusals(erasure, options);
    return erase(erasure);
  }
}

export function privacy(container: IContainer = DI.RootContainer): PrivacyService {
  return container.resolve(PrivacyService);
}

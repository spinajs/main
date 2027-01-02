import { cfg } from '@spinajs/configuration';
import type { IQueryMiddleware, ModelBase } from '@spinajs/orm';
import type { Permission } from '@spinajs/authz';

export const accessColumn = (i: number): string => `__authz_access_${i}`;

export function accessField(): string {
  return cfg<string>('authz.orm.accessField');
}

function attach(model: ModelBase, field: string, access: Readonly<Record<string, boolean>>): void {
  Object.assign(model, { [field]: access });
  model._alsoOutput = [...(model._alsoOutput ?? []), field];
}

/** Moves the `__authz_access_<i>` columns of each raw row onto the hydrated model as `{ [permission]: boolean }`. */
export class AccessFieldMiddleware implements IQueryMiddleware {
  private readonly answers: (Readonly<Record<string, boolean>> | undefined)[] = [];

  constructor(private readonly permissions: readonly Permission[], private readonly field: string) {}

  // A clone shares this instance with the builder it came from and its run adds another one: whichever
  // instance reads the columns first answers the rows, the other attaches nothing. Holding the answers
  // between hooks is safe because afterQuery and afterHydration run in one synchronous stretch of `_run`.
  afterQuery(data: unknown[]): unknown[] {
    this.answers.length = 0;
    if (!Array.isArray(data)) return data;
    for (const raw of data as Record<string, unknown>[]) {
      if (raw === null || typeof raw !== 'object' || !(accessColumn(0) in raw)) {
        this.answers.push(undefined);
        continue;
      }
      const access: Record<string, boolean> = {};
      this.permissions.forEach((p, i) => {
        access[p] = raw[accessColumn(i)] === true;
        delete raw[accessColumn(i)];
      });
      this.answers.push(Object.freeze(access));
    }
    return data;
  }

  async afterHydration(models: ModelBase[]): Promise<void> {
    models.forEach((m, i) => {
      const access = this.answers[i];
      if (access !== undefined) attach(m, this.field, access);
    });
  }
}

import { HasMany, ModelBase, Primary, Relation } from '@spinajs/orm';
import type { ModelBaseClass, TableQueryBuilder } from '@spinajs/orm';

import { DataSubject, PersonalData } from '../../src/index.js';

// No @Model here: mounted through support/db.ts by the audit tests that need them.

/** A personal model whose key into its subject is declared on the subject's side only. */
export class Badge extends ModelBase<Badge> {
  @Primary() public Id: number;
  public ClubId: number;
  @PersonalData({ category: 'identity' }) public Label: string | null;
}

@DataSubject({ type: 'clubs' })
export class Club extends ModelBase<Club> {
  @Primary() public Id: number;
  @HasMany(Badge, { foreignKey: 'ClubId', primaryKey: 'Id' }) public Badges: Relation<Badge, Club>;
}

export const AUDIT_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [Badge, 'badges'],
  [Club, 'clubs'],
]);

export const AUDIT_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  badges: (t) => {
    t.int('ClubId').notNull();
    t.text('Label');
  },
  clubs: () => undefined,
};

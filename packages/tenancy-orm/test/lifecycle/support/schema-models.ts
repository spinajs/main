import { Column, Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { Tenant } from '../../../src/index.js';

/** A row-mode tenant table on the connection that also holds the placed one. */
@Connection('lcp')
@Model('lcp_member')
@Tenant()
export class LcpMember extends ModelBase<LcpMember> {
  @Primary()
  public Id: number;

  @Column({ family: 'text', length: 64 })
  public tenant_id: string;

  public name: string;
}

/** A placed table: one per tenant schema. */
@Connection('lcp')
@Model('lcp_document')
@Tenant({ isolation: 'schema', column: false })
export class LcpDocument extends ModelBase<LcpDocument> {
  @Primary({ generated: 'assigned' })
  public Id: number;

  public title: string;
}

@Migration('lcp')
export class LcpShared_2026_12_01_00_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lcp_member', (t) => {
      t.int('Id').primaryKey().autoIncrement();
      t.string('tenant_id', 64).notNull();
      t.string('name', 64).notNull();
    });
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

@Migration('lcp', { PerPlacement: true })
export class LcpDocuments_2026_12_01_00_00_01 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('lcp_document', (t) => {
      t.int('Id').primaryKey();
      t.string('title', 64).notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('lcp_document');
  }
}

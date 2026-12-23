import { Migration } from '@spinajs/orm';

import { AuditTrailTableMigration } from '../migration.js';

@Migration('default')
export class AuditEvent_2026_11_16_00_00_00 extends AuditTrailTableMigration {}

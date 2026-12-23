import { Migration } from '@spinajs/orm';

import { AuditDataSubjectIndexMigration } from '../data-subject-index.js';

@Migration('default')
export class AuditEventDataSubject_2026_12_15_00_00_00 extends AuditDataSubjectIndexMigration {}

import type { OrmDriver } from '@spinajs/orm';

// A table another migration made on this connection already (the application's own coverage subclass, which
// orm-history's docs ask for; the trail table beside fs_acl) is left alone: creating it again would fail every migrate-up.
export const holdsTable = (connection: OrmDriver, table: string): Promise<boolean> => connection.schema().tableExists(table);

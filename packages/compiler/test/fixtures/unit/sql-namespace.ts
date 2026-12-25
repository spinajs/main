import * as orm from '@spinajs/orm';

const own = { sql: (strings: TemplateStringsArray): string => strings.join('') };

export const users = orm.sql`SELECT Id FROM users`;
export const notOrm = own.sql`SELECT nothing`;

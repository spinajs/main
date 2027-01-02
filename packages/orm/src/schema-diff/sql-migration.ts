import { InvalidOperation } from '@spinajs/exceptions';
import type { ICompilerOutput } from '../interfaces.js';

export interface SqlMigration {
  /** One line on top of the file, without the comment marks: which command wrote it. */
  readonly header: string;
  readonly className: string;
  readonly connection: string;
  readonly up: readonly string[];
  readonly down: readonly string[];
}

/** The SQL of `builder` for a migration file, which has no place for bound values: a statement that keeps one is refused. */
export function statementSql(builder: { toDB(): ICompilerOutput }): string {
  const { expression, bindings } = builder.toDB();
  const kept = bindings?.length ?? 0;
  if (kept > 0) throw new InvalidOperation(`a statement of a migration kept ${kept} bound value(s): ${expression}`);
  if (!expression) throw new InvalidOperation('a statement of a migration compiled to nothing');
  return expression;
}

/** A `@Migration` class that runs finished SQL. `generateMigration()` writes schema builder calls instead. */
export function sqlMigrationSource(migration: SqlMigration): string {
  const list = (statements: readonly string[]): string => statements.map((s) => `  ${JSON.stringify(s)},`).join('\n');
  return [
    `// ${migration.header}`,
    "import { Migration, OrmMigration } from '@spinajs/orm';",
    "import type { OrmDriver } from '@spinajs/orm';",
    '',
    `const UP = [\n${list(migration.up)}\n];`,
    '',
    `const DOWN = [\n${list(migration.down)}\n];`,
    '',
    `@Migration(${JSON.stringify(migration.connection)})`,
    `export class ${migration.className} extends OrmMigration {`,
    '  public async up(connection: OrmDriver): Promise<void> {',
    '    for (const sql of UP) await connection.schema().raw(sql);',
    '  }',
    '',
    '  public async down(connection: OrmDriver): Promise<void> {',
    '    for (const sql of DOWN) await connection.schema().raw(sql);',
    '  }',
    '}',
    '',
  ].join('\n');
}

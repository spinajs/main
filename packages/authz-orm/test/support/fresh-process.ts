import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { expect } from 'chai';

const run = promisify(execFile);

export interface FreshProcess {
  readonly imports: readonly string[];
  /** Statements that run before the configuration is resolved. */
  readonly register?: readonly string[];
  /** Statements that fill `result`; what they throw becomes `result.error`. */
  readonly body: readonly string[];
  /** A migrate-up run in a container of its own creates the tables first, as a deploy step does. */
  readonly migrate: boolean;
}

/** Answers `result` of a process that never resolved an Orm, as the cli is; it imports the built package (`npm run build` first). */
export async function freshProcess({ imports, register = [], body, migrate }: FreshProcess): Promise<Record<string, unknown>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spinajs-authz-orm-'));
  const script = [
    "import { DI } from '@spinajs/di';",
    "import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';",
    "import '@spinajs/log';",
    "import { Orm } from '@spinajs/orm';",
    "import { migrateTestDatabase } from '@spinajs/orm/testing';",
    "import { SqliteOrmDriver } from '@spinajs/orm-sqlite';",
    ...imports,
    'class Config extends FrameworkConfiguration {',
    // The test is written against no package config; the file sources would load every installed @spinajs package's.
    '  loadSources() { this.Sources = []; }',
    '  onLoad() {',
    "    return { db: { DefaultConnection: 'cli', Connections: [{ Name: 'cli', Driver: 'orm-driver-sqlite', Filename: process.env.AUTHZ_ORM_DB }], Aliases: { authz: 'default', 'authz-audit': 'default' } } };",
    '  }',
    '}',
    'DI.register(Config).as(Configuration);',
    "DI.register(SqliteOrmDriver).as('orm-driver-sqlite');",
    ...register,
    'await DI.resolve(Configuration);',
    ...(migrate ? ['const { orm: tool } = await migrateTestDatabase(DI.child());', 'await tool.dispose();'] : []),
    'const result = {};',
    'try {',
    ...body,
    '} catch (e) {',
    '  result.error = e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e);',
    '}',
    "console.log('RESULT ' + JSON.stringify(result));",
    'process.exit(0);',
  ].join('\n');

  try {
    const env = { ...process.env, AUTHZ_ORM_DB: path.join(dir, 'authz.sqlite') };
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000, env });
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('RESULT '));
    expect(line, stdout).to.be.a('string');
    return JSON.parse(line!.slice('RESULT '.length)) as Record<string, unknown>;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

import 'mocha';
import { expect } from 'chai';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envFrom, fillTokens, scaffold, targetPath } from '../src/scaffold.js';
import { layersOf } from '../src/templates.js';
import { UsageError } from '../src/options.js';
import type { CreateOptions } from '../src/options.js';

const API_FILES = [
  '.env',
  '.env.example',
  '.gitignore',
  '.mocharc.json',
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'package.json',
  'src/app.ts',
  'src/config/fs.ts',
  'src/config/http.ts',
  'src/config/logger.ts',
  'src/config/system.ts',
  'src/controllers/HealthController.ts',
  'src/controllers/TodoController.ts',
  'src/dto/CreateTodoDto.ts',
  'src/env.ts',
  'src/index.ts',
  'test/health.test.ts',
  'test/support/app.ts',
  'test/support/env.ts',
  'test/todos.test.ts',
  'tsconfig.json',
  'tsconfig.test.json',
];

const ORM_SQLITE_FILES = [
  '.env',
  '.env.example',
  '.gitignore',
  '.mocharc.json',
  'AGENTS.md',
  'CLAUDE.md',
  'README.md',
  'package.json',
  'src/app.ts',
  'src/config/cli.ts',
  'src/config/db.ts',
  'src/config/fs.ts',
  'src/config/http.ts',
  'src/config/logger.ts',
  'src/config/migrations.ts',
  'src/config/system.ts',
  'src/controllers/HealthController.ts',
  'src/controllers/TodoController.ts',
  'src/db.ts',
  'src/dto/CreateTodoDto.ts',
  'src/env.ts',
  'src/index.ts',
  'src/migrations/CreateTodos_2026_12_03_00_00_00.ts',
  'src/models/Todo.ts',
  'test/health.test.ts',
  'test/support/app.ts',
  'test/support/database.ts',
  'test/support/env.ts',
  'test/todos.test.ts',
  'tsconfig.json',
  'tsconfig.test.json',
];

describe('scaffold', () => {
  let tmp: string;
  const options = (over: Partial<CreateOptions> = {}): CreateOptions => ({ directory: join(tmp, 'my-app'), template: 'api', db: 'none', pm: 'npm', install: false, git: false, ...over });

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'create-spinajs-test-'));
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('layers the api template on base', () => {
    expect(layersOf('api', 'none')).to.deep.equal(['base', 'api']);
  });

  it('writes the api template', () => {
    const { files } = scaffold(options(), '4.0.0');
    expect(files).to.deep.equal(API_FILES);
    for (const file of files) expect(existsSync(join(tmp, 'my-app', file)), file).to.equal(true);
  });

  it('names the app after the current directory for "."', () => {
    mkdirSync(join(tmp, 'Shop API'));
    const cwd = process.cwd();
    process.chdir(join(tmp, 'Shop API'));
    try {
      scaffold(options({ directory: '.' }), '4.0.0');
    } finally {
      process.chdir(cwd);
    }
    const pkg = JSON.parse(readFileSync(join(tmp, 'Shop API', 'package.json'), 'utf8')) as { name: string };
    expect(pkg.name).to.equal('shop-api');
  });

  it('turns a leading underscore into a dot', () => {
    expect(targetPath('_gitignore')).to.equal('.gitignore');
    expect(targetPath('src/_hidden/a.ts')).to.equal('src/.hidden/a.ts');
    expect(targetPath('src/app.ts')).to.equal('src/app.ts');
  });

  it('fills the package manager commands into the markdown files', () => {
    scaffold(options({ pm: 'pnpm' }), '4.0.0');
    const readme = readFileSync(join(tmp, 'my-app', 'README.md'), 'utf8');
    expect(readme).to.contain('pnpm build');
    expect(readme).to.contain('# my-app');
    expect(readme).to.not.contain('{{');
  });

  it('leaves an unknown token as it is', () => {
    expect(fillTokens('{{name}} {{other}}', { name: 'shop' })).to.equal('shop {{other}}');
  });

  it('fills every empty *_SECRET value of .env', () => {
    expect(envFrom('PORT=3000\nCOOKIE_SECRET=\nAPI_SECRET=kept\n', () => 'r4nd0m')).to.equal('PORT=3000\nCOOKIE_SECRET=r4nd0m\nAPI_SECRET=kept\n');
  });

  it('writes .npmrc for pnpm and .yarnrc.yml for yarn', () => {
    scaffold(options({ directory: join(tmp, 'p'), pm: 'pnpm' }), '4.0.0');
    scaffold(options({ directory: join(tmp, 'y'), pm: 'yarn' }), '4.0.0');
    expect(readFileSync(join(tmp, 'p', '.npmrc'), 'utf8')).to.equal('node-linker=hoisted\n');
    expect(readFileSync(join(tmp, 'y', '.yarnrc.yml'), 'utf8')).to.equal('nodeLinker: node-modules\n');
  });

  it('refuses a directory that is not empty', () => {
    mkdirSync(join(tmp, 'my-app'));
    writeFileSync(join(tmp, 'my-app', 'keep.txt'), 'x');
    expect(() => scaffold(options(), '4.0.0')).to.throw(UsageError, 'is not empty');
  });

  it('writes the api-orm template with SQLite', () => {
    expect(layersOf('api-orm', 'sqlite')).to.deep.equal(['base', 'orm', 'db-sqlite']);
    expect(scaffold(options({ template: 'api-orm', db: 'sqlite' }), '4.0.0').files).to.deep.equal(ORM_SQLITE_FILES);
  });

  it('replaces the in-memory controller with the model-backed one', () => {
    scaffold(options({ template: 'api-orm', db: 'sqlite' }), '4.0.0');
    expect(readFileSync(join(tmp, 'my-app', 'src/controllers/TodoController.ts'), 'utf8')).to.contain("import { Todo } from '../models/Todo.js';");
  });

  it('starts the database first in the README of a PostgreSQL or MySQL app', () => {
    scaffold(options({ directory: join(tmp, 'pg'), template: 'api-orm', db: 'postgres' }), '4.0.0');
    scaffold(options({ directory: join(tmp, 'lite'), template: 'api-orm', db: 'sqlite' }), '4.0.0');
    expect(readFileSync(join(tmp, 'pg', 'README.md'), 'utf8')).to.contain('```sh\ndocker compose up -d\nnpm run build\n');
    const lite = readFileSync(join(tmp, 'lite', 'README.md'), 'utf8');
    expect(lite).to.contain('```sh\nnpm run build\n');
    expect(lite).to.not.contain('docker compose');
  });

  it('adds the migrations folder in a config file of its own and keeps the base system config', () => {
    scaffold(options({ template: 'api-orm', db: 'sqlite' }), '4.0.0');
    const base = readFileSync(new URL('../templates/base/src/config/system.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    expect(readFileSync(join(tmp, 'my-app', 'src/config/system.ts'), 'utf8')).to.equal(base);
    expect(readFileSync(join(tmp, 'my-app', 'src/config/migrations.ts'), 'utf8')).to.contain("migrations: [join(process.cwd(), 'lib', 'migrations')]");
  });

  it('writes commands with the package manager of the app, not npx', () => {
    scaffold(options({ template: 'api-orm', db: 'sqlite', pm: 'pnpm' }), '4.0.0');
    expect(readFileSync(join(tmp, 'my-app', 'README.md'), 'utf8')).to.not.contain('npx');
  });

  it('lets the spinajs commands import the built app, so migrate-up sees the driver, the models and the packages', () => {
    for (const [template, db] of [['api-orm', 'sqlite'], ['api-orm', 'postgres'], ['api-orm', 'mysql'], ['full', 'sqlite']] as const) {
      const dir = join(tmp, `${template}-${db}`);
      const { files } = scaffold(options({ directory: dir, template, db }), '4.0.0');
      expect(files, dir).to.include('src/config/cli.ts');
      expect(readFileSync(join(dir, 'src/config/cli.ts'), 'utf8'), dir).to.contain("imports: [join(process.cwd(), 'lib', 'app.js')]");
      expect(readFileSync(join(dir, 'src/config/db.ts'), 'utf8'), dir).to.not.contain('../db.js');
    }
    expect(scaffold(options({ directory: join(tmp, 'api') }), '4.0.0').files).to.not.include('src/config/cli.ts');
  });

  it('adds docker-compose.yml and the connection values for PostgreSQL', () => {
    const { files } = scaffold(options({ template: 'api-orm', db: 'postgres' }), '4.0.0');
    expect(files).to.include('docker-compose.yml');
    expect(readFileSync(join(tmp, 'my-app', '.env'), 'utf8')).to.equal('PORT=3000\nDB_HOST=127.0.0.1\nDB_PORT=5432\nDB_USER=app\nDB_PASSWORD=app\nDB_NAME=app\n');
  });

  it('adds docker-compose.yml and the connection values for MySQL', () => {
    scaffold(options({ template: 'api-orm', db: 'mysql' }), '4.0.0');
    expect(readFileSync(join(tmp, 'my-app', '.env'), 'utf8')).to.equal('PORT=3000\nDB_HOST=127.0.0.1\nDB_PORT=3306\nDB_USER=app\nDB_PASSWORD=app\nDB_NAME=app\n');
    expect(readFileSync(join(tmp, 'my-app', 'src/db.ts'), 'utf8')).to.equal("import '@spinajs/orm-mysql';\n");
  });

  it('layers full on api-orm and guards the todo routes', () => {
    expect(layersOf('full', 'sqlite')).to.deep.equal(['base', 'orm', 'db-sqlite', 'full']);
    const { files } = scaffold(options({ template: 'full', db: 'sqlite' }), '4.0.0');
    expect(files).to.include.members(['src/config/authn.ts', 'src/config/authz.ts', 'src/config/db-aliases.ts', 'src/schedules/TodosReport.ts']);
    const controller = readFileSync(join(tmp, 'my-app', 'src/controllers/TodoController.ts'), 'utf8');
    expect(controller).to.contain("@Access('todo:list')");
    expect(controller).to.not.contain('@Public');
    expect(readFileSync(join(tmp, 'my-app', 'src/schedules/TodosReport.ts'), 'utf8')).to.contain("@SystemTask('");
    expect(readFileSync(join(tmp, 'my-app', 'src/config/authn.ts'), 'utf8')).to.contain("mail: { delivery: 'inline' }");
  });

  it('adds the schedules folder and the cookie secret in config files of their own and keeps the base ones', () => {
    const { files } = scaffold(options({ template: 'full', db: 'sqlite' }), '4.0.0');
    expect(files).to.include.members(['src/config/schedules.ts', 'src/config/cookie.ts', 'src/config/migrations.ts']);
    for (const file of ['src/config/system.ts', 'src/config/http.ts']) {
      const base = readFileSync(new URL(`../templates/base/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      expect(readFileSync(join(tmp, 'my-app', file), 'utf8'), file).to.equal(base);
    }
    expect(readFileSync(join(tmp, 'my-app', 'src/config/schedules.ts'), 'utf8')).to.contain("schedules: [join(process.cwd(), 'lib', 'schedules')]");
    expect(readFileSync(join(tmp, 'my-app', 'src/config/cookie.ts'), 'utf8')).to.contain('process.env.COOKIE_SECRET');
  });

  it('writes the full README without npx and with the production environment', () => {
    scaffold(options({ template: 'full', db: 'postgres', pm: 'pnpm' }), '4.0.0');
    const readme = readFileSync(join(tmp, 'my-app', 'README.md'), 'utf8');
    expect(readme).to.not.contain('npx');
    expect(readme).to.contain('`DB_PASSWORD`');
    expect(readme).to.contain('`COOKIE_SECRET`');
  });

  it('keeps the sections the templates share word for word in AGENTS.md and README.md', () => {
    const apps = [options(), options({ template: 'api-orm', db: 'sqlite' }), options({ template: 'full', db: 'sqlite' })].map((o) => {
      const directory = join(tmp, o.template);
      scaffold({ ...o, directory }, '4.0.0');
      return directory;
    });
    const section = (dir: string, file: string, heading: string): string => {
      const text = readFileSync(join(dir, file), 'utf8');
      const start = text.indexOf(`\n## ${heading}\n`);
      expect(start, `${dir}/${file}: ## ${heading}`).to.be.greaterThan(-1);
      const end = text.indexOf('\n## ', start + 1);
      return text.slice(start, end < 0 ? undefined : end);
    };
    // The first rule names the access decorator each template uses; the rest must match.
    const withoutAccessNote = (text: string): string => text.replace(/(HTTP002`\)\.)[^\n]*/, '$1');
    const shared: Array<[string, string, (text: string) => string]> = [
      ['AGENTS.md', 'The loop', (text) => text],
      ['AGENTS.md', 'Rules the checks enforce', withoutAccessNote],
      ['AGENTS.md', 'Rules for new code', (text) => text],
      ['AGENTS.md', 'Before you write your own', (text) => text],
      ['README.md', 'Telemetry', (text) => text],
      ['README.md', 'Learn more', (text) => text],
    ];
    for (const [file, heading, normalize] of shared) {
      const [first, ...rest] = apps.map((dir) => normalize(section(dir, file, heading)));
      for (const other of rest) expect(other, `${file} ## ${heading}`).to.equal(first);
    }
  });

  it('disposes the container on shutdown, so the scheduler drains its runs', () => {
    scaffold(options({ template: 'full', db: 'sqlite' }), '4.0.0');
    const entry = readFileSync(join(tmp, 'my-app', 'src/index.ts'), 'utf8');
    expect(entry).to.match(/await server\.stop\(\);\n\s*await DI\.dispose\(\);\n\s*process\.exit\(0\);/);
  });

  it('writes a random cookie secret into .env and none into .env.example', () => {
    scaffold(options({ template: 'full', db: 'sqlite' }), '4.0.0');
    expect(readFileSync(join(tmp, 'my-app', '.env.example'), 'utf8')).to.equal('PORT=3000\nCOOKIE_SECRET=\n');
    expect(readFileSync(join(tmp, 'my-app', '.env'), 'utf8')).to.match(/^PORT=3000\nCOOKIE_SECRET=[A-Za-z0-9_-]{43}\n$/);
  });

  it('lets a MySQL app fetch the key of the server on a loopback host only', async () => {
    scaffold(options({ template: 'api-orm', db: 'mysql' }), '4.0.0');
    const source = readFileSync(join(tmp, 'my-app', 'src/config/db.ts'), 'utf8').replace("import '../env.js';", '');
    const saved = process.env.DB_HOST;
    try {
      for (const [host, allowed] of [['127.0.0.1', true], ['::1', true], ['localhost', true], ['db.internal', false], ['127.0.0.1.example.com', false], [undefined, false]] as const) {
        if (host === undefined) delete process.env.DB_HOST;
        else process.env.DB_HOST = host;
        const url = `data:text/javascript,${encodeURIComponent(`${source}// ${String(host)}`)}`;
        const config = (await import(url)) as { default: { db: { Connections: [{ Options: unknown }] } } };
        expect(config.default.db.Connections[0].Options, String(host)).to.deep.equal({ allowPublicKeyRetrieval: allowed });
      }
    } finally {
      if (saved === undefined) delete process.env.DB_HOST;
      else process.env.DB_HOST = saved;
    }
  });

  for (const db of ['postgres', 'mysql'] as const) {
    it(`takes the ${db} credentials from the environment only, never from a fallback`, () => {
      scaffold(options({ template: 'api-orm', db }), '4.0.0');
      const config = readFileSync(join(tmp, 'my-app', 'src/config/db.ts'), 'utf8');
      for (const key of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) expect(config).to.contain(`process.env.${key},`);
      expect(readFileSync(join(tmp, 'my-app', 'README.md'), 'utf8')).to.contain('`DB_PASSWORD`');
    });
  }
});

import { expect } from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import { DI, IContainer } from '@spinajs/di';
import { Configuration, ConfigurationSource, ConfigVarProtocol, FrameworkConfiguration, IConfigLike } from '@spinajs/configuration';
import { InternalLogger } from '@spinajs/internal-logger';
import { testHost } from '@spinajs/authz-testing';

import { ConfiguratioDbSource, DbConfig } from '../src/index.js';
import { bootDb, DbHandle } from './support/db.js';

const SCHEMAS = [
  {
    $id: 'test-boot-refused-limits',
    $configurationModule: 'bootRefused',
    type: 'object',
    properties: { limit: { type: 'number', maximum: 25 }, title: { type: 'string' } },
  },
  {
    $id: 'test-boot-refused-range',
    $configurationModule: 'bootRange',
    type: 'object',
    properties: { min: { type: 'number' }, max: { type: 'number', minimum: { $data: '1/min' } }, step: { type: 'number', minimum: 1 } },
  },
  {
    $id: 'test-boot-refused-account',
    $configurationModule: 'bootAccount',
    type: 'object',
    properties: {
      user: { type: 'string' },
      password: { type: 'string', not: { pattern: '^[a-zA-Z0-9-]+://' } },
      min: { type: 'number' },
      max: { type: 'number', minimum: { $data: '1/min' } },
    },
    dependencies: { user: ['password'] },
  },
  {
    $id: 'test-boot-refused-late',
    $configurationModule: 'bootLate',
    type: 'object',
    required: ['key'],
    properties: { key: { type: 'string' }, extra: { type: 'number' } },
  },
];

// inserted in this order, so the table returns them in it
const ROWS = [
  { Slug: 'bootRefused.limit', Value: '30', Type: 'number' },
  { Slug: 'bootRefused.title', Value: 'from db', Type: 'string' },
  { Slug: 'bootRange.min', Value: '30', Type: 'number' },
  { Slug: 'bootRange.max', Value: '40', Type: 'number' },
  { Slug: 'bootLate.extra', Value: '5', Type: 'number' },
  { Slug: 'bootUnreadable.list', Value: '{broken', Type: 'json' },
  { Slug: 'bootUnreadable.list', Value: '{broken', Type: 'json', Scope: 'region:eu' },
  { Slug: 'bootFree.anything', Value: '99', Type: 'number' },
];

class FileLikeSource extends ConfigurationSource {
  public get Order() {
    return 0;
  }

  public Load(): Promise<IConfigLike> {
    return Promise.resolve({
      db: { DefaultConnection: 'sqlite', Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite' }] },
      bootRefused: { limit: 20, title: 'from file' },
      bootRange: { min: 10, max: 20 },
      bootAccount: { min: 10, max: 20 },
      bootUnreadable: { list: ['from file'] },
    } as IConfigLike);
  }
}

class BootVaultProtocol extends ConfigVarProtocol {
  public get Protocol() {
    return 'boot-vault://';
  }

  public getVar(path: string): Promise<string> {
    return Promise.resolve(`secret of ${path}`);
  }
}

class BootConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [new FileLikeSource(), this.Container.resolve(ConfiguratioDbSource)];
  }

  protected onLoad(): unknown {
    // a required key that arrives after the sources ran
    return { bootLate: { key: 'from onLoad' } };
  }
}

describe('boot with a stored row the configuration refuses', function () {
  this.timeout(10000);

  let db: DbHandle;
  let child: IContainer;
  let config: Configuration;
  let refusals: { slug: string; scope?: string; violation: string; message: string }[];
  let bootError: Error | undefined;

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));

    await DbConfig.destroy().whereIn(
      'Slug',
      ROWS.map((r) => r.Slug),
    );
    for (const r of ROWS) {
      await DbConfig.insert({ ...r, Group: 'test', Exposed: true });
    }

    child = DI.child();
    for (const s of SCHEMAS) child.register(s).asValue('__configurationSchema__');
    child.register(BootConfiguration).as(Configuration);

    const error = sinon.stub(InternalLogger, 'error');
    try {
      config = await child.resolve(Configuration);
    } catch (e) {
      bootError = e as Error;
    } finally {
      error.restore();
    }

    refusals = error
      .getCalls()
      .filter((c) => c.args[2] === 'configuration-db-source')
      .map((c) => ({ ...(c.args[0] as { slug: string; scope?: string; violation: string }), message: c.args[1] }));
  });

  after(async () => {
    await child?.dispose();
    await db.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  const refusedSlugs = () => refusals.map((r) => r.slug);

  const booted = () => {
    expect(bootError?.message, 'the boot failed').to.be.undefined;
    return config;
  };

  it('boots on the file value, applies the other rows and names the refused row', () => {
    expect(booted().get('bootRefused.limit')).to.equal(20);
    expect(config.get('bootRefused.title')).to.equal('from db');
    expect(config.get('bootFree.anything')).to.equal(99);

    const limit = refusals.filter((r) => r.slug === 'bootRefused.limit');
    expect(limit).to.have.length(1);
    expect(limit[0].message).to.equal('configuration row ${slug} refused: ${violation}');
    expect(limit[0].violation).to.equal('bootRefused.limit must be <= 25');
  });

  it('takes two rows that are valid only together', () => {
    expect(booted().get('bootRange.min')).to.equal(30);
    expect(config.get('bootRange.max')).to.equal(40);
  });

  it('does not refuse a row for a violation the configuration had without it', () => {
    expect(booted().get('bootLate.extra')).to.equal(5);
    expect(config.get('bootLate.key')).to.equal('from onLoad');
    expect(refusedSlugs()).to.not.include('bootLate.extra');
  });

  it('skips a row whose text cannot be read as its type, names it and applies the rows after it', () => {
    expect(booted().get('bootUnreadable.list')).to.deep.equal(['from file']);
    expect(config.get('bootFree.anything')).to.equal(99);

    const unreadable = refusals.filter((r) => r.slug === 'bootUnreadable.list');
    expect(unreadable.map((r) => r.scope)).to.have.members(['shared', 'region:eu']);
    expect(unreadable[0].message).to.equal('configuration row ${slug} (${scope}) cannot be read as ${type}, skipped');
  });

  it('refuses nothing else', () => {
    booted();
    expect(refusedSlugs()).to.have.members(['bootRefused.limit', 'bootUnreadable.list', 'bootUnreadable.list']);
  });
});

describe('boot with stored rows of one section', function () {
  this.timeout(10000);

  let db: DbHandle;
  const children: IContainer[] = [];

  before(async () => {
    await testHost.installHost();
    db = await bootDb((path, value) => testHost.config().set([...path], value));
  });

  afterEach(async () => {
    for (const c of children.splice(0)) await c.dispose();
    await DbConfig.destroy().where('Group', 'test');
  });

  after(async () => {
    await db.dispose();
    testHost.config().reset();
    await testHost.uninstallHost();
  });

  /** Boots over the files of FileLikeSource and the rows, inserted in this order. */
  async function boot(rows: { Slug: string; Value: string; Type: string }[]) {
    for (const r of rows) await DbConfig.insert({ ...r, Group: 'test', Exposed: true });

    const child = DI.child();
    children.push(child);
    for (const s of SCHEMAS) child.register(s).asValue('__configurationSchema__');
    child.register(BootVaultProtocol).as(ConfigVarProtocol);
    child.register(BootConfiguration).as(Configuration);

    const error = sinon.stub(InternalLogger, 'error');
    try {
      const config = await child.resolve(Configuration);
      const refused = error.getCalls().filter((c) => c.args[2] === 'configuration-db-source');
      return { config, refused: refused.map((c) => (c.args[0] as unknown as { slug: string }).slug) };
    } finally {
      error.restore();
    }
  }

  const row = (Slug: string, value: number) => ({ Slug, Value: String(value), Type: 'number' });
  const text = (Slug: string, Value: string) => ({ Slug, Value, Type: 'string' });
  const json = (Slug: string, value: object) => ({ Slug, Value: JSON.stringify(value), Type: 'json' });

  for (const [order, rows] of [
    ['min first', [row('bootRange.min', 30), row('bootRange.max', 40)]],
    ['max first', [row('bootRange.max', 8), row('bootRange.min', 5)]],
  ] as const) {
    it(`takes rows that are valid only together (${order})`, async () => {
      const { config, refused } = await boot([...rows]);

      expect(refused).to.deep.equal([]);
      for (const r of rows) expect(config.get(r.Slug)).to.equal(Number(r.Value));
    });
  }

  it('drops a wrong row that no other row makes valid', async () => {
    const { config, refused } = await boot([row('bootRange.min', 30)]);

    expect(refused).to.deep.equal(['bootRange.min']);
    expect(config.get('bootRange')).to.deep.equal({ min: 10, max: 20 });
  });

  it('checks the rows one by one when a third one of the section is wrong, and then loses such a pair', async () => {
    const { config, refused } = await boot([row('bootRange.min', 30), row('bootRange.max', 40), row('bootRange.step', 0)]);

    expect(refused).to.deep.equal(['bootRange.min', 'bootRange.step']);
    expect(config.get('bootRange')).to.deep.equal({ min: 10, max: 40 });
  });

  it('drops a row on a key below a number, which would replace the number', async () => {
    const { config, refused } = await boot([row('bootRange.step', 5), row('bootRange.step.size', 1)]);

    expect(refused).to.deep.equal(['bootRange.step.size']);
    expect(config.get('bootRange.step')).to.equal(5);
  });

  it('keeps a row of a whole section when a wrong row sits on a key inside it', async () => {
    const { config, refused } = await boot([json('bootRange', { min: 12, max: 18 }), row('bootRange.max', 5)]);

    expect(refused).to.deep.equal(['bootRange.max']);
    expect(config.get('bootRange')).to.deep.equal({ min: 12, max: 18 });
  });

  it('loads a stored reference on a key whose schema refuses the text of one', async () => {
    const { config, refused } = await boot([text('bootAccount.password', 'boot-vault://mail')]);

    expect(refused).to.deep.equal([]);
    expect(config.get('bootAccount.password')).to.equal('secret of mail');
  });

  it('refuses a stored reference whose protocol is not registered', async () => {
    const { config, refused } = await boot([text('bootAccount.password', 'no-such-vault://mail')]);

    expect(refused).to.deep.equal(['bootAccount.password']);
    expect(config.get('bootAccount')).to.deep.equal({ min: 10, max: 20 });
  });

  it('checks the other rows of the section over its stored references', async () => {
    const reference = text('bootAccount.password', 'boot-vault://mail');

    const together = await boot([row('bootAccount.min', 30), text('bootAccount.user', 'mailer'), reference, row('bootAccount.max', 40)]);
    expect(together.refused).to.deep.equal([]);
    expect(together.config.get('bootAccount')).to.deep.equal({ min: 30, max: 40, user: 'mailer', password: 'secret of mail' });

    await DbConfig.destroy().where('Group', 'test');
    const oneByOne = await boot([text('bootAccount.user', 'mailer'), row('bootAccount.min', 30), reference]);
    expect(oneByOne.refused).to.deep.equal(['bootAccount.min']);
    expect(oneByOne.config.get('bootAccount')).to.deep.equal({ min: 10, max: 20, user: 'mailer', password: 'secret of mail' });
  });
});

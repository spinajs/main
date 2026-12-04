import 'mocha';
import { expect } from 'chai';
import '@spinajs/orm-sqlite';
import { DI } from '@spinajs/di';
import { MigrationTransactionMode, MODELS, Orm } from '@spinajs/orm';
import { Intl } from '@spinajs/intl';
import { httpApp, TestConfiguration } from './common.js';
import { BaseController, BasePath, Controllers, Idempotent, Ok, Post, RouteRegistrationException } from '../src/index.js';
// No `import '@spinajs/idempotency'` here, on purpose: run alone, the gate's import() is the first time the package loads, after the Orm resolved.

@BasePath('idem-orm')
class IdemOrmController extends BaseController {
  @Post()
  @Idempotent()
  public create() {
    return new Ok();
  }
}

class IdemOrmConfiguration extends TestConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config.db = {
      DefaultConnection: 'sqlite',
      Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: 'sqlite', Migration: { Table: 'orm_migrations', Transaction: { Mode: MigrationTransactionMode.PerMigration } } }],
    };
    this.Config.idempotency = { store: 'OrmIdempotencyStore', lease: '30s', sweepBatch: 500, sweepEvery: '5m' };
  }
}

describe('@Idempotent on OrmIdempotencyStore without the app-entry import', function () {
  this.timeout(30_000);

  // In the package glob another file has imported @spinajs/idempotency already, and a module loads once per process:
  // its model is taken out of the Orm's model list for this case, as if the package were not loaded yet.
  let unregistered: Array<() => void> = [];
  before(() => {
    for (const model of [...(DI.RootContainer.Registry.getTypes(MODELS.key) ?? [])]) {
      if (typeof model === 'function' && model.name === 'IdempotencyKeyModel') {
        DI.unregister(MODELS.key, model);
        unregistered.push(() => DI.register(model).asToken(MODELS));
      }
    }
  });
  after(() => {
    unregistered.forEach((register) => register());
    unregistered = [];
  });

  it('refuses the route when the Orm resolved before @spinajs/idempotency was imported', async () => {
    // Orm first: it reads its models now, and IdempotencyKeyModel is not among them
    const app = await httpApp({ configuration: IdemOrmConfiguration, register: (c) => c.register(IdemOrmController).as(BaseController), resolve: [Orm, Intl] });
    try {
      const err = await app.resolve(Controllers).then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).to.be.instanceOf(RouteRegistrationException);
      expect((err as Error).message).to.include("import '@spinajs/idempotency'");
    } finally {
      await app.dispose();
    }
  });
});

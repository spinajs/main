import 'mocha';
import { expect } from 'chai';
import _ from 'lodash';
import { ClassInfo, DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Intl } from '@spinajs/intl';
import { Log, MemoryTarget } from '@spinajs/log';
import { testManifest, withManifest } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { TestConfiguration, httpApp, req } from './common.js';
import { BaseController, BasePath, ControllerRegistrationException, ControllerSource, Controllers, Get, HttpServer, MountWhen, Ok } from '../src/index.js';

class FeaturesConfiguration extends TestConfiguration {
  public async load(): Promise<void> {
    await super.load();
    // Only the controllers each case lists: the test controllers directory is not scanned.
    _.set(this.Config, ['system', 'dirs', 'controllers'], []);
    _.set(this.Config, 'features', { reports: false, audit: true, sloppy: 'yes' });
  }
}

const created: string[] = [];
let asked: { container: IContainer; config: Configuration } | undefined;
let conditionCalls = 0;
let offCalls = 0;

abstract class CountedController extends BaseController {
  constructor() {
    super();
    created.push(this.constructor.name);
  }

  @Get()
  public ping() {
    return new Ok({ from: this.constructor.name });
  }
}

@BasePath('mount-plain')
class PlainController extends CountedController {}

@BasePath('mount-reports')
@MountWhen((_c, config) => config.get<boolean>('features.reports', true))
class ReportsController extends CountedController {}

@BasePath('mount-audit')
@MountWhen(async (container, config) => {
  asked = { container, config };
  conditionCalls++;
  await Promise.resolve();
  return config.get<boolean>('features.audit', false);
})
class AuditController extends CountedController {}

// The configuration holds the string 'yes': the condition is typed boolean and returns a string.
@BasePath('mount-sloppy')
@MountWhen((_c, config) => config.get<boolean>('features.sloppy', false))
class SloppyController extends CountedController {}

@BasePath('mount-throwing')
@MountWhen(() => {
  throw new Error('feature store is down');
})
class ThrowingController extends CountedController {}

@BasePath('mount-reports-sub')
class ReportsSubController extends ReportsController {}

// No decorator of its own: the condition is reached only through the prototype chain, and the routes are the parent's.
class ReportsBareController extends ReportsController {}

@BasePath('mount-off')
@MountWhen(() => {
  offCalls++;
  return false;
})
class OffController extends CountedController {}

@BasePath('mount-reports-on')
@MountWhen(() => true)
class ReportsOnController extends ReportsController {}

let listed: Array<Class<BaseController>> = [];

/** Lists the controllers of the running case, as the directory scan lists the ones it finds. */
class ListedSource extends ControllerSource {
  public async getControllers(): Promise<Array<ClassInfo<BaseController>>> {
    return listed.map((type) => Object.assign(new ClassInfo<BaseController>(), { name: type.name, type, file: '<listed>' }));
  }
}

// The directory listing is cached per process and keyed by the manifest: with one of its own this suite reads its empty
// dirs, not what an earlier suite listed.
const ownListing = withManifest(testManifest(), 'off');

function registerListed(container: IContainer): void {
  ownListing(container);
  container.register(ListedSource).as(ControllerSource);
}

const MEMORY = 'MountWhenMemory';

describe('@MountWhen', function () {
  this.timeout(15000);

  let app: TestApp | undefined;

  async function boot(types: Array<Class<BaseController>>, register?: (container: IContainer) => void, beforeControllers?: () => void): Promise<Controllers> {
    listed = types;
    app = await httpApp({
      configuration: FeaturesConfiguration,
      register: (c) => {
        registerListed(c);
        register?.(c);
      },
      resolve: [Intl],
    });
    beforeControllers?.();
    const controllers = await app.resolve(Controllers);
    await (await app.resolve(HttpServer)).start();
    return controllers;
  }

  async function status(path: string): Promise<number> {
    return (await req().get(path).set('Accept', 'application/json')).status;
  }

  beforeEach(() => {
    created.length = 0;
    asked = undefined;
    conditionCalls = 0;
    offCalls = 0;
  });

  afterEach(async () => {
    await app?.dispose();
    app = undefined;
  });

  it('mounts a controller without a condition', async () => {
    await boot([PlainController]);

    expect(await status('mount-plain/ping')).to.eq(200);
  });

  it('never creates, lists or mounts a listed controller whose condition is false, and logs it at info', async () => {
    let http: Log | undefined;
    try {
      // Loggers outlive the app: the memory target goes onto the http logger before Controllers asks the condition.
      const controllers = await boot([PlainController, ReportsController], undefined, () => {
        http = DI.resolve(Log, ['http']);
        http.addTarget({ name: MEMORY, type: 'MemoryTarget' }, { level: 'info' });
      });

      expect(await status('mount-plain/ping')).to.eq(200);
      expect(await status('mount-reports/ping')).to.eq(404);
      expect(created).to.not.include('ReportsController');
      expect((await controllers.Controllers).map((c) => c.name)).to.deep.eq(['PlainController']);
      expect(DI.getRegisteredTypes(BaseController)).to.not.include(ReportsController);
      const messages = (DI.get(MemoryTarget)?.getRecords() ?? []).map((r) => r.Variables.message);
      expect(messages).to.include('Controller ReportsController is not mounted: its @MountWhen condition returned false');
    } finally {
      await http?.removeTarget(MEMORY);
    }
  });

  it('hands the condition the container and the configuration, and awaits it', async () => {
    await boot([AuditController]);

    expect(await status('mount-audit/ping')).to.eq(200);
    expect(asked?.container).to.equal(app?.container);
    expect(asked?.config).to.equal(app?.config);
  });

  it('asks each condition once per boot: the list, resolve() and add() share the decision', async () => {
    const controllers = await boot([AuditController, OffController]);
    await controllers.Controllers;
    // Not registered, so add() gets past its already-mounted check and reads the decision.
    await controllers.add(OffController);

    expect(conditionCalls).to.eq(1);
    expect(offCalls).to.eq(1);
    expect(await status('mount-off/ping')).to.eq(404);
  });

  it('refuses a condition that returns no boolean, failing the boot', async () => {
    listed = [SloppyController];
    app = await httpApp({ configuration: FeaturesConfiguration, register: registerListed, resolve: [Intl] });

    const err = await app.resolve(Controllers).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err).to.be.instanceOf(ControllerRegistrationException);
    expect(err instanceof Error ? err.message : err).to.eq('@MountWhen of controller SloppyController must return a boolean, got string');
  });

  it('fails the boot with the error a condition throws', async () => {
    listed = [ThrowingController];
    app = await httpApp({ configuration: FeaturesConfiguration, register: registerListed, resolve: [Intl] });

    const err = await app.resolve(Controllers).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(err instanceof Error ? err.message : err).to.eq('feature store is down');
  });

  it('applies the parent condition to a subclass and lets the subclass replace it, leaving the parent as it was', async () => {
    await boot([ReportsController, ReportsSubController, ReportsOnController]);

    expect(await status('mount-reports/ping')).to.eq(404);
    expect(await status('mount-reports-sub/ping')).to.eq(404);
    expect(await status('mount-reports-on/ping')).to.eq(200);
  });

  it('applies the parent condition to an undecorated subclass', async () => {
    const controllers = await boot([PlainController, ReportsBareController]);

    expect(await status('mount-reports/ping')).to.eq(404);
    expect(created).to.not.include('ReportsBareController');
    expect((await controllers.Controllers).map((c) => c.name)).to.deep.eq(['PlainController']);
  });

  it('creates but does not mount a controller registered as BaseController directly', async () => {
    await boot([PlainController], (c) => c.register(ReportsController).as(BaseController));

    expect(await status('mount-plain/ping')).to.eq(200);
    expect(await status('mount-reports/ping')).to.eq(404);
    expect(created).to.include('ReportsController');
  });

  it('add() skips a controller whose condition is false', async () => {
    const controllers = await boot([]);
    await controllers.add(ReportsController);

    expect(await status('mount-reports/ping')).to.eq(404);
    expect(created).to.not.include('ReportsController');
    expect(DI.getRegisteredTypes(BaseController)).to.not.include(ReportsController);
  });
});

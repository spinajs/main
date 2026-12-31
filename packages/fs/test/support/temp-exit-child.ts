import '@spinajs/log';
import { tmpdir } from 'node:os';
import { DI, Singleton } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { FsBootstrapper, fsService } from '../../src/index.js';

@Singleton()
class ChildConfiguration extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      fs: {
        defaultProvider: 'backend',
        providers: [
          { service: 'fsNative', name: 'backend', basePath: tmpdir() },
          { service: 'fsTemp', name: 'fs-temp', provider: 'backend', cleanup: true, cleanupInterval: 60 * 60 * 1000, maxFileAge: 60 },
        ],
      },
    };
  }
}

DI.resolve(FsBootstrapper).bootstrap();
DI.register(ChildConfiguration).as(Configuration);
await DI.resolve(Configuration);
await DI.resolve(fsService);

console.log('resolved');

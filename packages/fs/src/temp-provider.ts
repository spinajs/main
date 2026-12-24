import { OptionsSchema } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck, ResolveException } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { IFsTempOptions } from './interfaces.js';
import { FS_TEMP_OPTIONS_SCHEMA } from './schemas/provider-options.js';
import { TempCleanupStrategy } from './temp-cleanup-strategy.js';
import { fsWrapper } from './wrapper-provider.js';

/**
 * Temp filesystem. Use it for creating and storing temporary files and dirs.
 *
 * It is a wrapper over any other registered fs provider - all file operations are
 * delegated to backend fs selected by `provider` option, so temp files can live
 * on local disk, s3, ftp etc. Backend must be a registered fs provider - creation
 * fails otherwise.
 *
 * Old files are automatically deleted by configured TempCleanupStrategy
 * ( default: first level files older than `maxFileAge` seconds ).
 */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema(FS_TEMP_OPTIONS_SCHEMA)
export class fsTemp extends fsWrapper<IFsTempOptions> {
  @Logger('fs')
  protected Logger: Log;

  /**
   * Cleanup policy, selectable via `cleanupStrategy` option.
   * Owns its own schedule ( interval, cron, ... ) via start / stop.
   */
  protected CleanupStrategy: TempCleanupStrategy;

  protected override get Kind(): string {
    return 'Temp filesystem';
  }

  public override async resolve() {
    await super.resolve();

    const strategies = DI.RootContainer.Registry.getTypes(TempCleanupStrategy);
    const strategyName = this.Options.cleanupStrategy;
    const strategyType = strategies.find((x) => x.name === strategyName);

    if (!strategyType) {
      throw new ResolveException(
        `Temp cleanup strategy ${strategyName} not registered, make sure it is imported and registered in DI container`,
      );
    }

    this.CleanupStrategy = await DI.resolve<TempCleanupStrategy>(strategyType);

    if (!this.Options.cleanup) {
      this.Logger.info(
        { fsName: this.Options.name },
        'Cleanup for temporary files system ${fsName} set to false. Check configuration file if you want to automatically clenaup temporary files.',
      );
      return;
    }

    this.Logger.info(
      {
        fsName: this.Options.name,
        backend: this.Options.provider,
        strategy: strategyName,
        interval: this.Options.cleanupInterval,
        cron: this.Options.cleanupCronExpression,
        maxFileAge: this.Options.maxFileAge,
      },
      'Starting cleanup for temporary files system ${fsName}, backend: ${backend}, strategy: ${strategy}, interval: ${interval}, cron: ${cron}, max file age: ${maxFileAge}',
    );

    this.CleanupStrategy.start(this.Provider, this.Options);
  }

  public async dispose(): Promise<void> {
    // backend fs is a separately registered provider - do not dispose it here
    this.CleanupStrategy?.stop();
    await this.CleanupStrategy?.idle();
  }
}

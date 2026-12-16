import { CliCommand, Command } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { DI } from '@spinajs/di';
import { fs, fsService, FILE_PROVIDER_INSTANCES } from '../index.js';

@Command({
  nameAndArgs: 'fs-describe',
  description: 'Lists all registered filesystems and their provider type',
  dependencies: [fsService],
})
export class FsDescribeCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(): Promise<void> {
    const providers = DI.get<Map<string, fs>>(FILE_PROVIDER_INSTANCES);

    if (!providers || providers.size === 0) {
      this.Log.warn('No filesystems registered, check your fs configuration');
      return;
    }

    for (const [name, provider] of providers) {
      this.Log.info(`Filesystem '${name}' ( service: ${provider.constructor.name} )`);
    }
  }
}

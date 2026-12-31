import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { provider } from '../helpers.js';
import { fsService } from '../index.js';

@Command({
  nameAndArgs: 'fs-info',
  description: 'Prints extended file information ( metadata, eg. image / video properties )',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Path to file ( relative to selected fs base dir )')
export class FsInfoCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string): Promise<void> {
    const info = await provider(fsName).metadata(path);
    this.Log.info(`Info for ${path} ( fs: ${fsName} ):`);
    this.Log.info(JSON.stringify(info, null, 2));
  }
}

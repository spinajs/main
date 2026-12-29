import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { stat } from '../helpers.js';
import { fsService } from '../index.js';

@Command({
  nameAndArgs: 'fs-stat',
  description: 'Prints statistics for a file or directory',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Path to stat ( relative to selected fs base dir )')
export class FsStatCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string): Promise<void> {
    const info = await stat(path, fsName);
    this.Log.info(`Stat for ${path} ( fs: ${fsName} ):`);
    this.Log.info(`  type: ${info.IsDirectory ? 'directory' : 'file'}`);
    this.Log.info(`  size: ${info.Size ?? 'n/a'} bytes`);
    this.Log.info(`  created:  ${info.CreationTime?.toISO() ?? 'n/a'}`);
    this.Log.info(`  modified: ${info.ModifiedTime?.toISO() ?? 'n/a'}`);
    this.Log.info(`  accessed: ${info.AccessTime?.toISO() ?? 'n/a'}`);
  }
}

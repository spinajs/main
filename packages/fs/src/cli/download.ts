import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { download } from '../helpers.js';
import { fsService } from '../index.js';

@Command({
  nameAndArgs: 'fs-download',
  description: 'Downloads a file to local storage and prints the local path',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Path to file ( relative to selected fs base dir )')
export class FsDownloadCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string): Promise<void> {
    const local = await download(path, fsName);
    this.Log.success({ path, fsName, local }, 'Downloaded ${path} ( fs: ${fsName} ) -> ${local}');
  }
}

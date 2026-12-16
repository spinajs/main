import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { _rm } from '../fp.js';
import { fsService } from '../index.js';

@Command({
  nameAndArgs: 'fs-rm',
  description: 'Deletes a file or directory ( recursively ) from a filesystem',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Path to remove ( relative to selected fs base dir )')
export class FsRmCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string): Promise<void> {
    try {
      await _rm(path, fsName);
      this.Log.success({ path, fsName }, 'Removed ${path} from filesystem ${fsName}');
    } catch (err) {
      this.Log.error({ error: err, path, fsName }, 'Cannot remove ${path} from ${fsName}');
      process.exitCode = 1;
    }
  }
}

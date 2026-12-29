import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { _mkdir } from '../fp.js';
import { fsService } from '../index.js';

@Command({
  nameAndArgs: 'fs-mkdir',
  description: 'Creates a directory ( recursively ) in a filesystem',
  dependencies: [fsService],
})
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Directory path to create ( relative to selected fs base dir )')
export class FsMkdirCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string): Promise<void> {
    await _mkdir(path, fsName);
    this.Log.success({ path, fsName }, 'Created directory ${path} on filesystem ${fsName}');
  }
}

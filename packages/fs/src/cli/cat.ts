import { CliCommand, Command, Argument, Option } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { read } from '../helpers.js';
import { fsService } from '../index.js';

interface CatOptions {
  encoding: BufferEncoding;
}

@Command({ nameAndArgs: 'fs-cat', description: 'Prints content of a file to the console', dependencies: [fsService] })
@Argument('fs', true, 'Name of filesystem to use')
@Argument('path', true, 'Path to file ( relative to selected fs base dir )')
@Option('-e, --encoding <encoding>', false, 'Encoding used to read the file', 'utf-8')
export class FsCatCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, path: string, options: CatOptions): Promise<void> {
    const content = await read(path, options.encoding, fsName);
    this.Log.info(content.toString());
  }
}

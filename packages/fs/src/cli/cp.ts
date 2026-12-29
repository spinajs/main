import { CliCommand, Command, Argument, Option } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { copy } from '../helpers.js';
import { fsService } from '../index.js';

interface CpOptions {
  dstFs?: string;
}

@Command({
  nameAndArgs: 'fs-cp',
  description: 'Copies a file or directory, optionally between filesystems',
  dependencies: [fsService],
})
@Argument('fs', true, 'Source filesystem name')
@Argument('src', true, 'Source path ( relative to source fs )')
@Argument('dst', true, 'Destination path')
@Option('-d, --dst-fs <dstFs>', false, 'Destination filesystem name ( defaults to source fs )')
export class FsCpCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, src: string, dst: string, options: CpOptions): Promise<void> {
    await copy(src, dst, fsName, options.dstFs);
    this.Log.success(
      { src, fsName, dst, dstFs: options.dstFs ?? fsName },
      'Copied ${src} ( ${fsName} ) -> ${dst} ( ${dstFs} )',
    );
  }
}

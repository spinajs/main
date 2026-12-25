import { CliCommand, Command, Argument, Option } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { provider } from '../helpers.js';
import { fsService } from '../index.js';

interface UnzipOptions {
  dstFs?: string;
}

@Command({ nameAndArgs: 'fs-unzip', description: 'Extracts a zip archive', dependencies: [fsService] })
@Argument('fs', true, 'Filesystem that contains the archive')
@Argument('src', true, 'Path to the zip file ( relative to source fs )')
@Argument('dst', false, 'Destination directory ( relative to destination fs )')
@Option('-d, --dst-fs <dstFs>', false, 'Destination filesystem to extract into ( defaults to source fs )')
export class FsUnzipCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, src: string, dst: string | undefined, options: UnzipOptions): Promise<void> {
    const dstFs = options.dstFs ? provider(options.dstFs) : undefined;
    const out = await provider(fsName).unzip(src, dst, dstFs);

    this.Log.success({ src, out, dstFs: options.dstFs ?? fsName }, 'Extracted ${src} -> ${out} ( fs: ${dstFs} )');
  }
}

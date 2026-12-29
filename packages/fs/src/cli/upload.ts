import { CliCommand, Command, Argument } from '@spinajs/cli';
import { Logger, Log } from '@spinajs/log-common';
import { upload } from '../helpers.js';
import { fsService } from '../index.js';

@Command({ nameAndArgs: 'fs-upload', description: 'Uploads a local file into a filesystem', dependencies: [fsService] })
@Argument('fs', true, 'Destination filesystem name')
@Argument('src', true, 'Local source file ( absolute path )')
@Argument('dst', false, 'Destination path ( defaults to source file name )')
export class FsUploadCommand extends CliCommand {
  @Logger('fs')
  protected Log: Log;

  public async execute(fsName: string, src: string, dst?: string): Promise<void> {
    await upload(src, dst, fsName);
    this.Log.success({ src, dst: dst ?? '( basename )', fsName }, 'Uploaded ${src} -> ${dst} ( fs: ${fsName} )');
  }
}

import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fsOneDrive } from '../../src/index.js';

@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveProbe extends fsOneDrive {
  public graphGet(path: string): Promise<unknown> {
    return this.Client.api(this.itemPath(path)).get();
  }

  public item(path: string): string {
    return this.itemPath(path);
  }
}

@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveUsGovProbe extends fsOneDriveProbe {
  protected static readonly GRAPH_SCOPE: string = 'https://graph.microsoft.us/.default';
}

/** Waits a millisecond where the provider waits a second. */
@Injectable('fs')
@PerInstanceCheck()
export class fsOneDriveFastProbe extends fsOneDriveProbe {
  protected readonly RetryDelay: number = 1;
}

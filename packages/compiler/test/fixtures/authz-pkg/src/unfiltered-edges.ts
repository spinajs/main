import { BaseController, BasePath, Post } from '@spinajs/http';
import { Access, UnfilteredInput as Unfiltered } from '@spinajs/authz-http';

const REASON = 'a migration replays every column';

/** An application's own decorator that happens to be named like the authz-http one. */
function UnfilteredInput(_reason: string): () => void {
  return () => undefined;
}

@Unfiltered(REASON)
export abstract class SyncBase extends BaseController {}

@BasePath('sync')
export class SyncController extends SyncBase {
  @Post('users')
  @Access('user:sync')
  public async users(): Promise<void> {}

  @Post('lookalike')
  @Access('user:look')
  @UnfilteredInput('not the authz-http decorator')
  public async lookalike(): Promise<void> {}
}

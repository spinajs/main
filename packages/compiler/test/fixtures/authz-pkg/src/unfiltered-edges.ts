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

  @Post('computed')
  @Access('user:computed')
  @Unfiltered(reasonOf())
  public async computed(): Promise<void> {}
}

function reasonOf(): string {
  return 'a reason the build cannot read';
}

export abstract class ImportBase extends BaseController {
  @Post('rows')
  @Access('user:rows')
  @Unfiltered('the rows carry every column')
  public async rows(): Promise<void> {}
}

/** Overrides the handler without a decorator: the runtime's copy of the base descriptor keeps the route's reason. */
@BasePath('reimport')
export class ReimportController extends ImportBase {
  public override async rows(): Promise<void> {}
}

/** A class-level reason of the subclass loses to the method-level one its copy of the base descriptor holds. */
@BasePath('reclass')
@Unfiltered('the subclass class reason')
export class ReclassController extends ImportBase {
  public override async rows(): Promise<void> {}
}

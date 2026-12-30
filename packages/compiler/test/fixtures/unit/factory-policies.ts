import { BaseController, BasePath, Get, Policy } from '@spinajs/http';
import { TelemetryAccess, TelemetryAccess as Slot, TelemetryAccessPolicy } from '@spinajs/telemetry';

const STATS = 'stats';

const OwnAccess = (endpoint: string) => Policy(TelemetryAccessPolicy, endpoint);

@BasePath('slots')
export class SlotsController extends BaseController {
  @Get('imported')
  @TelemetryAccess('stats')
  public imported(): void {}

  @Get('aliased')
  @Slot(STATS)
  public aliased(): void {}

  @Get('own')
  @OwnAccess('stats')
  public own(): void {}
}

@BasePath('slots-class')
@TelemetryAccess('stats')
export class SlotsClassController extends BaseController {
  @Get('plain')
  public plain(): void {}
}

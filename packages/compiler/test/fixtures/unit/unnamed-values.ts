import Decorated from './inner/unnamed/decorated.js';
import UnnamedHydrator from './inner/unnamed/hydrator.js';
import { Hydrator } from './inner/unnamed/hydrators.js';
import Subclass from './inner/unnamed/subclass.js';

declare const Body: () => ParameterDecorator;
declare function BasePath(p: string): ClassDecorator;
declare function Post(p?: string): MethodDecorator;
declare class BaseController {}

@Hydrator(UnnamedHydrator)
export class Named { public amount!: string }

@BasePath('unnamed-values')
export class UnnamedValuesController extends BaseController {
  @Post()
  public decorated(@Body() price: Decorated): void {}

  @Post()
  public subclass(@Body() price: Subclass): void {}

  @Post()
  public hydrator(@Body() price: Named): void {}
}

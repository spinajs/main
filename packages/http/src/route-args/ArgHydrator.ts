import { IRouteParameter } from '../interfaces.js';

export abstract class ArgHydrator {
  /**
   * True for a hydrator that reads one value ( a date ), not an object: the only `@Body()` argument of its type is read
   * from `body[name]`, not from the whole body. The compiler reads it too, for the manifest's wire format.
   */
  public static readonly ReadsValue: boolean = false;

  public abstract hydrate(input: any, parameter: IRouteParameter): Promise<any>;
}

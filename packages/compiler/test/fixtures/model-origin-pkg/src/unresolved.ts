// @ts-expect-error the module is missing on purpose: a Model whose origin the build cannot resolve still makes a model
import { Model } from 'missing-orm';

@Model('things')
export class Thing {
  public Id: number;
}

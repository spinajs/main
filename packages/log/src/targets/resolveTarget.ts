import { ICommonTargetOptions, ITargetsOption, LogTarget } from "@spinajs/log-common";
import { DI } from "@spinajs/di";
import { InvalidOption } from "@spinajs/exceptions";

/** Builds the target of one definition, for a logger or for a target that wraps others. */
export function resolveTarget(def: ITargetsOption): LogTarget<ICommonTargetOptions> {
  const target = DI.resolve<LogTarget<ICommonTargetOptions>>(def.type, [def]);
  if (!target) {
    throw new InvalidOption(`Log target ${def.name} has unregistered type '${def.type}'`);
  }
  return target;
}

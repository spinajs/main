import { InvalidArgument } from '@spinajs/exceptions';

import { ownAiToolDescriptor, recordToolTarget } from './descriptor.js';
import { assertToolName } from './names.js';
import type { AiToolOptions, ToolArgResource, ToolClass } from './options.js';

/** On an instance method of any class: a controller route or a service method. */
export function AiTool(options: AiToolOptions): (target: object, member: string) => void {
  assertToolName(options.name);
  const stored = Object.freeze({ ...options });
  return (target: object, member: string): void => {
    // The target of a static member is the class itself, and its `constructor` is Function.
    if (typeof target === 'function') {
      throw new InvalidArgument(`@AiTool '${stored.name}' is on the static member '${member}': it marks an instance method`, 'member');
    }
    const owner: ToolClass = target.constructor;
    recordToolTarget(stored.name, owner);
    ownAiToolDescriptor(owner).Marks.set(member, stored);
  };
}

/** Declares a tool for a route of a controller the caller does not own. */
export function aiToolForRoute(controller: ToolClass, handler: string, options: AiToolOptions): void {
  assertToolName(options.name);
  recordToolTarget(options.name, controller);
  ownAiToolDescriptor(controller).Routes.set(handler, Object.freeze({ ...options }));
}

/** The one spelling of a resource whose id comes from an argument: `resource: fromArg('id', 'invoice')`. */
export function fromArg(arg: string, type: string): ToolArgResource {
  return { from: 'arg', arg, type };
}

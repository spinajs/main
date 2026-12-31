import { collapseInheritedDescriptor, DI, getInheritedDescriptor, token } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import type { AiFunctionTool, AiToolOptions, ToolClass } from './options.js';

export const AI_TOOL_DESCRIPTOR: unique symbol = Symbol.for('@spinajs/ai-tools:marks');

/** `Marks`: `@AiTool`, by method name. `Routes`: `aiToolForRoute`, by handler name. */
export interface IAiToolDescriptor {
  Marks: Map<string, AiToolOptions>;
  Routes: Map<string, AiToolOptions>;
}

/** Tool name to what carries the mark: the class, or the function tool. */
export const AI_TOOL_TARGETS = token<Map<string, ToolClass | AiFunctionTool<never, unknown>>>('__ai_tool_targets__');

export interface AiToolMark {
  readonly kind: 'method' | 'route';
  /** The class that was asked, also for a mark it inherits. */
  readonly target: ToolClass;
  readonly member: string;
  readonly options: AiToolOptions;
}

const empty = (): IAiToolDescriptor => ({ Marks: new Map(), Routes: new Map() });

/** For this package only: the descriptor the class owns, for writing. */
export function ownAiToolDescriptor(target: ToolClass): IAiToolDescriptor {
  return getInheritedDescriptor<IAiToolDescriptor>(target, AI_TOOL_DESCRIPTOR, empty);
}

/** The marks of a class and of the classes it extends; its own mark of a member replaces the inherited one. */
export function aiToolMarksOf(target: ToolClass): readonly AiToolMark[] {
  const { Marks, Routes } = collapseInheritedDescriptor<IAiToolDescriptor>(target, AI_TOOL_DESCRIPTOR, empty);
  const marks: AiToolMark[] = [];
  for (const [member, options] of Marks) marks.push({ kind: 'method', target, member, options });
  for (const [member, options] of Routes) marks.push({ kind: 'route', target, member, options });
  return marks;
}

/**
 * For this package only. `asMapValue` replaces an entry without a word, so a second tool of one name would hide the
 * first. A mark is made at import, before any service exists: that is why this reads the root container directly.
 */
export function recordToolTarget(name: string, target: ToolClass | AiFunctionTool<never, unknown>): void {
  const known = DI.get(AI_TOOL_TARGETS)?.get(name);
  if (known !== undefined && known !== target) {
    throw new InvalidArgument(`tool name '${name}' is already declared by another class or function`, 'name');
  }
  DI.register(target).asMapValue(AI_TOOL_TARGETS.key, name);
}

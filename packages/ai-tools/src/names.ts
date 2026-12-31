import { InvalidArgument } from '@spinajs/exceptions';

export const TOOL_NAME_MAX = 48;

// The check uses this private copy: compile() changes the expression of a frozen RegExp too.
const NAME = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/;

/** Two or more parts separated by dots; a part is a lower-case letter followed by lower-case letters and digits. */
export const TOOL_NAME: RegExp = Object.freeze(new RegExp(NAME.source));

/** Groups kept for built-in tools; no mark may declare a tool in them. */
export const RESERVED_TOOL_GROUPS: ReadonlySet<string> = new Set(['agent', 'dev']);

/** The first part of a name: `teams.members.add` gives `teams`. */
export function toolGroupOf(name: string): string {
  const dot = name.indexOf('.');
  return dot === -1 ? name : name.slice(0, dot);
}

/** For this package only: the marks call it when they are made. */
export function assertToolName(name: string): void {
  if (!NAME.test(name)) {
    throw new InvalidArgument(`'${name}' is not a tool name: two or more parts separated by dots, each a lower-case letter followed by lower-case letters and digits`, 'name');
  }
  if (name.length > TOOL_NAME_MAX) {
    throw new InvalidArgument(`tool name '${name}' has ${name.length} characters, the limit is ${TOOL_NAME_MAX}`, 'name');
  }
  const group = toolGroupOf(name);
  if (RESERVED_TOOL_GROUPS.has(group)) {
    throw new InvalidArgument(`tool name '${name}' is in the reserved group '${group}'`, 'name');
  }
}

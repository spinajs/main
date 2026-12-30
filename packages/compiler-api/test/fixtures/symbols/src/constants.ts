import { DECLARED, READ, REASSIGNED } from './declared.js';
import * as declared from './declared.js';

const OWN = { read: 'note:read', nested: { edit: 'note:edit' } } as const;
const PLAIN = { read: 'note:read' };
class Names {
  public static readonly read = 'name:read';
  public static write = 'name:write';
}

export const readable = [READ, DECLARED.read, declared.DECLARED.read, OWN.read, OWN.nested.edit, Names.read, { [OWN.read]: OWN.nested.edit }];
export const unreadable = [REASSIGNED, declared.REASSIGNED, DECLARED.write, DECLARED.either, PLAIN.read, Names.write];

import { Root } from './base.js';

// No extends clause: at run time Plain has no base; the interface adds Root's members to its type only.
export interface Plain extends Root {}
export class Plain {}

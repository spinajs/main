import { Root, type Named } from './base.js';

// implements adds no base: at run time Implemented has none.
export interface Implemented extends Root {}
export class Implemented implements Named {
  name = 'implemented';
}

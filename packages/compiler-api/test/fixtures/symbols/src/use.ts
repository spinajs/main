import { Leaf as Renamed, type Tagged } from './base.js';

export const made = new Renamed();
export const wrapped = ((made as Renamed) satisfies Renamed)!;
export const tagged: Tagged = { name: 'a', tag: 'b' };

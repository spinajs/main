import { Leaf as Renamed, type Tagged } from './base.js';

export const made = new Renamed();
export const wrapped = ((made as Renamed) satisfies Renamed)!;
export const asserted = <const>['a'];
export const tagged: Tagged = { name: 'a', tag: 'b' };
export const options = { plain: 1, 'quoted': 2, 3: 'three' };
export const list: Renamed[] = [made];
export const maybe: string | null | undefined = undefined;
let mutable = { plain: 1 };
mutable = { plain: 2 };
export const behindBang = mutable!;
export const typedOptions = <{ plain: number }>{ plain: 1 };

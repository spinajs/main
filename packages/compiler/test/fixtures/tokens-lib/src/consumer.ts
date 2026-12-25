import { Inject, Injectable, token } from '@spinajs/di';
import * as nojs from '../dep/nojs.js';
import * as commonjs from '../dep/commonjs.js';
import * as nonliteral from '../dep/nonliteral.js';
import { TPL, CAT, MISSING_KEY, LET_PREFIXED, LET_DEP } from '../dep/built.js';
import { Cache } from './classes.js';

declare function compute(): string;
const P = 'local';
export const LOCAL_TPL = token<object>(`${P}.tpl`);
export const LOCAL_CAT = token<object>(P + '.cat');
export const LOCAL_DYNAMIC = token<object>(compute());
let L = 'local';
L = 'changed';
export const LOCAL_LET = token<object>(`${L}.tpl`);
export let LET_TOKEN = token<object>('let.tpl');
LET_TOKEN = token<object>('let.other');

@Injectable()
@Inject(nojs.Cache as never, commonjs.Cache as never, nonliteral.Cache as never)
export class Unreadable {}

@Injectable()
@Inject(TPL as never, CAT as never, LOCAL_TPL as never, LOCAL_CAT as never, LOCAL_DYNAMIC as never)
export class Readable {}

@Injectable()
@Inject(LOCAL_LET as never)
export class LetKeyed {}

@Injectable()
@Inject(LET_TOKEN as never)
export class LetToken {}

@Injectable()
@Inject(LET_PREFIXED as never, LET_DEP as never)
export class LetInDependency {}

@Injectable()
@Inject(MISSING_KEY as never)
export class NeedsMissing {}

@Injectable()
@Inject(Cache)
export class UsesCache {}

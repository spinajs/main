import { BaseController } from '@spinajs/http';
import { BaseController as DupBase } from 'dup-http';
import { BaseController as ForkBase } from '@spinajs/http-fork';
import { BaseController as VendoredBase } from 'vendored-http';
import { BaseController as ShimBase } from 'untyped-http';
import { BaseController as BarrelBase, Ctrl } from './barrel.js';

export class Direct extends BaseController {}
export class ViaBarrel extends BarrelBase {}
export class ViaRenamedBarrel extends Ctrl {}
export class ViaDuplicate extends DupBase {}
export class ViaVendored extends VendoredBase {}
export class ViaShim extends ShimBase {}
export class ViaFork extends ForkBase {}
export class Unrelated {}

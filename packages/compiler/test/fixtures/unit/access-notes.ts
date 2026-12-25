import { Access } from '@spinajs/authz-http';
import { BasePath, BaseController, Get, Public } from '@spinajs/http';

declare function keyOf(): string;

@BasePath('notes')
export abstract class NotesBase extends BaseController {
  @Get('list')
  public list(): void {}
}

@Access(keyOf())
export class NotesController extends NotesBase {
  @Get('list')
  @Access(keyOf())
  @Public(keyOf())
  public override list(): void {}
}

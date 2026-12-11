import { BaseController, BasePath, Get } from '@spinajs/http';

@BasePath('items')
export class ItemsController extends BaseController {
  @Get()
  public list(): void {}
}

export class AuditedItemsController extends ItemsController {
  @Get()
  public audit(): void {}
}

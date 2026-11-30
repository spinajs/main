import { BaseController, BasePath, Post, Query, Type } from '@spinajs/http';
import { Filter } from './param-kinds.js';

class Hidden {
  public at: string;
}

@BasePath('cases')
export class TypeCasesController extends BaseController {
  @Post()
  public async put(@Query() @Type(Hidden) hidden: unknown, @Query() @Type(Filter) maybe: Filter | undefined, @Type(Filter) bare: unknown, @Query() @Type(Array.ofType(Filter)) list: Filter[], @Query() @Type(Date) since: unknown): Promise<void> {
    void since;
    void hidden;
    void maybe;
    void bare;
    void list;
  }
}

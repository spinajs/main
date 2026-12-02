import type { Readable } from 'node:stream';
import { BaseController, BasePath, ContentDigest, Cookie, Post, Query, RequestStream, Type } from '@spinajs/http';

export class Filter {
  public from: string;
}

@BasePath('uploads')
export class UploadsController extends BaseController {
  @Post()
  public async put(@RequestStream({ maxBytes: 1024 }) body: Readable, @ContentDigest({ required: true }) digest: Map<string, Buffer>, @ContentDigest() loose: Map<string, Buffer>, @Cookie() session: string): Promise<void> {
    void body;
    void digest;
    void loose;
    void session;
  }

  @Post('typed')
  public async typed(@Query() @Type(Filter) filter: unknown, @Query() @Type(Number) limit: unknown, @Query() @Type(BigInt) big: unknown): Promise<void> {
    void filter;
    void limit;
    void big;
  }
}

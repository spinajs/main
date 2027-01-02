import type { DateTime } from 'luxon';

type D = (...a: unknown[]) => ParameterDecorator;
declare const Query: D, QueryField: D, Param: D, ParamField: D, Body: D, BodyField: D, RawBody: D, FromXml: D, Header: D, HeadersField: D, Cookie: D;
declare const File: D, Files: D, CsvFile: D, JsonFile: D, Form: D, FormField: D, PKey: D, Uuid: D, FromDI: D, Req: D, Res: D, Ip: D, UserAgent: D, FromModel: D, AsModel: D;
declare function Hydrator(h: unknown): ClassDecorator;
declare function BasePath(p: string): ClassDecorator;
declare function Get(p?: string): MethodDecorator;
declare function Post(p?: string): MethodDecorator;
declare class BaseController {}
declare class CustomHydrator {}
declare class ArgHydrator { static readonly ReadsValue: boolean }
declare class ValueHydrator extends ArgHydrator { static readonly ReadsValue: true }
declare class StrictValueHydrator extends ValueHydrator {}
declare class ObjectHydrator extends ArgHydrator {}
// As tsc emits `DateTimeHydrator` into its .d.ts, and an app class that extends it.
declare class EmittedValueHydrator extends ArgHydrator { static readonly ReadsValue = true; }
declare class AppValueHydrator extends EmittedValueHydrator {}
class SourceValueHydrator extends ArgHydrator { public static override readonly ReadsValue = true; }
export enum ParameterType { FromQuery = 'FromQuery', FromParams = 'FromParams', FromHeader = 'FromHeader', FromBody = 'FromBody' }
export enum Color { Red = 'red', Blue = 'blue' }

export type ListQuery = { page?: number; perPage?: number };
export class ListQueryDto { public page?: number }
export class CreateUserDto { public email!: string }
@Hydrator(CustomHydrator)
export class Hydrated { public raw!: string }
export class PostModel { public id!: number }
@Hydrator(ValueHydrator)
export class Money { public amount!: string }
@Hydrator(StrictValueHydrator)
export class Strict { public amount!: string }
@Hydrator(ObjectHydrator)
export class Shape { public amount!: string }
@Hydrator(AppValueHydrator)
export class Stamp { public raw!: string }
@Hydrator(SourceValueHydrator)
export class Code { public raw!: string }
export class UsdMoney extends Money {}

@BasePath('wire')
export class WireController extends BaseController {
  @Get('query')
  public query(@Query() query: ListQuery, @Query() dto: ListQueryDto, @Query() page: number, @Query() verbose?: boolean, @Query() color?: Color, @Query() mode?: 'a' | 'b', @Query() mixed?: string | number, @Query() ids?: number[], @Query() at?: DateTime, @Query() h?: Hydrated): void {}

  @Get('fields')
  public fields(@QueryField() q: ListQuery, @ParamField() p: unknown, @HeadersField() h: unknown, @BodyField({ required: true }) b: CreateUserDto, @RawBody() raw: unknown, @FromXml() xml: unknown, @Form() form: unknown): void {}

  @Get('params/:id/:p')
  public params(@Param() id: number, @Param() p: ListQueryDto, @PKey() key: number, @Uuid(ParameterType.FromQuery) uuid: string): void {}

  @Get('headers')
  public headers(@Header('X-Tenant') tenant: string, @Header() token: string, @Header('x-json') json: ListQuery, @Cookie() session: string): void {}

  @Post('one')
  public one(@Body() body: CreateUserDto): void {}

  @Post('two')
  public two(@Body() a: CreateUserDto, @Body() b: CreateUserDto): void {}

  @Post('date-body')
  public dateBody(@Body() at: DateTime): void {}

  @Post('value-body')
  public valueBody(@Body() price?: Money): void {}

  @Post('inherited-value-body')
  public inheritedValueBody(@Body() s: Strict): void {}

  @Post('overridden-value-body')
  public overriddenValueBody(@Body() s: Shape): void {}

  @Post('emitted-value-body')
  public emittedValueBody(@Body() s: Stamp): void {}

  @Post('source-value-body')
  public sourceValueBody(@Body() c: Code): void {}

  @Post('inherited-hydrator-body')
  public inheritedHydratorBody(@Body() u: UsdMoney): void {}

  @Post('hydrated-body')
  public hydratedBody(@Body() h: Hydrated): void {}

  @Post('prim')
  public prim(@Body() email: string): void {}

  @Post('keyed-body')
  public keyedBody(@Body() dto: CreateUserDto, @PKey(ParameterType.FromBody) id: number, @Uuid(ParameterType.FromBody) uuid: string): void {}

  @Post('files')
  public files(@File() avatar: unknown, @Files() photos: unknown[], @CsvFile() csv: unknown, @JsonFile() json: unknown, @FormField() title: string, @FormField() tags: string[], @FormField() meta: ListQuery): void {}

  @Get('injected')
  public injected(@FromDI() svc: unknown, @Req() req: unknown, @Res() res: unknown, @Ip() ip: string, @UserAgent() ua: string): void {}

  @Get('models/:id')
  public models(@FromModel() id: PostModel, @FromModel({ paramType: ParameterType.FromQuery, paramField: 'postId' }) q: PostModel, @AsModel() body: PostModel): void {}

  @Post('file-arrays')
  public fileArrays(@File() many: unknown[], @JsonFile() jsons?: unknown[]): void {}

  @Get('dates')
  public dates(@Query() since: Date, @Header('x-at') at?: Date, @Query() tags?: Set<string>): void {}

  @Get('under/:id')
  public under(@Param() _id: number, @PKey() _key: number): void {}

  @Post('as-models')
  public asModels(@AsModel('first') a: PostModel, @AsModel() b: PostModel, @AsModel('h', ParameterType.FromHeader) c: PostModel): void {}
}

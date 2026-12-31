import type { Class } from '@spinajs/di';

export type ToolEffect = 'read' | 'write';

/** Where the result of a tool comes from: data the app produced, or text that somebody outside it may have written. */
export type ToolOrigin = 'trusted' | 'untrusted';

export type ToolClass = Class<object>;

/** A resource whose id is the value of the argument `arg` of the call. */
export interface ToolArgResource {
  readonly from: 'arg';
  readonly arg: string;
  readonly type: string;
}

export interface ToolFixedResource {
  readonly type: string;
  readonly id: string;
}

/** Any one of the permissions allows. */
export interface AiToolPermissionAccess {
  readonly permission: string | readonly string[];
  readonly resource?: ToolArgResource | ToolFixedResource;
  readonly domain?: string;
}

/** A tool that needs no permission; `public` is the reason. */
export interface AiToolPublicAccess {
  readonly public: string;
}

/** A JSON Schema object, or a class whose `@Schema` the reader resolves (`schemaOfClass` of `@spinajs/validation`). */
export type ToolSchemaSource = Record<string, unknown> | ToolClass;

export interface AiToolOptions {
  readonly name: string;
  readonly description?: string;
  readonly title?: string;
  /** Absent on a route: decided by the HTTP verb. Absent off a route: `write`. */
  readonly effect?: ToolEffect;
  /** Mandatory off a route. On a route only where the route has no `@Access`. */
  readonly access?: AiToolPermissionAccess | AiToolPublicAccess;
  readonly input?: ToolSchemaSource;
  readonly output?: ToolSchemaSource;
  /** Absent means `untrusted`. */
  readonly origin?: ToolOrigin;
}

/** The default of every optional option that has one; `effect` is the default off a route. */
export const AI_TOOL_DEFAULTS: Readonly<{ effect: ToolEffect; origin: ToolOrigin }> = Object.freeze({ effect: 'write', origin: 'untrusted' });

/** A plain function has no route and no guard to take these from, so its options state them. */
export interface AiFunctionToolOptions<A, R> extends AiToolOptions {
  readonly access: AiToolPermissionAccess | AiToolPublicAccess;
  readonly effect: ToolEffect;
  readonly run: (args: A) => R | Promise<R>;
}

export interface AiFunctionTool<A, R> {
  readonly name: string;
  readonly options: AiFunctionToolOptions<A, R>;
}

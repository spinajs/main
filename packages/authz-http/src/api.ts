import type { Principal, ResourceRef, ResourceType } from '@spinajs/authz';
import type { Class } from '@spinajs/di';
import type { BasePolicy, Request } from '@spinajs/http';
import type { ModelBase } from '@spinajs/orm';

/** Built with `PrincipalMiddleware`, before the root authz boot: a source resolves `AuthzService` per call, it does not inject it. */
export abstract class PrincipalSource {
  abstract readonly name: string;
  abstract readonly order: number; // lower first; first non-null wins
  abstract authenticate(req: Request): Promise<Principal | null>;
}

export interface AccessOptions {
  resource?: ResourceExtractor; // default: type-level ref of the permission's resource
  also?: readonly Class<BasePolicy>[]; // same policy group (AND) (B23)
  domain?: string; // authz domain; default 'root'
  subject?: 'load' | 'none'; // 'load': same as conditional: 'load'
  /** 'load' (default): a conditional allow on a resource with an id loads the row and checks again; 'action': the action checks the residual itself. */
  conditional?: 'load' | 'action';
  /** 'filter': the response keeps `decision.fields.read`; 'filter-rows': each row keeps its own field set where authz-orm computed one (G16), else that set. */
  fields?: 'filter' | 'filter-rows' | 'none';
}

/** What an extractor declares about itself, for the boot check and http-swagger. */
export interface ExtractorInfo {
  /** Absent for a model, whose type its adapter knows. */
  readonly type?: ResourceType;
  readonly from?: 'param' | 'body' | 'query' | 'model';
  readonly name?: string;
  /** `fromParam(…, { by })`: the field of the resource the value identifies. */
  readonly by?: string;
  readonly model?: Class<ModelBase>;
}

export interface ResourceExtractor {
  (req: Request): ResourceRef | object | Promise<ResourceRef | object>;
  readonly info?: ExtractorInfo;
}

// read by http-swagger
export const ACCESS_DESCRIPTOR: unique symbol = Symbol.for('authz:access');

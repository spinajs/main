import { CacheKeys } from '@spinajs/cache';
import { Autoinject, Injectable, LazyInject, PerChildInstance } from '@spinajs/di';
import { DataTransformer, IdempotencyScopePart, idempotencyScopeParts } from '@spinajs/http';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { isPrincipal, principalAuthority } from '@spinajs/principal';
import type { AuthnFacts, Principal } from '@spinajs/principal';
import type { ResponseCacheScope } from './options.js';
import { repliesPerPrincipal } from './route-support.js';

/**
 * A value of the request's store that a reply depends on, put into the key of every stored reply. An application
 * registers one with `@Injectable(ResponseCacheKeyPart)`; this package registers `LanguageKeyPart`.
 */
export abstract class ResponseCacheKeyPart {
  /** undefined adds nothing. A part names its kind (`lang:pl`), so parts of two kinds never meet. */
  public abstract partOf(storage: IActionLocalStoregeContext): string | undefined;
}

/** The language `@spinajs/intl-http` detected, from whatever header, cookie or query it read it. */
@Injectable(ResponseCacheKeyPart)
export class LanguageKeyPart extends ResponseCacheKeyPart {
  public partOf(storage: IActionLocalStoregeContext): string | undefined {
    return 'language' in storage && typeof storage.language === 'string' ? `lang:${storage.language}` : undefined;
  }
}

export interface ResponseCacheRoute {
  /** `routeChainName(route, mounted path)` of `@spinajs/http` */
  readonly namespace: string;
  readonly scope: ResponseCacheScope;
  /** The request headers the route names in `vary`. */
  readonly vary: readonly string[];
}

/** The parts of an http request the key reads; an express request is one. */
export interface ResponseCacheRequest {
  /** Path and query as sent. */
  readonly originalUrl: string;
  /** Names in any case; the key reads them lower-cased, so a map that is not node's cannot hide a header. */
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

/** The key of a reply, or why its request must run uncached. */
export type ResponseCacheKeyAnswer = { readonly key: string } | { readonly uncached: string };

/** The keys of stored replies. One per container: a child container may add parts of its own. */
@Injectable()
@PerChildInstance()
export class ResponseCacheKeys {
  @Autoinject(CacheKeys)
  protected Keys!: CacheKeys;

  // The lists are read for every key, so a part registered after the first request counts too.
  @LazyInject(Array.chainOf(IdempotencyScopePart))
  protected ScopeParts!: Promise<IdempotencyScopePart[]>;

  @LazyInject(Array.chainOf(ResponseCacheKeyPart))
  protected KeyParts!: Promise<ResponseCacheKeyPart[]>;

  // http looks a transformer up in the root container, where the chain ends. Missing here is only one that a class of the
  // same name in a child container replaces.
  @LazyInject(Array.chainOf(DataTransformer))
  protected Transformers!: Promise<DataTransformer[]>;

  /**
   * The key of a stored reply, inside its cache, besides the `CacheScope` segments the cache adds. Two requests share it
   * only when the route, the scope, the principal part, the URL as sent, `Accept`, `x-data-transform`, the `vary`
   * headers, the `IdempotencyScopePart` parts (the tenant) and the `ResponseCacheKeyPart` parts are all equal. The
   * request method is not in it, so a HEAD request is answered from a GET reply. Rejects when a part throws.
   */
  public async keyOf(route: ResponseCacheRoute, req: ResponseCacheRequest, storage: IActionLocalStoregeContext): Promise<ResponseCacheKeyAnswer> {
    const headers = new Map(Object.entries(req.headers).map(([name, value]) => [name.toLowerCase(), value]));
    const header = (name: string): string | readonly string[] | null => headers.get(name.toLowerCase()) ?? null;
    // checked on the request, not on the route's arguments: any argument, and an action given req, may read the body
    if (header('transfer-encoding') !== null || Number(header('content-length') ?? 0) !== 0) {
      return { uncached: 'a request with a body runs uncached, because the body is not in the key' };
    }
    // on every scope: a stored reply is replayed without its transformer, so it would keep the view of its first caller
    // (tenant, shared) or of its caller's decision at store time (principal)
    if (await this.transformedPerPrincipal(header('x-data-transform'))) {
      return { uncached: 'a request whose x-data-transform shapes the reply per principal runs uncached, because a stored reply is replayed without the transformer' };
    }
    const caller = route.scope === 'principal' ? this.callerOf(storage) : { key: '' };
    if ('uncached' in caller) return caller;
    const key = this.Keys.hash([
      route.namespace,
      route.scope,
      caller.key,
      req.originalUrl,
      header('accept'),
      // http picks the data transformer of a JSON reply from this header
      header('x-data-transform'),
      route.vary.map((name) => [name.toLowerCase(), header(name)]),
      idempotencyScopeParts(await this.ScopeParts, storage),
      this.partsOf(await this.KeyParts, storage),
    ]);
    return { key };
  }

  /** The caller's part of a per-principal key. Each reason for having none asks for another fix. */
  private callerOf(storage: IActionLocalStoregeContext): ResponseCacheKeyAnswer {
    const principal: unknown = 'Principal' in storage ? storage.Principal : undefined;
    if (principal == null) {
      return {
        uncached:
          "a request without req.storage.Principal runs uncached: @spinajs/authz-http resolves it, req.storage.AuthnPrincipal of @spinajs/authn-http alone is not read; declare scope: 'shared' with its sharedBecause when the reply is the same for everyone",
      };
    }
    if (!isPrincipal(principal)) {
      return { uncached: 'a request whose req.storage.Principal is not a principal the key can read (an id that is not a string, an authenticated that is not a boolean, a malformed ceiling or sign-in) runs uncached' };
    }
    // authz-http's anonymous principal is every caller without credentials, not one caller
    if (!principal.authenticated) {
      return { uncached: "a request with an unauthenticated principal (the anonymous principal every caller without credentials gets) runs uncached; a page for visitors is cached with scope: 'shared'" };
    }
    return { key: this.principalPart(principal) };
  }

  /**
   * The identity with every restriction (`principalAuthority` of `@spinajs/principal`) and the sign-in, so a reply
   * stored for one of them never reaches another. Not in it: the sign-in time, the session handle, the attributes, the
   * source, the external login and the identity object; a reply that depends on one of them must not be cached, or must
   * add it through `vary` or a `ResponseCacheKeyPart`.
   */
  private principalPart(principal: Principal): string {
    return JSON.stringify([...principalAuthority(principal, (delegate) => this.principalPart(delegate)), this.signIn(principal.authn)]);
  }

  // policy conditions may read principal.authn.*: a step-up sign-in may see more than the same identity without it, and a
  // sign-in bound to a tenant other rows than one bound to another
  private signIn(authn: AuthnFacts | undefined): unknown[] | null {
    return authn ? [authn.method, authn.strategy, authn.assurance, [...authn.mfa].sort(), authn.tenant ?? null] : null;
  }

  /** Sorted: the key must not depend on the order the parts were registered in. */
  private partsOf(parts: readonly ResponseCacheKeyPart[], storage: IActionLocalStoregeContext): string[] {
    return parts
      .map((part) => part.partOf(storage))
      .filter((part): part is string => part !== undefined)
      .sort();
  }

  private async transformedPerPrincipal(asked: unknown): Promise<boolean> {
    return typeof asked === 'string' && (await this.Transformers).some((t) => t.Type === asked && repliesPerPrincipal(t.constructor));
  }
}

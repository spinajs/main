/**
 * Projects only primitive scalar values ( string / number / boolean / bigint )
 * from an ambient-context object, dropping objects, arrays, Dates, functions,
 * null and undefined. Ambient context is meant for correlation ids ( requestId,
 * traceId, ... ) that belong on every log line; structured payloads should be
 * passed explicitly per call ( log.info({ obj }, ... ) ), not via ambient context.
 */
export function scalarContext(ctx: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(ctx)) {
    const t = typeof v;
    if (t === "string" || t === "number" || t === "boolean" || t === "bigint") {
      out[k] = v;
    } else if (k === "Principal") {
      const label = principalLabel(v);
      if (label !== undefined) {
        out[k] = label;
      }
    } else if (k === "Tenant") {
      const label = tenantLabel(v);
      if (label !== undefined) {
        out[k] = label;
      }
    }
  }
  return out;
}

// principalKey from @spinajs/authn (log must not depend on authn), with control characters escaped so an id cannot forge a log line.
function principalLabel(v: unknown): string | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    return undefined;
  }
  const { type, id } = v as { type?: unknown; id?: unknown };
  if (typeof type !== "string" || !(typeof id === "string" || (typeof id === "number" && Number.isFinite(id)))) {
    return undefined;
  }
  return noControl(`${type.replace(/%/g, "%25").replace(/:/g, "%3A")}:${id}`);
}

// The scope @spinajs/tenancy keeps in the store (log must not depend on it): the tenant id, or * for the cross-tenant scope.
function tenantLabel(v: unknown): string | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    return undefined;
  }
  const { kind, tenant, reason } = v as { kind?: unknown; tenant?: unknown; reason?: unknown };
  if (kind === "all") {
    return typeof reason === "string" && reason !== "" ? "*" : undefined;
  }
  const id = kind === "tenant" && tenant !== null && typeof tenant === "object" ? (tenant as { id?: unknown }).id : undefined;
  return typeof id === "string" && id !== "" ? noControl(id) : undefined;
}

function noControl(s: string): string {
  return s.replace(/\p{Cc}/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

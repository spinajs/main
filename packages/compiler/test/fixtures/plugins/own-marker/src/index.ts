export class InvoiceRepo {
  /** @spinajs authz-scope accessible */
  scoped<T>(query: T): T {
    return query;
  }

  /** @spinajs authz-scope accessible */
  alsoScoped<T>(query: T): T {
    return query;
  }
}

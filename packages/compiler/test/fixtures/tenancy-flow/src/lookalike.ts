// Look-alikes the tenancy packages do not declare: no marker, so no tenant scope.
export async function runInTenant<T>(_tenant: string, fn: () => Promise<T>): Promise<T> {
  return fn();
}

export class Report {
  public acrossTenants(_reason: string): this {
    return this;
  }
}

export async function lookalike() {
  new Report().acrossTenants('v');
  return runInTenant('acme', async () => undefined);
}

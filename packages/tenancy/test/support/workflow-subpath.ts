// An engine process as the docs set it up: it imports @spinajs/tenancy/workflow and nothing else of the package.
import { DI } from '@spinajs/di';
import { WorkflowTenancy } from '@spinajs/workflow';
import '@spinajs/tenancy/workflow';
import { createTestApp } from '@spinajs/testing';

await createTestApp({ bootstrap: false, config: { tenancy: { tenants: [{ id: 'acme' }] } } });
const tenancy = DI.resolve(WorkflowTenancy);
try {
  const seen = await tenancy.aroundActivation({ id: 'wf-1', tenant: 'acme' }, () => Promise.resolve(tenancy.visibility()));
  console.log(JSON.stringify({ tenant: seen.kind === 'tenant' ? seen.id : null, error: null }));
} catch (err) {
  console.log(JSON.stringify({ tenant: null, error: (err as Error).message }));
}
process.exit(0);

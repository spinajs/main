import { GLOBAL } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';
import { DI } from '@spinajs/di';
import { WorkflowTenancy } from '@spinajs/workflow';

/** The tenant whose instances the workflow service shows this request, else `$global`. */
export const REQUEST_SCOPE = {
  resource: (): ResourceRef => {
    const seen = DI.resolve(WorkflowTenancy).visibility();
    return seen.kind === 'tenant' ? { type: 'tenant', id: seen.id } : GLOBAL;
  },
};

/** With no tenant scope a role held in any scope passes: approvers hold `workflow:signal` in their org, and a permissioned wait checks the signer itself. */
export const SIGNAL_SCOPE = {
  resource: (): ResourceRef => (DI.resolve(WorkflowTenancy).visibility().kind === 'none' ? { type: 'workflow' } : REQUEST_SCOPE.resource()),
};

import { defineContract } from '@spinajs/http-socket-common';

export interface PoolStatus {
  free: number;
}

export type WorkerContract = {
  commands: { 'pool.join': [{ poolId: string }, void] };
  events: Record<string, never>;
  requests: { 'pool.status': [{ poolId: string }, PoolStatus]; 'pool.drain': [void, void] };
};

export const WORKER_CONTRACT = defineContract<WorkerContract>('worker');

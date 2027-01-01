import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';

/** Names this process as the owner of a lease: host name, process id and a random part. At most 64 characters, the length of `ClaimedBy`. */
export const PROCESS_REPLICA_ID = `${hostname().trim().slice(0, 40)}:${process.pid}:${randomBytes(3).toString('hex')}`;

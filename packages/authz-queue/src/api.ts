import type { Ceiling, PrincipalType } from '@spinajs/authz';

// stamped on message.Initiator by beforeEmit
export interface Initiator {
  readonly type: PrincipalType;
  readonly id: string;
  readonly ceiling?: Ceiling;
}

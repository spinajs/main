declare function SocketController(prefix?: string, options?: { contract?: unknown }): ClassDecorator;
import { defineContract } from '@spinajs/http-socket-common';

export type LetContract = {
  commands: { 'let.say': [{ name: string }, void] };
  events: Record<string, never>;
  clientEvents: Record<string, never>;
};

export let LET_CONTRACT = defineContract<LetContract>();
LET_CONTRACT = defineContract<LetContract>('let.other');

@SocketController('let', { contract: LET_CONTRACT })
export class LetContractSocket {}

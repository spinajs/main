import { defineContract as contractOf } from '@spinajs/http-socket';
import * as socketCommon from '@spinajs/http-socket-common';

type Shape = { commands: { 'p.q': [{ id: string }, void] }; events: Record<string, never>; clientEvents: Record<string, never> };

export const VIA_SOCKET = contractOf<Shape>();
export const VIA_NAMESPACE = socketCommon.defineContract<Shape>();

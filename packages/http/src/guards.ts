import type { RequestHandler } from 'express';
import type { Response } from './interfaces.js';

export const isResponse = (value: unknown): value is Response => typeof (value as Response | null | undefined)?.execute === 'function';

export const isErrorStatus = (status: unknown): status is number => Number.isInteger(status) && (status as number) >= 400 && (status as number) <= 599;

export const named = <T extends RequestHandler>(handler: T, name: string): T => {
  Object.defineProperty(handler, 'name', { value: name, writable: true });
  return handler;
};

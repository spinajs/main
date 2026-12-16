export class Envelope {
  internalId = '';
  payload = 0;
}

export class Money {
  amount = 0;
  currency = '';
}

export class Wrapped<T> {
  constructor(public value: T) {}
}

export const envelope = new Envelope();
export const price = new Money();
export const prices: Money[] = [];
export const boxed = new Wrapped(new Envelope());
export const label = 'text';
export const maybeBoxed = null as Promise<Wrapped<Envelope>> | null;

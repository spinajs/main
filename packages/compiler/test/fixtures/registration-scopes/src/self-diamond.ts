declare function registerConfigurationSchema(schema: object): void;

export function top(x: object, y: object): void {
  a1(x, y);
  registerConfigurationSchema(x);
}

export function a1(x: object, y: object): void {
  a2(x, y);
  a2(x, y);
  if (Math.random() > 1) a1(y, x);
}

export function a2(x: object, y: object): void {
  a3(x, y);
  a3(x, y);
  if (Math.random() > 1) a2(y, x);
}

export function a3(x: object, y: object): void {
  a4(x, y);
  a4(x, y);
  if (Math.random() > 1) a3(y, x);
}

export function a4(x: object, y: object): void {
  a5(x, y);
  a5(x, y);
  if (Math.random() > 1) a4(y, x);
}

export function a5(x: object, y: object): void {
  a6(x, y);
  a6(x, y);
  if (Math.random() > 1) a5(y, x);
}

export function a6(x: object, y: object): void {
  a7(x, y);
  a7(x, y);
  if (Math.random() > 1) a6(y, x);
}

export function a7(x: object, y: object): void {
  a8(x, y);
  a8(x, y);
  if (Math.random() > 1) a7(y, x);
}

export function a8(x: object, y: object): void {
  a9(x, y);
  a9(x, y);
  if (Math.random() > 1) a8(y, x);
}

export function a9(x: object, y: object): void {
  a10(x, y);
  a10(x, y);
  if (Math.random() > 1) a9(y, x);
}

export function a10(x: object, y: object): void {
  top(x, y);
  if (Math.random() > 1) a10(y, x);
}

export function selfDiamondCaller(): void {
  a1({ notAnId: 1 }, { notAnId: 2 });
}

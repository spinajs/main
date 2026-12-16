declare function registerConfigurationSchema(schema: object): void;

export function head(schema: object): void {
  link1(schema);
  registerConfigurationSchema(schema);
}

export function link1(schema: object): void {
  link2(schema);
  link2(schema);
}

export function link2(schema: object): void {
  link3(schema);
  link3(schema);
}

export function link3(schema: object): void {
  link4(schema);
  link4(schema);
}

export function link4(schema: object): void {
  link5(schema);
  link5(schema);
}

export function link5(schema: object): void {
  link6(schema);
  link6(schema);
}

export function link6(schema: object): void {
  link7(schema);
  link7(schema);
}

export function link7(schema: object): void {
  link8(schema);
  link8(schema);
}

export function link8(schema: object): void {
  link9(schema);
  link9(schema);
}

export function link9(schema: object): void {
  link10(schema);
  link10(schema);
}

export function link10(schema: object): void {
  link11(schema);
  link11(schema);
}

export function link11(schema: object): void {
  link12(schema);
  link12(schema);
}

export function link12(schema: object): void {
  link13(schema);
  link13(schema);
}

export function link13(schema: object): void {
  link14(schema);
  link14(schema);
}

export function link14(schema: object): void {
  head(schema);
}

export function diamondCaller(): void {
  link1({ notAnId: 1 });
}

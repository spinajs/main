import { Root } from './base.js';

export class Mixin {
  mixed(): void {}
}

// The TypeScript mixin declaration: Mixed has Mixin's members as a type; at run time it extends Root only.
export interface Mixed extends Mixin {}
export class Mixed extends Root {}

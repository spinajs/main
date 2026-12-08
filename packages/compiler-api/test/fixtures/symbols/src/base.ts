export class Root {}
export class Middle<T> extends Root {
  value?: T;
}
export class Leaf extends Middle<string> {}
export interface Named {
  name: string;
}
export interface Tagged extends Named {
  tag: string;
}
// The TypeScript mixin declaration: Mixed has Named's members as a type; at run time it extends Root only.
export interface Mixed extends Named {}
export class Mixed extends Root {}

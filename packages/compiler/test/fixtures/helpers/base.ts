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

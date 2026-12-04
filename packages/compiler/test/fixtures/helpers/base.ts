export class Root {
  describe(): string {
    return 'root';
  }
}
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
export function scoped(): object {
  class Nested {}
  return new Nested();
}

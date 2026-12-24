/**
 * What `import ... from "zustand"` resolves to in this package's bundle and tests.
 *
 * The shared stores are created with `create` from "zustand", whose module
 * loads React for the hook it returns. Web and the Expo app call those stores as
 * hooks, so the import has to stay there; the core has no React and only ever
 * uses the store's API. This is that API on `zustand/vanilla`, with the same
 * callable shape. `scripts/build.ts` fails when React gets into the bundle by
 * any other way.
 */
import { createStore, type StateCreator, type StoreApi } from "zustand/vanilla";

export * from "zustand/vanilla";

type BoundStore<State> = StoreApi<State> & {
  (): State;
  <Selected>(selector: (state: State) => Selected): Selected;
};

function bind<State>(initializer: StateCreator<State>): BoundStore<State> {
  const api = createStore(initializer);
  const read = (selector?: (state: State) => unknown) =>
    selector === undefined ? api.getState() : selector(api.getState());
  return Object.assign(read, api) as BoundStore<State>;
}

export function create<State>(initializer: StateCreator<State>): BoundStore<State>;
export function create<State>(): (initializer: StateCreator<State>) => BoundStore<State>;
export function create<State>(initializer?: StateCreator<State>) {
  return initializer === undefined ? bind<State> : bind(initializer);
}

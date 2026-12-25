import type { EnvironmentApi } from "@ryco/contracts";

/** An environment API with only the given methods; a test that calls another one fails on it. */
export function fakeEnvironmentApi(methods: {
  readonly [Group in keyof EnvironmentApi]?: Partial<EnvironmentApi[Group]>;
}): EnvironmentApi {
  return methods as unknown as EnvironmentApi;
}

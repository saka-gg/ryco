/**
 * A module evaluated at first use and kept: the relay's encryption is no part of
 * a launch, and a phone without a Hub never runs it. `read` is null until then.
 */
export function lazyModule<Module>(load: () => Promise<Module>) {
  let loaded: Module | null = null;
  let loading: Promise<Module> | null = null;
  const ready = (): Promise<Module> =>
    (loading ??= load().then(
      (module) => (loaded = module),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));
  return {
    read: () => loaded,
    ready,
    /** Loads it and says when it is there. */
    subscribe: (listener: () => void): (() => void) => {
      if (loaded !== null) return () => undefined;
      let stopped = false;
      ready().then(
        () => {
          if (!stopped) listener();
        },
        (error: unknown) => console.error("A part of the Hub plane could not be loaded.", error),
      );
      return () => {
        stopped = true;
      };
    },
  };
}

/** What the encrypted channel to each machine is, as the screens may say it. */
export const channelSessions = lazyModule(() => import("../../hostedHub/e2eeSession.ts"));
/** Every decision and string of the trust screens. */
export const trustModel = lazyModule(() => import("./model/e2eeTrustUiModel.ts"));

/** Any machine's channel, once the module that keeps them is loaded. */
export function subscribeChannelSessions(listener: () => void): () => void {
  let stop: (() => void) | null = null;
  const attach = () => {
    stop ??= channelSessions.read()?.subscribeMobileE2eeSession(listener) ?? null;
  };
  attach();
  const stopLoading = channelSessions.subscribe(() => {
    attach();
    listener();
  });
  return () => {
    stopLoading();
    stop?.();
  };
}

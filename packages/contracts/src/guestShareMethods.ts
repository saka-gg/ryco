/**
 * The method names of the owner's guest-sharing RPCs (`WsGuestShareRpcGroup`
 * in `@ryco/contracts/guest-share`). Kept apart from the schemas so the access
 * policies name them without loading the schemas.
 *
 * Exported as `@ryco/contracts/guest-share-methods`.
 *
 * @module guestShareMethods
 */
export const GUEST_SHARE_WS_METHODS = {
  create: "guestShare.create",
  subscribe: "guestShare.subscribe",
  revoke: "guestShare.revoke",
  revokeAll: "guestShare.revokeAll",
  removeGuest: "guestShare.removeGuest",
  decideMessage: "guestShare.decideMessage",
} as const;

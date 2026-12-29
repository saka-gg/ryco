import type { HostedAccountE2eeDevice } from "@ryco/client-runtime/authorization";

export const device = {
  enrollmentId: `enr_${"e".repeat(22)}`,
  enrollmentRevision: 2,
  accountAuthEpoch: 1,
  deviceLabel: "Laurin's iPhone",
  platform: "ios",
  appVersion: "0.1.41",
  status: "active",
  reportedKeyBacking: "secure-enclave",
  identityFingerprint: "AAAA-BBBB",
  agreementFingerprint: "CCCC-DDDD",
  createdAt: Date.parse("2036-04-01T10:00:00.000Z"),
  lastUsedAt: null,
  revokedAt: null,
} as unknown as HostedAccountE2eeDevice;

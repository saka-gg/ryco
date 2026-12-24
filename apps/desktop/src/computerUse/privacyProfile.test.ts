import { describe, expect, it, vi } from "vitest";
import { MAC_PROFILE_SERVICES } from "@ryco/contracts";
import { makePrivacyProfile, signatureIdentity } from "./privacyProfile.ts";

vi.mock("electron", () => ({ dialog: {} }));

const requester = {
  id: "com.example.Editor",
  requirement:
    'identifier "com.example.Editor" and anchor apple generic and certificate leaf[subject.OU] = ABC',
};
const target = {
  id: "com.apple.finder",
  requirement: 'identifier "com.apple.finder" and anchor apple',
};

describe("managed privacy profiles", () => {
  it("extracts a signed identity, rejecting ambiguous or ad hoc requirements", () => {
    expect(
      signatureIdentity(
        "Identifier=" +
          requester.id +
          "\nTeamIdentifier=ABC\ndesignated => " +
          requester.requirement,
      ),
    ).toEqual(requester);
    expect(() =>
      signatureIdentity("Identifier=com.example.app\ndesignated => cdhash abc"),
    ).toThrow();
    expect(() =>
      signatureIdentity("Identifier=com.example.app\ndesignated => " + target.requirement),
    ).toThrow();
  });
  it("only preauthorizes selected services for the exact designated app", () => {
    const profile = makePrivacyProfile(["Calendar", "AppleEvents"], requester, target);
    expect(profile.PayloadScope).toBe("System");
    expect(profile.PayloadContent).toHaveLength(1);
    const payload = profile.PayloadContent[0]!;
    expect(payload.PayloadType).toBe("com.apple.TCC.configuration-profile-policy");
    const grant = {
      Identifier: requester.id,
      IdentifierType: "bundleID",
      CodeRequirement: requester.requirement,
      Authorization: "Allow",
    };
    expect(payload.Services).toEqual({
      Calendar: [grant],
      AppleEvents: [
        {
          ...grant,
          AEReceiverIdentifier: target.id,
          AEReceiverIdentifierType: "bundleID",
          AEReceiverCodeRequirement: target.requirement,
        },
      ],
    });
    expect(
      Object.keys(
        makePrivacyProfile(MAC_PROFILE_SERVICES, requester, target).PayloadContent[0]!.Services,
      ),
    ).toEqual(MAC_PROFILE_SERVICES);
  });
  it("refuses ambiguous Automation recipients, empty, unsupported and malformed requests", () => {
    expect(() => makePrivacyProfile(["AppleEvents"], requester)).toThrow();
    expect(() => makePrivacyProfile(["AppleEvents"], requester, requester)).toThrow();
    for (const input of [
      [],
      null,
      ["Calendar", "Calendar"],
      ["Camera"],
      ["Microphone"],
      ["ScreenCapture"],
      ["SystemPolicyAllFiles"],
      ["AddressBook", "Injected"],
      { Calendar: true },
    ])
      expect(() => makePrivacyProfile(input, requester)).toThrow();
  });
});

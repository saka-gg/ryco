import { SecretReference, SecretSettingValue } from "@ryco/contracts/secret-reference";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  isSecretReference,
  malformedSecretReferenceProvider,
  parseSecretReference,
} from "./secretReferences.ts";

describe("secret references", () => {
  it("reads 1Password references in op read syntax", () => {
    for (const value of [
      "op://Work/GitHub/token",
      "op://Work/Anthropic API/credential",
      "op://Private/Server/SSH Keys/private key",
      "op://dev/db/password?attribute=otp",
    ]) {
      expect(parseSecretReference(value)).toEqual({ provider: "onePassword", reference: value });
    }
  });

  it("reads keychain references and decodes escaped parts", () => {
    expect(parseSecretReference("keychain://ryco/github-token")).toEqual({
      provider: "keychain",
      reference: "keychain://ryco/github-token",
      service: "ryco",
      account: "github-token",
    });
    expect(parseSecretReference("keychain://api.example.com/me%2Fwork")?.provider).toBe("keychain");
  });

  it("reads Windows Credential Manager targets as written", () => {
    for (const target of ["ryco-anthropic", "git:https://github.com", "Ryco API/key one"]) {
      expect(parseSecretReference(`wincred://${target}`)).toEqual({
        provider: "windowsCredential",
        reference: `wincred://${target}`,
        target,
      });
    }
    expect(Schema.is(SecretReference)("wincred://ryco-anthropic")).toBe(true);
  });

  it("treats anything else as a literal, including values that only contain a reference", () => {
    for (const value of [
      "",
      "sk-live-123",
      "op://Work",
      "op://Work/Item",
      " op://Work/GitHub/token",
      "prefix op://Work/GitHub/token",
      "op://Work/GitHub/{{ token }}",
      "op://Work/GitHub/token\nop://Work/Other/token",
      "keychain://service",
      "keychain://-s/account",
      "wincred://",
      "wincred://-target",
      "wincred://target ",
      "wincred://a\nb",
      "${GITHUB_TOKEN}",
    ]) {
      expect(isSecretReference(value)).toBe(false);
    }
  });

  it("points at a reference that is written wrong", () => {
    expect(malformedSecretReferenceProvider("op://Work")).toBe("onePassword");
    expect(malformedSecretReferenceProvider("keychain://ryco")).toBe("keychain");
    expect(malformedSecretReferenceProvider("wincred://")).toBe("windowsCredential");
    expect(malformedSecretReferenceProvider("op://Work/GitHub/token")).toBeNull();
    expect(malformedSecretReferenceProvider("sk-live-123")).toBeNull();
  });

  it("agrees with the contract schemas", () => {
    expect(Schema.is(SecretReference)("op://Work/GitHub/token")).toBe(true);
    expect(Schema.is(SecretReference)("op://Work")).toBe(false);
    // Either form is a valid settings value, persisted as the same string.
    expect(Schema.decodeUnknownSync(SecretSettingValue)("op://Work/GitHub/token")).toBe(
      "op://Work/GitHub/token",
    );
    expect(Schema.decodeUnknownSync(SecretSettingValue)("sk-live-123")).toBe("sk-live-123");
  });
});

import { describe, expect, it } from "vitest";
import { createHostedReadVault } from "../persistence/hostedReadVault";

describe("remembered browser encrypted storage", () => {
  const create = (name = `read-cache-test-${crypto.randomUUID()}`) =>
    createHostedReadVault(indexedDB, crypto, location.origin, name);
  it("survives a new vault instance with a non-exportable local key", async () => {
    const name = `read-cache-test-${crypto.randomUUID()}`;
    const vault = create(name);
    const owner = (await vault.account("account-a", true))!;
    expect(owner.key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey("raw", owner.key)).rejects.toThrow();
    await vault.write(owner, "env-a", { text: "Saved conversation", draft: "unsent" });
    const reopened = create(name);
    const remembered = (await reopened.account("account-a", false))!;
    expect(remembered.epoch).toBe(owner.epoch);
    expect(await reopened.read(remembered, "env-a")).toEqual({
      text: "Saved conversation",
      draft: "unsent",
    });
    const foreignOrigin = createHostedReadVault(
      indexedDB,
      crypto,
      "https://different.example.test",
      name,
    );
    expect(await foreignOrigin.read(remembered, "env-a")).toBeNull();
    await vault.purge(owner.id);
  });
  it("keeps working after its database is deleted elsewhere", async () => {
    const name = `read-cache-test-${crypto.randomUUID()}`;
    const vault = create(name);
    const owner = (await vault.account("account-a", true))!;
    await vault.write(owner, "t", { text: "before" });
    await new Promise<void>((resolve, reject) => {
      const operation = indexedDB.deleteDatabase(name);
      operation.addEventListener("success", () => resolve(), { once: true });
      operation.addEventListener("error", () => reject(operation.error), { once: true });
    });
    const again = (await vault.account("account-a", true))!;
    await vault.write(again, "t", { text: "again" });
    expect(await vault.read(again, "t")).toEqual({ text: "again" });
    await vault.purge(again.id);
  });
  it("fences late writes after logout, including when the same account signs in again", async () => {
    const vault = create();
    const old = (await vault.account("same-account", true))!;
    await vault.write(old, "thread", { text: "old" });
    await vault.purge(old.id);
    const fresh = (await vault.account(old.id, true))!;
    expect(fresh.epoch).not.toBe(old.epoch);
    await vault.write(old, "thread", { text: "late stale write" });
    expect(await vault.read(fresh, "thread")).toBeNull();
    expect(await vault.read(old, "thread")).toBeNull();
    await vault.purge(fresh.id);
  });
  it("isolates accounts and serializes simultaneous key creation across tabs", async () => {
    const name = `read-cache-test-${crypto.randomUUID()}`;
    const vault = create(name);
    const otherTab = create(name);
    const [first, second] = await Promise.all([
      vault.account("a", true),
      otherTab.account("a", true),
    ]);
    expect(first!.epoch).toBe(second!.epoch);
    const other = (await vault.account("b", true))!;
    await vault.write(first!, "same-thread", { text: "A" });
    await otherTab.write(other, "same-thread", { text: "B" });
    await vault.purge("a");
    expect(await otherTab.read(second!, "same-thread")).toBeNull();
    expect(await vault.read(other, "same-thread")).toEqual({ text: "B" });
    await vault.purge("b");
  });
  it("bounds retained records and rejects oversized payloads", async () => {
    const vault = create();
    const owner = (await vault.account("bounded", true))!;
    await vault.write(owner, "catalog", { nodes: [] });
    for (let i = 0; i < 70; i++) await vault.write(owner, `thread-${i}`, { text: `${i}` });
    expect(await vault.read(owner, "catalog")).toEqual({ nodes: [] });
    expect(await vault.read(owner, "thread-0")).toBeNull();
    expect(await vault.read(owner, "thread-69")).toEqual({ text: "69" });
    await vault.write(owner, "large", "x".repeat(2 * 1024 * 1024));
    expect(await vault.read(owner, "large")).toBeNull();
    await vault.purge(owner.id);
  });
  it("can still discover saved patches after a new shelf pushes the vault over its byte limit", async () => {
    const name = `read-cache-test-${crypto.randomUUID()}`;
    const vault = create(name);
    const owner = (await vault.account("bounded", true))!;
    const catalog = { nodes: [{ environmentId: "env-5", nodeId: "node", reviews: true }] };
    const shelf = JSON.stringify(["review-shelf-v1", "env-5", "node"]);
    await vault.write(owner, "catalog", catalog);
    const data = "x".repeat(2 * 1024 * 1024 - 512);
    for (let i = 0; i < 6; i++) await vault.write(owner, `env-${i}`, data);
    expect(await vault.read(owner, "env-0")).toBe(data);
    const patch = "diff --git a/file b/file\n+" + "a".repeat(8192);
    await vault.write(owner, shelf, [{ patch }]);
    const reopened = create(name);
    const account = (await reopened.account(owner.id, false))!;
    expect(await reopened.read(account, "catalog")).toEqual(catalog);
    expect(await reopened.read(account, shelf)).toEqual([{ patch }]);
    expect(await reopened.read(account, "env-0")).toBeNull();
    expect(await reopened.read(account, "env-5")).toBe(data);
    await reopened.purge(account.id);
  });
  it("opens again after a failed first open instead of staying unavailable", async () => {
    const name = `read-cache-test-${crypto.randomUUID()}`;
    // A newer database under another name: opening it at version 1 fails with VersionError.
    const newer = `${name}-newer`;
    await new Promise<void>((resolve, reject) => {
      const operation = indexedDB.open(newer, 2);
      operation.onsuccess = () => {
        operation.result.close();
        resolve();
      };
      operation.onerror = () => reject(operation.error);
    });
    let opens = 0;
    const factory = {
      open: (database: string, version?: number) =>
        indexedDB.open(opens++ === 0 ? newer : database, version),
    } as IDBFactory;
    const vault = createHostedReadVault(factory, crypto, location.origin, name);
    await expect(vault.account("account-a", true)).rejects.toThrow();
    const owner = (await vault.account("account-a", true))!;
    await vault.write(owner, "thread", { text: "after retry" });
    expect(await vault.read(owner, "thread")).toEqual({ text: "after retry" });
    await vault.purge(owner.id);
    indexedDB.deleteDatabase(newer);
  });
});

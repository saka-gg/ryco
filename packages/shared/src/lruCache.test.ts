import { describe, expect, it } from "vite-plus/test";
import { LRUCache } from "./lruCache.ts";

describe("LRUCache", () => {
  it("returns null for missing keys", () => {
    const cache = new LRUCache<string>(2, 100);
    expect(cache.get("missing")).toBeNull();
  });

  it("counts its entries", () => {
    const cache = new LRUCache<string>(2, 1_000);
    expect(cache.size).toBe(0);
    cache.set("a", "A", 10);
    cache.set("a", "A2", 10);
    cache.set("b", "B", 10);
    cache.set("c", "C", 10);
    expect(cache.size).toBe(2);
    cache.delete("c");
    expect(cache.size).toBe(1);
  });

  it("evicts oldest by max entries", () => {
    const cache = new LRUCache<string>(2, 1_000);
    cache.set("a", "A", 10);
    cache.set("b", "B", 10);
    cache.set("c", "C", 10);

    expect(cache.get("a")).toBeNull();
    expect(cache.get("b")).toBe("B");
    expect(cache.get("c")).toBe("C");
  });

  it("promotes on get and evicts least recently used", () => {
    const cache = new LRUCache<string>(2, 1_000);
    cache.set("a", "A", 10);
    cache.set("b", "B", 10);
    expect(cache.get("a")).toBe("A");

    cache.set("c", "C", 10);
    expect(cache.get("a")).toBe("A");
    expect(cache.get("b")).toBeNull();
    expect(cache.get("c")).toBe("C");
  });

  it("evicts by memory budget", () => {
    const cache = new LRUCache<string>(10, 25);
    cache.set("a", "A", 10);
    cache.set("b", "B", 10);
    cache.set("c", "C", 10);

    expect(cache.get("a")).toBeNull();
    expect(cache.get("b")).toBe("B");
    expect(cache.get("c")).toBe("C");
  });

  it("deletes an entry and frees its share of the budget", () => {
    const cache = new LRUCache<string>(10, 25);
    cache.set("a", "A", 10);
    cache.set("b", "B", 10);

    expect(cache.delete("a")).toBe(true);
    expect(cache.delete("a")).toBe(false);
    expect(cache.get("a")).toBeNull();
    expect(cache.retainedBytes).toBe(10);
    cache.set("c", "C", 10);
    expect(cache.get("b")).toBe("B");
    expect(cache.get("c")).toBe("C");
  });

  it("notifies only on count and weight evictions, not writes, deletes or clear", () => {
    const evictions: string[] = [];
    const cache = new LRUCache<string>(2, 4, (key, value) => evictions.push(`${key}:${value}`));
    cache.set("a", "A", 1);
    cache.set("b", "B", 1);
    cache.set("a", "A2", 1);
    cache.set("c", "C", 1);
    expect(evictions).toEqual(["b:B"]);

    cache.set("large", "L", 5);
    expect(evictions).toEqual(["b:B", "a:A2", "c:C"]);
    expect(cache.retainedBytes).toBe(5);
    expect(cache.get("large")).toBe("L");

    cache.delete("large");
    cache.set("d", "D", 1);
    cache.clear();
    expect(evictions).toEqual(["b:B", "a:A2", "c:C"]);
    expect(cache.size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import { cachedAll } from "../../src/core/data/cache.js";
import type { DataStore } from "../../src/core/data/store.js";

function counting(version: string, fail = 0) {
  const calls: string[] = [];
  const store: DataStore = {
    version,
    async all<T>(sql: string) {
      calls.push(sql);
      if (calls.length <= fail) throw new Error("D1 down");
      return [{ sql }] as T[];
    },
  };
  return { store, calls };
}

describe("cachedAll", () => {
  it("reads once per store version, key and SQL", async () => {
    const { store, calls } = counting("v1");
    await cachedAll(store, "t", "SELECT 1");
    await cachedAll(store, "t", "SELECT 1");
    expect(calls).toHaveLength(1);
    await cachedAll(store, "t", "SELECT 2"); // another SQL under the same key is another entry
    await cachedAll(counting("v2").store, "t", "SELECT 1"); // another deploy is another entry
    expect(calls).toEqual(["SELECT 1", "SELECT 2"]);
  });

  it("the same SQL with other parameters is another entry; a concurrent second call shares the first read", async () => {
    const { store, calls } = counting("v-params");
    await Promise.all([cachedAll(store, "t", "SELECT ?", [1]), cachedAll(store, "t", "SELECT ?", [1])]);
    await cachedAll(store, "t", "SELECT ?", [2]);
    expect(calls).toHaveLength(2);
  });

  it("a failed read is not remembered", async () => {
    const { store, calls } = counting("v-fail", 1);
    await expect(cachedAll(store, "t", "SELECT 1")).rejects.toThrow("D1 down");
    expect(await cachedAll(store, "t", "SELECT 1")).toEqual([{ sql: "SELECT 1" }]);
    expect(calls).toHaveLength(2);
  });
});

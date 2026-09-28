import { describe, test, expect } from "bun:test";
import { MemoryStore } from "../src/memory-store";
import type { Memory } from "../src/types";

type NewMemory = Omit<Memory, "id" | "createdAt" | "updatedAt">;

function mem(overrides: Partial<NewMemory> = {}): NewMemory {
  return {
    content: "hello world",
    embedding: [1, 0],
    metadata: {
      source: "test",
      tags: ["alpha"],
      confidence: 0.9,
      privacy: { level: "balanced", masked: false },
    },
    ...overrides,
  };
}

describe("MemoryStore", () => {
  test("store assigns id and timestamps; retrieve returns it", async () => {
    const store = new MemoryStore();
    const saved = await store.store(mem());
    expect(saved.id).toMatch(/^mem_/);
    expect(saved.createdAt).toBeGreaterThan(0);
    const fetched = await store.retrieve(saved.id);
    expect(fetched?.content).toBe("hello world");
    expect(await store.retrieve("missing")).toBeNull();
  });

  test("update merges fields and keeps identity", async () => {
    const store = new MemoryStore();
    const saved = await store.store(mem({ content: "before" }));
    const updated = await store.update(saved.id, { content: "after" });
    expect(updated?.content).toBe("after");
    expect(updated?.id).toBe(saved.id);
    expect(updated!.updatedAt).toBeGreaterThanOrEqual(saved.createdAt);
    expect(await store.update("missing", { content: "x" })).toBeNull();
  });

  test("delete returns true then false", async () => {
    const store = new MemoryStore();
    const saved = await store.store(mem());
    expect(await store.delete(saved.id)).toBe(true);
    expect(await store.delete(saved.id)).toBe(false);
    expect(store.getSize()).toBe(0);
  });

  test("search ranks by cosine similarity and honors minSimilarity", async () => {
    const store = new MemoryStore();
    const along = await store.store(mem({ content: "x-axis", embedding: [1, 0] }));
    await store.store(mem({ content: "y-axis", embedding: [0, 1] }));

    const hits = await store.search("query", [1, 0]);
    expect(hits.length).toBe(1);
    expect(hits[0].id).toBe(along.id);

    const relaxed = await store.search("query", [1, 0], { minSimilarity: 0 });
    expect(relaxed.length).toBe(2);
  });

  test("search filters by tags, privacy level, and limit", async () => {
    const store = new MemoryStore();
    await store.store(mem({ content: "tagged", embedding: [1, 0], metadata: { source: "t", tags: ["alpha", "beta"], confidence: 0.9, privacy: { level: "balanced", masked: false } } }));
    await store.store(mem({ content: "untagged", embedding: [1, 0], metadata: { source: "t", tags: [], confidence: 0.9, privacy: { level: "balanced", masked: false } } }));
    await store.store(mem({ content: "secret", embedding: [1, 0], metadata: { source: "t", tags: ["alpha"], confidence: 0.9, privacy: { level: "strict", masked: true } } }));

    const byTag = await store.search("q", [1, 0], { tags: ["beta"] });
    expect(byTag.map((m) => m.content)).toEqual(["tagged"]);

    const strict = await store.search("q", [1, 0], { privacyLevel: "strict" });
    expect(strict.map((m) => m.content)).toEqual(["secret"]);

    const limited = await store.search("q", [1, 0], { limit: 1 });
    expect(limited.length).toBe(1);
  });

  test("export/import roundtrip dedupes by id", async () => {
    const store = new MemoryStore();
    const a = await store.store(mem({ content: "one" }));
    await store.store(mem({ content: "two" }));
    const payload = await store.export();

    const restored = new MemoryStore();
    expect(await restored.import(payload)).toBe(2);
    expect(await restored.import(payload)).toBe(0); // same ids -> nothing added
    expect(restored.getSize()).toBe(2);
    expect((await restored.retrieve(a.id))?.content).toBe("one");
  });

  test("eviction at capacity removes the oldest low-confidence memory only", async () => {
    const store = new MemoryStore(2);
    const first = await store.store(mem({ content: "old", metadata: { source: "t", tags: [], confidence: 0.5, privacy: { level: "balanced", masked: false } } }));
    await new Promise((r) => setTimeout(r, 5));
    await store.store(mem({ content: "newer", metadata: { source: "t", tags: [], confidence: 0.5, privacy: { level: "balanced", masked: false } } }));

    await store.store(mem({ content: "third" }));
    expect(store.getSize()).toBe(2);
    expect(await store.retrieve(first.id)).toBeNull();

    const protectedStore = new MemoryStore(2);
    await protectedStore.store(mem({ content: "trusted-1" }));
    await protectedStore.store(mem({ content: "trusted-2" }));
    await protectedStore.store(mem({ content: "trusted-3" }));
    expect(protectedStore.getSize()).toBe(3); // nothing evictable (all confidence > 0.7)
  });
});

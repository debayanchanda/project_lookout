import { describe, it, expect } from "vitest";
import { createPeopleStore } from "./store";
import { matchFace, similarity } from "./matching";
import { FACE_MODEL, type PeopleState } from "./types";
const vector = (index: number) =>
  Array.from({ length: 1024 }, (_, i) => (i === index ? 1 : 0));
const sample = {
  model: FACE_MODEL,
  embedding: vector(0),
  thumbnail: "data:image/jpeg;base64,/9j/2Q==",
};
describe("explicit face enrollment", () => {
  it("starts empty, requires consent, and only learns approved samples", async () => {
    const store = createPeopleStore("sandbox", true);
    let state!: PeopleState;
    store.watch((s) => {
      state = s;
    });
    expect(state.people).toEqual([]);
    await expect(store.observe(sample)).rejects.toThrow("disabled");
    await store.configure(true);
    await store.observe(sample);
    expect(matchFace(sample, state.people)).toBeNull();
    await store.assign(state.pending[0].id, null, "Mom");
    expect(state.people[0].name).toBe("Mom");
    expect(state.pending).toHaveLength(0);
    const id = state.people[0].id;
    expect(matchFace(sample, state.people)?.person.id).toBe(id);
    await store.observe({ ...sample, embedding: vector(1) });
    await store.assign(state.pending[0].id, id, "");
    expect(state.people).toHaveLength(1);
    expect(state.people[0].samples).toHaveLength(2);
    await store.remove(id);
    expect(state.people).toHaveLength(0);
    expect(matchFace(sample, state.people)).toBeNull();
  });
  it("leaves ambiguous, invalid and incompatible descriptors unassigned", () => {
    const people = [
      { id: "1", name: "A", samples: [sample] },
      { id: "2", name: "B", samples: [sample] },
    ];
    expect(matchFace(sample, people)).toBeNull();
    expect(matchFace({ ...sample, model: "other" }, people)).toBeNull();
    expect(similarity([NaN], [1])).toBe(-1);
    expect(similarity(vector(0), vector(1))).toBe(0);
  });
  it("limits the review queue and stops observations when paused", async () => {
    const store = createPeopleStore("sandbox", true);
    await store.configure(true);
    for (let i = 0; i < 20; i++) await store.observe(sample);
    await expect(store.observe(sample)).rejects.toThrow("Review");
    await store.configure(false);
    await expect(store.observe(sample)).rejects.toThrow("disabled");
  });
});

import { describe, it, expect } from "vitest";
import {
  assertPeopleRole,
  validateFaceSample,
  FACE_MODEL,
} from "./peopleLogic";
const valid = {
  model: FACE_MODEL,
  embedding: Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0)),
  thumbnail: "data:image/jpeg;base64,/9j/2Q==",
};
describe("home people permissions and validation", () => {
  it("only permits the hub or owner to submit observations and caregivers to review", () => {
    for (const role of ["hub", "owner"])
      expect(() => assertPeopleRole(role, "observe")).not.toThrow();
    expect(() => assertPeopleRole("caregiver", "observe")).toThrow();
    for (const role of ["owner", "caregiver"])
      expect(() => assertPeopleRole(role, "assign")).not.toThrow();
    for (const role of ["hub", "outsider", undefined])
      expect(() => assertPeopleRole(role, "assign")).toThrow();
  });
  it("rejects malformed or incompatible samples and strips extra fields", () => {
    expect(validateFaceSample({ ...valid, extra: "ignored" })).toEqual(valid);
    for (const sample of [
      null,
      {},
      { ...valid, model: "other" },
      { ...valid, embedding: [1] },
      { ...valid, embedding: Array(1024).fill(NaN) },
      { ...valid, embedding: Array(1024).fill(0) },
      { ...valid, thumbnail: "https://example.com/face" },
      { ...valid, thumbnail: "x".repeat(33000) },
    ])
      expect(() => validateFaceSample(sample)).toThrow();
  });
});

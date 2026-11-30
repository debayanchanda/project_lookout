import { AppError } from "./errors";
export const FACE_MODEL = "human-3.3.6-faceres";
export interface FaceSample {
  embedding: number[];
  thumbnail: string;
  model: string;
}
export function validateFaceSample(input: unknown): FaceSample {
  const s = input as FaceSample;
  if (
    !s ||
    s.model !== FACE_MODEL ||
    !Array.isArray(s.embedding) ||
    s.embedding.length !== 1024 ||
    !s.embedding.every(
      (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100,
    ) ||
    s.embedding.every((v) => v === 0)
  )
    throw new AppError("invalid-argument", "Invalid face embedding.");
  if (
    typeof s.thumbnail !== "string" ||
    s.thumbnail.length > 32000 ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(s.thumbnail)
  )
    throw new AppError("invalid-argument", "Invalid face preview.");
  return { model: FACE_MODEL, embedding: s.embedding, thumbnail: s.thumbnail };
}
export function assertPeopleRole(role: unknown, action: string): void {
  const roles =
    action === "observe" ? ["owner", "hub"] : ["owner", "caregiver"];
  if (!roles.includes(String(role)))
    throw new AppError(
      "permission-denied",
      "This device cannot perform this people action.",
    );
}

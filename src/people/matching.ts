import { FACE_MODEL, type FaceSample, type PersonProfile } from "./types";
export function similarity(a: number[], b: number[]): number {
  if (
    a.length !== b.length ||
    a.length < 128 ||
    !a.every(Number.isFinite) ||
    !b.every(Number.isFinite)
  )
    return -1;
  let dot = 0,
    aa = 0,
    bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! ** 2;
    bb += b[i]! ** 2;
  }
  return aa > 0 && bb > 0 ? dot / Math.sqrt(aa * bb) : -1;
}
/** Conservative shortlist: never force a name when two family members look similar. */
export function matchFace(
  sample: FaceSample,
  people: PersonProfile[],
): { person: PersonProfile; score: number } | null {
  if (sample.model !== FACE_MODEL) return null;
  const ranked = people
    .map((person) => ({
      person,
      score: Math.max(
        -1,
        ...person.samples
          .filter((s) => s.model === sample.model)
          .map((s) => similarity(sample.embedding, s.embedding)),
      ),
    }))
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  return best &&
    best.score >= 0.72 &&
    best.score - (ranked[1]?.score ?? -1) >= 0.12
    ? best
    : null;
}

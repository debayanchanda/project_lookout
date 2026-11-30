export const FACE_MODEL = "human-3.3.6-faceres";
export interface FaceSample {
  embedding: number[];
  thumbnail: string;
  model: string;
}
export interface PersonProfile {
  id: string;
  name: string;
  samples: FaceSample[];
}
export interface PendingFace extends FaceSample {
  id: string;
  createdAt: number;
}
export interface PeopleState {
  enabled: boolean;
  people: PersonProfile[];
  pending: PendingFace[];
  error?: string;
}
export interface PeopleStore {
  watch: (cb: (state: PeopleState) => void) => () => void;
  configure: (enabled: boolean) => Promise<void>;
  observe: (sample: FaceSample) => Promise<void>;
  assign: (
    sampleId: string,
    personId: string | null,
    name: string,
  ) => Promise<void>;
  remove: (personId: string) => Promise<void>;
  dismiss: (sampleId: string) => Promise<void>;
}

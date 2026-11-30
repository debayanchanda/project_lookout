import { collection, doc, onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/data/firebase";
import {
  FACE_MODEL,
  type FaceSample,
  type PendingFace,
  type PersonProfile,
  type PeopleState,
  type PeopleStore,
} from "./types";
export function createPeopleStore(homeId: string, local = false): PeopleStore {
  let state: PeopleState = { enabled: false, people: [], pending: [] };
  const listeners = new Set<(s: PeopleState) => void>();
  const emit = () =>
    listeners.forEach((cb) =>
      cb({ ...state, people: [...state.people], pending: [...state.pending] }),
    );
  const call = async (action: string, data: Record<string, unknown> = {}) => {
    if (!functions)
      throw new Error("Connect Firebase to sync people for this home.");
    await httpsCallable(functions, "managePeople")({ homeId, action, ...data });
  };
  return {
    watch(cb) {
      if (!local) {
        if (!db) {
          cb({ ...state, error: "People sync is not configured." });
          return () => {};
        }
        const error = (e: Error) => cb({ ...state, error: e.message });
        const stops = [
          onSnapshot(
            doc(db, "homes", homeId, "recognition", "config"),
            (d) => {
              state = {
                ...state,
                enabled: d.data()?.enabled === true,
                error: undefined,
              };
              cb({ ...state });
            },
            error,
          ),
          onSnapshot(
            collection(db, "homes", homeId, "people"),
            (d) => {
              state = {
                ...state,
                people: d.docs.map(
                  (x) => ({ ...x.data(), id: x.id }) as PersonProfile,
                ),
              };
              cb({ ...state });
            },
            error,
          ),
          onSnapshot(
            collection(db, "homes", homeId, "pendingFaces"),
            (d) => {
              state = {
                ...state,
                pending: d.docs.map(
                  (x) => ({ ...x.data(), id: x.id }) as PendingFace,
                ),
              };
              cb({ ...state });
            },
            error,
          ),
        ];
        return () => stops.forEach((stop) => stop());
      }
      listeners.add(cb);
      cb({ ...state });
      return () => {
        listeners.delete(cb);
      };
    },
    async configure(enabled) {
      if (!local) return call("configure", { enabled });
      state = { ...state, enabled };
      emit();
    },
    async observe(sample) {
      if (!local) return call("observe", { sample });
      if (!state.enabled) throw new Error("Face enrollment is disabled.");
      if (state.pending.length >= 20)
        throw new Error("Review pending faces before adding more.");
      state.pending.push({
        ...sample,
        id: crypto.randomUUID(),
        createdAt: Date.now(),
      });
      emit();
    },
    async assign(sampleId, personId, name) {
      if (!local) return call("assign", { sampleId, personId, name });
      const sample = state.pending.find((p) => p.id === sampleId);
      if (!sample) throw new Error("Face sample no longer exists.");
      let person = state.people.find((p) => p.id === personId);
      if (!person) {
        if (personId) throw new Error("Person no longer exists.");
        if (state.people.length >= 20)
          throw new Error("This home already has 20 people.");
        if (!name.trim()) throw new Error("Enter a name.");
        person = {
          id: crypto.randomUUID(),
          name: name.trim().slice(0, 80),
          samples: [],
        };
        state.people.push(person);
      }
      if (person.samples.length >= 8)
        throw new Error("This person already has eight approved samples.");
      person.samples.push({
        embedding: sample.embedding,
        thumbnail: sample.thumbnail,
        model: FACE_MODEL,
      });
      state.pending = state.pending.filter((p) => p.id !== sampleId);
      emit();
    },
    async remove(personId) {
      if (!local) return call("remove", { personId });
      state.people = state.people.filter((p) => p.id !== personId);
      emit();
    },
    async dismiss(sampleId) {
      if (!local) return call("dismiss", { sampleId });
      state.pending = state.pending.filter((p) => p.id !== sampleId);
      emit();
    },
  };
}

import { useState } from "react";
import type { PeopleState, PeopleStore, PendingFace } from "./types";
import type { VisibleFace } from "./usePeople";
function Candidate({
  face,
  state,
  store,
  onError,
}: {
  face: PendingFace;
  state: PeopleState;
  store: PeopleStore;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState(""),
    [person, setPerson] = useState(""),
    [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="flex gap-3 rounded-lg border bg-white p-3">
      <img
        src={face.thumbnail}
        alt="Unassigned face awaiting family review"
        className="h-20 w-20 rounded object-cover"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <select
          aria-label="Assign face to person"
          value={person}
          onChange={(e) => setPerson(e.target.value)}
          className="w-full rounded border p-2"
        >
          <option value="">New person</option>
          {state.people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {!person && (
          <input
            aria-label="Person name"
            placeholder="Name, e.g. Mom"
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded border p-2"
          />
        )}
        <div className="flex gap-3">
          <button
            disabled={busy || (!person && !name.trim())}
            onClick={() =>
              void run(() => store.assign(face.id, person || null, name))
            }
            className="font-semibold text-teal-800 disabled:opacity-40"
          >
            Confirm person
          </button>
          <button
            disabled={busy}
            onClick={() => void run(() => store.dismiss(face.id))}
          >
            Discard
          </button>
        </div>
      </div>
    </li>
  );
}
export function PeoplePanel({
  state,
  store,
  local = false,
  canManage = true,
  status,
  faces = [],
}: {
  state: PeopleState;
  store: PeopleStore;
  local?: boolean;
  canManage?: boolean;
  status?: string;
  faces?: VisibleFace[];
}) {
  const [consent, setConsent] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [remove, setRemove] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="People in this home"
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-800"
    >
      <h2 className="text-lg font-semibold">People in this home</h2>
      <p>
        {local
          ? "Face samples stay in this sandbox session."
          : "Approved faces and unknown-face previews sync privately with this home’s authorized caregiver devices."}{" "}
        Matching runs on the hub. Gemini does not assign identities.
      </p>
      {!state.enabled && canManage && (
        <>
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            I have permission from the people being enrolled to save their face
            samples{!local ? " and share them within this home" : ""}.
          </label>
          <button
            disabled={!consent || busy}
            onClick={() => void run(() => store.configure(true))}
            className="rounded bg-teal-800 px-3 py-2 text-white disabled:opacity-40"
          >
            Enable face enrollment
          </button>
        </>
      )}
      {state.enabled && (
        <div className="flex justify-between gap-3">
          <p>{status ?? "Enabled on the home hub"}</p>
          {canManage && (
            <button
              disabled={busy}
              onClick={() => void run(() => store.configure(false))}
              className="underline"
            >
              Pause face enrollment
            </button>
          )}
        </div>
      )}
      {(error || state.error) && (
        <p role="alert" className="text-rose-800">
          {error || state.error}
        </p>
      )}
      {faces.length > 0 && (
        <ul>
          {faces.map((f, i) => (
            <li key={i} className="flex items-center gap-2 py-2">
              <img
                src={f.sample.thumbnail}
                alt="Currently visible face"
                className="h-12 w-12 rounded"
              />
              <span>
                {f.name}
                {f.trackId ? " · " + f.trackId : ""}
              </span>
              <button
                disabled={busy}
                onClick={() => void run(() => store.observe(f.sample))}
                className="ml-auto underline"
              >
                Review this sample
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3 className="font-semibold">
        Faces to review ({state.pending.length})
      </h3>
      {!state.pending.length && (
        <p className="text-slate-500">
          New faces appear here after the hub observes them. No names are
          assigned automatically.
        </p>
      )}
      {canManage && (
        <ul className="space-y-2">
          {state.pending.map((face) => (
            <Candidate
              key={face.id}
              face={face}
              state={state}
              store={store}
              onError={setError}
            />
          ))}
        </ul>
      )}
      <h3 className="font-semibold">Saved people ({state.people.length})</h3>
      <ul>
        {state.people.map((p) => (
          <li key={p.id} className="border-t py-3">
            <div className="flex justify-between">
              <strong>{p.name}</strong>
              <span>{p.samples.length} approved samples</span>
            </div>
            <div className="mt-2 flex gap-2">
              {p.samples.map((s, i) => (
                <img
                  key={i}
                  src={s.thumbnail}
                  alt={"Approved face sample for " + p.name}
                  className="h-12 w-12 rounded"
                />
              ))}
            </div>
            {canManage &&
              (remove === p.id ? (
                <div className="mt-2 flex gap-3">
                  <span>Remove this person and saved samples?</span>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await store.remove(p.id);
                        setRemove(null);
                      })
                    }
                  >
                    Remove
                  </button>
                  <button onClick={() => setRemove(null)}>Cancel</button>
                </div>
              ) : (
                <button
                  onClick={() => setRemove(p.id)}
                  className="mt-2 underline"
                >
                  Remove person
                </button>
              ))}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-500">
        A possible match is a suggestion, not verified identity. Side views,
        occlusion and similar faces can remain unassigned. Face matches never
        suppress alerts.
      </p>
    </section>
  );
}
export function FaceOverlay({ faces }: { faces: VisibleFace[] }) {
  return (
    <div
      aria-label="Observed face matches"
      className="pointer-events-none absolute inset-0"
    >
      {faces.map((f, i) => (
        <div
          key={i}
          style={{
            left: f.box[0] * 100 + "%",
            top: f.box[1] * 100 + "%",
            width: f.box[2] * 100 + "%",
            height: f.box[3] * 100 + "%",
          }}
          className="absolute border-2 border-cyan-300"
        >
          <span className="absolute bottom-full whitespace-nowrap bg-slate-900 px-1 text-xs text-white">
            {f.name}
          </span>
        </div>
      ))}
    </div>
  );
}

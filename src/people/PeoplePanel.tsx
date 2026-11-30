import { useState } from "react";
import type { PeopleState, PeopleStore, PendingFace } from "./types";
import type { VisibleFace } from "./usePeople";
function Candidate({
  face,
  state,
  store,
  dark = false,
  onError,
}: {
  face: PendingFace;
  state: PeopleState;
  store: PeopleStore;
  dark?: boolean;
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
    <li
      className={`flex gap-3 rounded-xl border p-3 ${
        dark
          ? "border-slate-800 bg-[#0B111B] text-slate-100"
          : "border-[#E5E1D8] bg-[#F8F7F4]/60 text-[#171C26]"
      }`}
    >
      <img
        src={face.thumbnail}
        alt="Unassigned face awaiting family review"
        className="h-16 w-16 shrink-0 rounded-lg object-cover"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <select
          aria-label="Assign face to person"
          value={person}
          onChange={(e) => setPerson(e.target.value)}
          className={`min-h-[40px] w-full rounded-xl border px-3 text-xs ${
            dark
              ? "border-slate-700 bg-[#121A28] text-slate-100"
              : "border-[#E5E1D8] bg-white text-[#171C26]"
          }`}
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
            className={`min-h-[40px] w-full rounded-xl border px-3 text-xs ${
              dark
                ? "border-slate-700 bg-[#121A28] text-slate-100 placeholder:text-slate-500"
                : "border-[#E5E1D8] bg-white text-[#171C26] placeholder:text-[#525D70]/70"
            }`}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || (!person && !name.trim())}
            onClick={() =>
              void run(() => store.assign(face.id, person || null, name))
            }
            className="inline-flex min-h-[36px] items-center rounded-full bg-[#0F766E] px-3.5 text-xs font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-40"
          >
            Confirm person
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => store.dismiss(face.id))}
            className={`inline-flex min-h-[36px] items-center rounded-full px-3 text-xs font-medium ${
              dark
                ? "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                : "text-[#525D70] hover:bg-[#F1EFE9] hover:text-[#171C26]"
            }`}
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
  dark = false,
  status,
  faces = [],
}: {
  state: PeopleState;
  store: PeopleStore;
  local?: boolean;
  canManage?: boolean;
  dark?: boolean;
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
      className={`space-y-4 rounded-2xl border p-4 text-sm sm:p-5 ${
        dark
          ? "border-slate-800 bg-[#0B111B]/80 text-slate-200"
          : "surface-card text-[#171C26]"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className={`section-title ${dark ? "text-white" : "text-[#171C26]"}`}>
            People in this home
          </h2>
          <p className={`mt-1 text-xs leading-relaxed ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
            {local
              ? "Samples stay in this sandbox session."
              : "Matching runs locally on the Hub; Gemini never assigns identities."}
          </p>
        </div>
        {state.enabled && canManage && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(() => store.configure(false))}
            className={`inline-flex min-h-[36px] items-center rounded-full border px-3 text-xs font-semibold ${
              dark
                ? "border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white"
                : "border-[#E5E1D8] text-[#525D70] hover:bg-[#F8F7F4] hover:text-[#171C26]"
            }`}
          >
            Pause face enrollment
          </button>
        )}
      </div>

      {!state.enabled && canManage && (
        <div
          className={`space-y-3 rounded-xl border p-3.5 ${
            dark
              ? "border-slate-800 bg-[#121A28]"
              : "border-[#E5E1D8] bg-[#F8F7F4]/70"
          }`}
        >
          <label className="flex cursor-pointer items-start gap-2.5 text-xs leading-relaxed">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#0F766E]"
            />
            <span className={dark ? "text-slate-300" : "text-[#171C26]"}>
              I have permission from the people being enrolled to save their face
              samples{!local ? " and share them within this home" : ""}.
            </span>
          </label>
          <button
            type="button"
            disabled={!consent || busy}
            onClick={() => void run(() => store.configure(true))}
            className="inline-flex min-h-[40px] items-center rounded-full bg-[#0F766E] px-4 text-xs font-semibold text-white hover:bg-[#0D5F59] disabled:opacity-40"
          >
            Enable face enrollment
          </button>
        </div>
      )}

      {state.enabled && status && (
        <p className={`text-xs ${dark ? "text-teal-300" : "text-[#0D5F59]"}`}>
          {status}
        </p>
      )}

      {(error || state.error) && (
        <p
          role="alert"
          className={`rounded-xl border px-3 py-2 text-xs ${
            dark
              ? "border-rose-500/35 bg-rose-950/40 text-rose-200"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {error || state.error}
        </p>
      )}

      {faces.length > 0 && (
        <ul className={`divide-y ${dark ? "divide-slate-800" : "divide-[#E5E1D8]"}`}>
          {faces.map((f, i) => (
            <li key={i} className="flex items-center gap-2.5 py-2.5 first:pt-0 last:pb-0">
              <img
                src={f.sample.thumbnail}
                alt="Currently visible face"
                className="h-11 w-11 rounded-lg object-cover"
              />
              <span className="text-xs font-medium">
                {f.name}
                {f.trackId ? " · " + f.trackId : ""}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => store.observe(f.sample))}
                className={`ml-auto text-xs font-semibold underline underline-offset-4 ${
                  dark ? "text-teal-300" : "text-[#0F766E]"
                }`}
              >
                Review this sample
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className={`grid gap-4 border-t pt-3.5 sm:grid-cols-2 ${dark ? "border-slate-800 sm:grid-cols-1" : "border-[#E5E1D8]"}`}>
        <div className="space-y-2">
          <h3 className={`text-xs font-semibold uppercase tracking-wider ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
            Faces to review ({state.pending.length})
          </h3>
          {!state.pending.length && (
            <p className={`text-xs leading-relaxed ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
              New faces appear here once observed. No names are assigned automatically.
            </p>
          )}
          {canManage && state.pending.length > 0 && (
            <ul className="space-y-2">
              {state.pending.map((face) => (
                <Candidate
                  key={face.id}
                  face={face}
                  state={state}
                  store={store}
                  dark={dark}
                  onError={setError}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-2">
          <h3 className={`text-xs font-semibold uppercase tracking-wider ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
            Saved people ({state.people.length})
          </h3>
          {state.people.length === 0 ? (
            <p className={`text-xs leading-relaxed ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
              No saved people yet.
            </p>
          ) : (
            <ul className={`divide-y ${dark ? "divide-slate-800" : "divide-[#E5E1D8]"}`}>
              {state.people.map((p) => (
                <li key={p.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <strong className="text-sm font-semibold">{p.name}</strong>
                    <span className={`text-xs ${dark ? "text-slate-400" : "text-[#525D70]"}`}>
                      {p.samples.length} approved
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {p.samples.map((s, i) => (
                      <img
                        key={i}
                        src={s.thumbnail}
                        alt={"Approved face sample for " + p.name}
                        className="h-10 w-10 rounded-lg object-cover"
                      />
                    ))}
                  </div>
                  {canManage &&
                    (remove === p.id ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        <span>Remove person and samples?</span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await store.remove(p.id);
                              setRemove(null);
                            })
                          }
                          className="font-semibold text-rose-600 hover:underline"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemove(null)}
                          className={dark ? "text-slate-400 hover:text-white" : "text-[#525D70] hover:text-[#171C26]"}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setRemove(p.id)}
                        className={`mt-2 text-xs font-medium underline underline-offset-4 ${
                          dark ? "text-slate-400 hover:text-rose-300" : "text-[#525D70] hover:text-rose-700"
                        }`}
                      >
                        Remove person
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <p className={`text-[11px] leading-relaxed ${dark ? "text-slate-500" : "text-[#525D70]/85"}`}>
        Matches are suggestions, not verified identity, and never suppress safety alerts.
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

import { useEffect, useSyncExternalStore } from "react";
import { ai } from "@/data/firebase";
import {
  getDetailedAvailability,
  getGlobalLanguageModel,
} from "./availability";
import { createModelPreparation } from "./modelPreparation";
const preparation = createModelPreparation({
  getAI: () => ai,
  availability: getDetailedAvailability,
  supported: () => typeof getGlobalLanguageModel()?.availability === "function",
});
export function useModelPreparation() {
  const state = useSyncExternalStore(
    preparation.subscribe,
    preparation.getSnapshot,
  );
  useEffect(() => preparation.start(), []);
  return { state, prepare: preparation.prepare, check: preparation.check };
}

export function BackgroundModelPreparation() {
  useModelPreparation();
  return null;
}

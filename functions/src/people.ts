import { getFirestore } from "firebase-admin/firestore";
import { onCall } from "firebase-functions/v2/https";
import { CALLABLE_OPTS, extractAuthContext, mapToHttpsError } from "./config";
import { AppError, assertSafeId } from "./errors";
import { assertPeopleRole, validateFaceSample } from "./peopleLogic";
import { checkAndConsumeRateLimit } from "./rateLimit";
/** Home-scoped, opt-in biometric enrollment. Recognition never grants authorization. */
export const managePeople = onCall(CALLABLE_OPTS, async (request) => {
  try {
    const auth = extractAuthContext(request);
    if (!auth) throw new AppError("unauthenticated", "Sign in first.");
    const { homeId, action, sampleId, personId, name, enabled } =
      request.data ?? {};
    assertSafeId(homeId, "homeId");
    const db = getFirestore(),
      home = db.collection("homes").doc(homeId);
    const member = await home.collection("members").doc(auth.uid).get();
    assertPeopleRole(member.data()?.role, action);
    if (
      !(
        await checkAndConsumeRateLimit(
          db,
          "people_" + homeId + "_" + auth.uid,
          { maxAttempts: 60, windowMs: 3600000 },
        )
      ).allowed
    )
      throw new AppError("resource-exhausted", "People review limit reached.");
    if (action === "configure") {
      if (typeof enabled !== "boolean")
        throw new AppError("invalid-argument", "Choose enabled or disabled.");
      await home
        .collection("recognition")
        .doc("config")
        .set({ enabled, consentBy: auth.uid, updatedAt: Date.now() });
      return { ok: true };
    }
    if (action === "observe") {
      const sample = validateFaceSample(request.data.sample);
      await db.runTransaction(async (tx) => {
        const membership = await tx.get(
          home.collection("members").doc(auth.uid),
        );
        assertPeopleRole(membership.data()?.role, action);
        const homeDoc = await tx.get(home);
        if ((homeDoc.data()?.privacyUntil?.toMillis?.() ?? 0) > Date.now())
          throw new AppError("failed-precondition", "Privacy mode is active.");
        const cfg = await tx.get(home.collection("recognition").doc("config"));
        const pending = await tx.get(home.collection("pendingFaces").limit(20));
        if (!cfg.data()?.enabled)
          throw new AppError(
            "failed-precondition",
            "Face recognition is disabled.",
          );
        if (pending.size >= 20)
          throw new AppError(
            "resource-exhausted",
            "Review the pending faces first.",
          );
        tx.create(home.collection("pendingFaces").doc(), {
          ...sample,
          createdAt: Date.now(),
          createdBy: auth.uid,
        });
      });
      return { ok: true };
    }
    if (action === "assign") {
      assertSafeId(sampleId, "sampleId");
      if (personId !== null) assertSafeId(personId, "personId");
      if (
        !personId &&
        (typeof name !== "string" || !name.trim() || name.trim().length > 80)
      )
        throw new AppError(
          "invalid-argument",
          "Enter a name up to 80 characters.",
        );
      await db.runTransaction(async (tx) => {
        const membership = await tx.get(
          home.collection("members").doc(auth.uid),
        );
        assertPeopleRole(membership.data()?.role, action);
        const sampleRef = home.collection("pendingFaces").doc(sampleId),
          face = await tx.get(sampleRef);
        if (!face.exists)
          throw new AppError("not-found", "This sample was already reviewed.");
        const personRef = personId
          ? home.collection("people").doc(personId)
          : home.collection("people").doc();
        const person = await tx.get(personRef);
        const people = await tx.get(home.collection("people").limit(20));
        if (personId && !person.exists)
          throw new AppError("not-found", "Person no longer exists.");
        if (!personId && people.size >= 20)
          throw new AppError(
            "resource-exhausted",
            "This home already has 20 people.",
          );
        const samples = person.data()?.samples ?? [];
        if (samples.length >= 8)
          throw new AppError(
            "resource-exhausted",
            "Eight approved samples already saved.",
          );
        tx.set(personRef, {
          name: person.exists ? person.data()!.name : name.trim(),
          samples: [...samples, validateFaceSample(face.data())],
          updatedAt: Date.now(),
          updatedBy: auth.uid,
        });
        tx.delete(sampleRef);
      });
      return { ok: true };
    }
    if (action === "remove") {
      assertSafeId(personId, "personId");
      await home.collection("people").doc(personId).delete();
      return { ok: true };
    }
    if (action === "dismiss") {
      assertSafeId(sampleId, "sampleId");
      await home.collection("pendingFaces").doc(sampleId).delete();
      return { ok: true };
    }
    throw new AppError("invalid-argument", "Unknown people action.");
  } catch (e) {
    throw mapToHttpsError(e);
  }
});

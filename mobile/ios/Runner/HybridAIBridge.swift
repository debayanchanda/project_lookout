import Flutter
import FirebaseAILogic
import FirebaseAppCheck
import FirebaseCore
import Foundation

#if canImport(FoundationModels)
import FoundationModels
#endif

/// Native iOS Firebase AI Logic Hybrid Inference bridge for Lookout.
///
/// Routes ALL on-device, hybrid, and cloud inference exclusively through
/// `FirebaseAILogic` (`GenerativeModelSession`, `HybridModel`, and
/// `FirebaseAI.SystemLanguageModel.default`) protected by Firebase App Check.
final class HybridAIBridge: NSObject {
  static let channelName = "com.lookout.family/hybrid_ai"
  private static let timeRegex = try! NSRegularExpression(pattern: #"\b\d{2}:\d{2}\b"#)

  private let channel: FlutterMethodChannel

  init(messenger: FlutterBinaryMessenger) {
    self.channel = FlutterMethodChannel(
      name: HybridAIBridge.channelName,
      binaryMessenger: messenger
    )
    super.init()
    self.channel.setMethodCallHandler(handleCall)
  }

  private func handleCall(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "checkAvailability":
      Task {
        let payload = await checkAvailability()
        DispatchQueue.main.async { result(payload) }
      }
    case "generateAsk":
      guard let args = call.arguments as? [String: Any] else {
        result(Self.errorAskPayload("Missing arguments", reason: "unclear"))
        return
      }
      let mode = (args["mode"] as? String) ?? "prefer_on_device"
      let systemInstruction = (args["systemInstruction"] as? String) ?? ""
      let prompt = (args["prompt"] as? String) ?? ""
      let cloudModel = (args["cloudModel"] as? String) ?? "gemini-3.8-flash"

      Task {
        let payload = await executeAsk(
          mode: mode,
          systemInstruction: systemInstruction,
          prompt: prompt,
          cloudModel: cloudModel
        )
        DispatchQueue.main.async { result(payload) }
      }
    case "compileRule":
      guard let args = call.arguments as? [String: Any] else {
        result(Self.errorRulePayload("Missing arguments", reason: "unclear"))
        return
      }
      let mode = (args["mode"] as? String) ?? "prefer_on_device"
      let systemInstruction = (args["systemInstruction"] as? String) ?? ""
      let prompt = (args["prompt"] as? String) ?? ""
      let cloudModel = (args["cloudModel"] as? String) ?? "gemini-3.8-flash"

      Task {
        let payload = await executeRuleCompile(
          mode: mode,
          systemInstruction: systemInstruction,
          prompt: prompt,
          cloudModel: cloudModel
        )
        DispatchQueue.main.async { result(payload) }
      }
    case "detectZones":
      guard let args = call.arguments as? [String: Any],
            let typedData = args["imageBytes"] as? FlutterStandardTypedData else {
        result(Self.errorRulePayload("Missing image bytes", reason: "unclear", source: "in_cloud"))
        return
      }
      let mode = (args["mode"] as? String) ?? "prefer_on_device"
      let mimeType = (args["mimeType"] as? String) ?? "image/jpeg"
      let prompt = (args["prompt"] as? String) ?? ""
      let cloudModel = (args["cloudModel"] as? String) ?? "gemini-3.8-flash"

      Task {
        let payload = await executeDetectZones(
          mode: mode,
          imageData: typedData.data,
          mimeType: mimeType,
          prompt: prompt,
          cloudModel: cloudModel
        )
        DispatchQueue.main.async { result(payload) }
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  // MARK: - Availability (via FirebaseAI.SystemLanguageModel)

  private func checkAvailability() async -> [String: Any] {
    switch FirebaseAI.SystemLanguageModel.default.availability {
    case .available:
      return [
        "platform": "ios",
        "onDeviceStatus": "ready",
        "reason": "Apple Foundation Model ready via Firebase AI Logic",
        "maxTokens": 3500,
      ]
    case .unavailable(let reason):
      let status: String
      let detail: String
      switch reason {
      case .modelNotReady:
        status = "downloading"
        detail = "Apple Intelligence model assets are still downloading"
      case .appleIntelligenceNotEnabled:
        status = "unavailable"
        detail = "Apple Intelligence is disabled in Settings"
      case .deviceNotEligible:
        status = "unavailable"
        detail = "This iPhone does not support Apple Intelligence"
      @unknown default:
        status = "unavailable"
        detail = "On-device model unavailable"
      }
      return [
        "platform": "ios",
        "onDeviceStatus": status,
        "reason": detail,
        "maxTokens": 3500,
      ]
    }
  }

  private func makeSession(
    mode: String,
    cloudModel: String,
    instructions: String
  ) -> GenerativeModelSession {
    let ai = FirebaseAI.firebaseAI(backend: .googleAI())
    switch mode {
    case "only_on_device":
      return ai.generativeModelSession(
        model: .systemModel(),
        instructions: instructions
      )
    case "only_in_cloud":
      return ai.generativeModelSession(
        model: .geminiModel(name: cloudModel),
        instructions: instructions
      )
    default:
      return ai.generativeModelSession(
        model: .hybridModel(
          primary: .systemModel(),
          secondary: .geminiModel(name: cloudModel)
        ),
        instructions: instructions
      )
    }
  }

  /// Determines truthfully whether a GenerativeModelSession response executed
  /// on-device or in-cloud by inspecting `rawResponse.modelVersion` and requested mode.
  private static func resolveSource(
    requestedMode: String,
    modelVersion: String,
    cloudModel: String
  ) -> (source: String, modelName: String, escalated: Bool) {
    if requestedMode == "only_in_cloud" {
      return ("in_cloud", modelVersion.isEmpty ? cloudModel : modelVersion, false)
    }
    if requestedMode == "only_on_device" {
      return ("on_device", "apple_foundation_model", false)
    }
    let lower = modelVersion.lowercased()
    if lower.contains("gemini") {
      return ("in_cloud", modelVersion, true)
    }
    return ("on_device", "apple_foundation_model", false)
  }

  // MARK: - Ask (via FirebaseAILogic GenerativeModelSession)

  private func executeAsk(
    mode: String,
    systemInstruction: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    let start = Date()
    let onDeviceAvailable: Bool
    if case .available = FirebaseAI.SystemLanguageModel.default.availability {
      onDeviceAvailable = true
    } else {
      onDeviceAvailable = false
    }

    if mode == "only_on_device" && !onDeviceAvailable {
      return Self.errorAskPayload(
        "Apple Foundation Model not available on this iPhone",
        reason: "no_on_device"
      )
    }

    let cleanInstructions = systemInstruction
      .replacingOccurrences(
        of: #"Respond with JSON:.*$"#,
        with: "",
        options: .regularExpression
      )
      .trimmingCharacters(in: .whitespacesAndNewlines)

    // Attempt @Generable structured output through FirebaseAILogic GenerativeModelSession.
    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      do {
        let session = makeSession(
          mode: mode,
          cloudModel: cloudModel,
          instructions: cleanInstructions
        )
        let response = try await session.respond(
          to: prompt,
          generating: AskGenerableOutput.self
        )
        let out = response.content
        let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
        let resolved = Self.resolveSource(
          requestedMode: mode,
          modelVersion: response.rawResponse.modelVersion,
          cloudModel: cloudModel
        )
        let cleanAnswer = out.answer.trimmingCharacters(in: .whitespacesAndNewlines)
        var validTimes = out.noteTimes.filter { Self.matchesTime($0) }
        if validTimes.isEmpty {
          validTimes = Self.extractTimes(from: cleanAnswer)
        }
        let uniqueTimes = Array(NSOrderedSet(array: validTimes)) as? [String] ?? validTimes
        let conf = ["found", "partial", "not_found"].contains(out.confidence)
          ? out.confidence
          : (uniqueTimes.isEmpty ? "not_found" : "found")

        return [
          "ok": true,
          "answer": cleanAnswer,
          "noteTimes": uniqueTimes,
          "confidence": conf,
          "source": resolved.source,
          "latencyMs": latencyMs,
          "modelName": resolved.modelName,
          "escalationReason": resolved.escalated ? "no_on_device" : NSNull(),
          "error": NSNull(),
        ]
      } catch {
        // Fall through to plain-text FirebaseAILogic GenerativeModelSession below.
      }
    }
    #endif

    do {
      let session = makeSession(
        mode: mode,
        cloudModel: cloudModel,
        instructions: systemInstruction
      )
      let response = try await session.respond(to: prompt)
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      let resolved = Self.resolveSource(
        requestedMode: mode,
        modelVersion: response.rawResponse.modelVersion,
        cloudModel: cloudModel
      )
      let parsed = Self.parseAskOutput(raw: response.content)
      return [
        "ok": true,
        "answer": parsed.answer,
        "noteTimes": parsed.noteTimes,
        "confidence": parsed.confidence,
        "source": resolved.source,
        "latencyMs": latencyMs,
        "modelName": resolved.modelName,
        "escalationReason": resolved.escalated ? "no_on_device" : NSNull(),
        "error": NSNull(),
      ]
    } catch {
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      let msg = error.localizedDescription
      let reason = msg.lowercased().contains("context") || msg.lowercased().contains("token")
        ? "too_long"
        : "no_on_device"
      return Self.errorAskPayload(msg, reason: reason, latencyMs: latencyMs, source: mode == "only_in_cloud" ? "in_cloud" : "on_device")
    }
  }

  // MARK: - Room Zone Auto-Detection (via FirebaseAILogic Multimodal)

  private func executeDetectZones(
    mode: String,
    imageData: Data,
    mimeType: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    if mode == "only_on_device" {
      return Self.errorRulePayload(
        "Cloud zone detection is disabled by this home's privacy settings.",
        reason: "policy_blocked",
        latencyMs: 0,
        source: "blocked"
      )
    }
    let start = Date()
    do {
      let model = FirebaseAI.firebaseAI(backend: .googleAI()).generativeModel(
        modelName: cloudModel,
        generationConfig: GenerationConfig(
          temperature: 0.1,
          responseMIMEType: "application/json"
        )
      )
      let response = try await model.generateContent(
        InlineDataPart(data: imageData, mimeType: mimeType),
        prompt
      )
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return [
        "ok": true,
        "rawJson": response.text ?? "",
        "source": "in_cloud",
        "latencyMs": latencyMs,
        "modelName": cloudModel,
        "escalationReason": "no_on_device",
        "error": NSNull(),
      ]
    } catch {
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return Self.errorRulePayload(
        error.localizedDescription,
        reason: "no_on_device",
        latencyMs: latencyMs,
        source: "in_cloud"
      )
    }
  }

  // MARK: - NL Rule Compiler (via FirebaseAILogic GenerativeModelSession)

  private func executeRuleCompile(
    mode: String,
    systemInstruction: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    let start = Date()
    let onDeviceAvailable: Bool
    if case .available = FirebaseAI.SystemLanguageModel.default.availability {
      onDeviceAvailable = true
    } else {
      onDeviceAvailable = false
    }

    if mode == "only_on_device" && !onDeviceAvailable {
      return Self.errorRulePayload(
        "Apple Foundation Model not available on this iPhone",
        reason: "no_on_device"
      )
    }

    let cleanInstructions = systemInstruction
      .replacingOccurrences(
        of: #"Respond ONLY with JSON matching:.*$"#,
        with: "",
        options: .regularExpression
      )
      .trimmingCharacters(in: .whitespacesAndNewlines)

    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      do {
        let session = makeSession(
          mode: mode,
          cloudModel: cloudModel,
          instructions: cleanInstructions
        )
        let response = try await session.respond(
          to: prompt,
          generating: RuleCompileGenerableOutput.self
        )
        let out = response.content
        let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
        let resolved = Self.resolveSource(
          requestedMode: mode,
          modelVersion: response.rawResponse.modelVersion,
          cloudModel: cloudModel
        )

        let validDaysSet: Set<String> = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
        let allDays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
        var clausesArray: [[String: Any]] = []
        for c in out.clauses {
          let evt = c.eventType.trimmingCharacters(in: .whitespacesAndNewlines)
          if evt.isEmpty { continue }
          let filteredDays = c.days
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { validDaysSet.contains($0) }
          var sched: [String: Any] = [
            "all_day": c.allDay,
            "days": filteredDays.isEmpty ? allDays : filteredDays,
          ]
          if !c.allDay {
            if let s = c.startHhMm?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
              sched["start_hhmm"] = s
            }
            if let e = c.endHhMm?.trimmingCharacters(in: .whitespacesAndNewlines), !e.isEmpty {
              sched["end_hhmm"] = e
            }
          }
          var clause: [String: Any] = [
            "event_type": evt,
            "schedule": sched,
          ]
          if let z = c.zoneName?.trimmingCharacters(in: .whitespacesAndNewlines), !z.isEmpty {
            clause["zone_name"] = z
          }
          if let d = c.durationMin, d > 0 {
            clause["duration_min"] = d
          }
          if let vq = c.visualQuestion?.trimmingCharacters(in: .whitespacesAndNewlines), !vq.isEmpty {
            clause["visual_question"] = vq
          }
          if let ak = c.activityKind?.trimmingCharacters(in: .whitespacesAndNewlines), !ak.isEmpty {
            clause["activity_kind"] = ak
          }
          if let p = c.posture?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty {
            clause["posture"] = p
          }
          if let op = c.countOp?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
             ["track", "more_than", "at_least", "fewer_than"].contains(op) {
            var countDict: [String: Any] = ["op": op]
            if op != "track", let n = c.countN {
              countDict["n"] = n
            } else {
              countDict["n"] = NSNull()
            }
            clause["count"] = countDict
          }
          if let person = c.person?.trimmingCharacters(in: .whitespacesAndNewlines), !person.isEmpty {
            clause["person"] = person
          }
          clausesArray.append(clause)
        }

        let dict: [String: Any] = [
          "clauses": clausesArray,
          "ambiguities": out.ambiguities,
          "unsupported": out.unsupported,
          "human_summary": out.humanSummary,
        ]
        let jsonData = try JSONSerialization.data(withJSONObject: dict)
        let jsonStr = String(data: jsonData, encoding: .utf8) ?? "{}"
        return [
          "ok": true,
          "rawJson": jsonStr,
          "source": resolved.source,
          "latencyMs": latencyMs,
          "modelName": resolved.modelName,
          "escalationReason": resolved.escalated ? "no_on_device" : NSNull(),
          "error": NSNull(),
        ]
      } catch {
        // Fall through to plain-text JSON session below.
      }
    }
    #endif

    do {
      let session = makeSession(
        mode: mode,
        cloudModel: cloudModel,
        instructions: systemInstruction
      )
      let response = try await session.respond(to: prompt)
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      let resolved = Self.resolveSource(
        requestedMode: mode,
        modelVersion: response.rawResponse.modelVersion,
        cloudModel: cloudModel
      )
      return [
        "ok": true,
        "rawJson": response.content,
        "source": resolved.source,
        "latencyMs": latencyMs,
        "modelName": resolved.modelName,
        "escalationReason": resolved.escalated ? "no_on_device" : NSNull(),
        "error": NSNull(),
      ]
    } catch {
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return Self.errorRulePayload(
        error.localizedDescription,
        reason: "no_on_device",
        latencyMs: latencyMs,
        source: mode == "only_in_cloud" ? "in_cloud" : "on_device"
      )
    }
  }

  // MARK: - Helpers

  private static func errorAskPayload(
    _ message: String,
    reason: String,
    latencyMs: Int = 0,
    source: String = "on_device"
  ) -> [String: Any] {
    return [
      "ok": false,
      "answer": "",
      "noteTimes": [String](),
      "confidence": "not_found",
      "source": source,
      "latencyMs": latencyMs,
      "modelName": source == "on_device" ? "apple_foundation_model" : "gemini",
      "escalationReason": reason,
      "error": message,
    ]
  }

  private static func errorRulePayload(
    _ message: String,
    reason: String,
    latencyMs: Int = 0,
    source: String = "on_device"
  ) -> [String: Any] {
    return [
      "ok": false,
      "rawJson": "",
      "source": source,
      "latencyMs": latencyMs,
      "modelName": source == "on_device" ? "apple_foundation_model" : "gemini",
      "escalationReason": reason,
      "error": message,
    ]
  }

  private struct ParsedAsk {
    let answer: String
    let noteTimes: [String]
    let confidence: String
  }

  private static func matchesTime(_ value: String) -> Bool {
    let range = NSRange(value.startIndex..<value.endIndex, in: value)
    return timeRegex.firstMatch(in: value, options: [], range: range) != nil && value.count == 5
  }

  private static func extractTimes(from text: String) -> [String] {
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    let matches = timeRegex.matches(in: text, options: [], range: range)
    var seen = Set<String>()
    var ordered: [String] = []
    for m in matches {
      if let r = Range(m.range, in: text) {
        let t = String(text[r])
        if seen.insert(t).inserted {
          ordered.append(t)
        }
      }
    }
    return ordered
  }

  private static func parseAskOutput(raw: String) -> ParsedAsk {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleaned = trimmed
      .replacingOccurrences(of: "```json", with: "")
      .replacingOccurrences(of: "```", with: "")
      .trimmingCharacters(in: .whitespacesAndNewlines)

    if let firstBrace = cleaned.firstIndex(of: "{"),
       let lastBrace = cleaned.lastIndex(of: "}"),
       firstBrace < lastBrace {
      let jsonSubstring = String(cleaned[firstBrace...lastBrace])
      if let data = jsonSubstring.data(using: .utf8),
         let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
         let answer = (obj["answer"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
         !answer.isEmpty {
        let rawTimes = (obj["noteTimes"] as? [String]) ?? []
        let validTimes = rawTimes.filter { matchesTime($0) }
        let rawConf = (obj["confidence"] as? String) ?? "not_found"
        let conf = ["found", "partial", "not_found"].contains(rawConf) ? rawConf : "not_found"
        return ParsedAsk(answer: answer, noteTimes: validTimes, confidence: conf)
      }
    }

    // Conservative fallback: never guess "found" unless grounded HH:MM citations exist
    // and the response is not a refusal (CONTRACT §7.2 v1.1).
    let extractedTimes = extractTimes(from: trimmed)
    let lower = trimmed.lowercased()
    let isRefusal = lower.contains("didn't see")
      || lower.contains("did not see")
      || lower.contains("don't know")
      || lower.contains("no notes")
    let confidence = (!extractedTimes.isEmpty && !isRefusal) ? "found" : "not_found"
    return ParsedAsk(
      answer: trimmed.isEmpty ? "I didn't see that in today's notes." : trimmed,
      noteTimes: extractedTimes,
      confidence: confidence
    )
  }
}

#if canImport(FoundationModels)
@available(iOS 26.0, *)
@Generable
struct AskGenerableOutput {
  @Guide(description: "A warm, complete 1-to-2 sentence answer in English (at most 60 words) stating what happened, where, and the time based strictly on the notes (e.g. 'She had lunch at the kitchen table from 12:35 to 12:58.'). Never reply with only a bare timestamp.")
  var answer: String

  @Guide(description: "List of HH:MM timestamps from the notes supporting the answer, e.g. ['12:35', '12:58'].")
  var noteTimes: [String]

  @Guide(description: "One of: found, partial, not_found.")
  var confidence: String
}

@available(iOS 26.0, *)
@Generable
struct RuleClauseGenerable {
  @Guide(description: "Trigger event_type: one of person_present, zone_entry, zone_exit, possible_fall, help_gesture, absence, still_too_long, zone_dwell, left_through, arrived_through, activity, posture, zone_empty, visual_check.")
  var eventType: String

  @Guide(description: "Zone name matching the provided home zones list, or nil if unspecified.")
  var zoneName: String?

  @Guide(description: "True if the rule applies all day or no specific hours were given; false if explicit start and end hours were provided.")
  var allDay: Bool

  @Guide(description: "Start time in 24-hour HH:MM format (e.g. '22:00') when allDay is false, otherwise nil.")
  var startHhMm: String?

  @Guide(description: "End time in 24-hour HH:MM format (e.g. '06:00') when allDay is false, otherwise nil.")
  var endHhMm: String?

  @Guide(description: "Days of week as lowercase 3-letter codes from [mon, tue, wed, thu, fri, sat, sun]. Empty array means every day.")
  var days: [String]

  @Guide(description: "Duration in minutes (1..720 for zone_dwell, posture, left_through, zone_empty; 5..720 for absence or still_too_long), otherwise nil.")
  var durationMin: Int?

  @Guide(description: "Optional yes/no visual question (<= 120 chars) for visual_check or visible object check (e.g. 'Is the person knitting?'), otherwise nil.")
  var visualQuestion: String?

  @Guide(description: "For activity: one of eating_or_drinking, phone_call, using_phone, reading, using_computer, watching_tv, resting_possibly_asleep. For visual_check: short snake_case label (e.g. 'knitting'). Otherwise nil.")
  var activityKind: String?

  @Guide(description: "For posture event_type: one of standing, sitting, lying, bending, walking, reclining, kneeling, squatting. Otherwise nil.")
  var posture: String?

  @Guide(description: "Counting operator if the rule counts matches: one of track, more_than, at_least, fewer_than. Otherwise nil.")
  var countOp: String?

  @Guide(description: "Counting threshold integer (0..1000) when countOp is more_than, at_least, or fewer_than; nil for track or non-counting rules.")
  var countN: Int?

  @Guide(description: "Enrolled person name if the rule is scoped to one recognized person, otherwise nil.")
  var person: String?
}

@available(iOS 26.0, *)
@Generable
struct RuleCompileGenerableOutput {
  @Guide(description: "Up to 3 compiled rule clauses. Leave empty if the request is unsupported.")
  var clauses: [RuleClauseGenerable]

  @Guide(description: "List of concise clarification questions if hours (e.g. 'at night'), zone, duration, posture, activity, or count are ambiguous; empty array if clear.")
  var ambiguities: [String]

  @Guide(description: "List of reasons if the request asks for unsupported things like identifying unenrolled people or strangers, verifying medication/pills, listening for audio/shouting, or medical/emotional diagnosis; empty array if supported.")
  var unsupported: [String]

  @Guide(description: "A warm, clear 1-sentence summary of the alert rule (e.g. 'Alert when someone enters the doorway between 22:00 and 06:00.').")
  var humanSummary: String
}
#endif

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
/// Combines Apple Foundation Models (`SystemLanguageModel.default` on iOS 26+)
/// for private, zero-cost on-device inference with Firebase AI Logic (`FirebaseAILogic`)
/// Cloud Gemini fallback protected by Firebase App Check.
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
        result([
          "ok": false,
          "answer": "",
          "noteTimes": [String](),
          "confidence": "not_found",
          "source": "on_device",
          "latencyMs": 0,
          "escalationReason": "unclear",
          "error": "Missing arguments",
        ])
        return
      }
      let mode = (args["mode"] as? String) ?? "prefer_on_device"
      let systemInstruction = (args["systemInstruction"] as? String) ?? ""
      let prompt = (args["prompt"] as? String) ?? ""
      let cloudModel = (args["cloudModel"] as? String) ?? "gemini-3.8-flash"
      let timeoutMs = (args["timeoutMs"] as? NSNumber)?.intValue ?? 15000

      Task {
        let payload = await executeHybridAsk(
          mode: mode,
          systemInstruction: systemInstruction,
          prompt: prompt,
          cloudModel: cloudModel,
          timeoutMs: timeoutMs
        )
        DispatchQueue.main.async { result(payload) }
      }
    case "compileRule":
      guard let args = call.arguments as? [String: Any] else {
        result([
          "ok": false,
          "rawJson": "",
          "source": "on_device",
          "latencyMs": 0,
          "escalationReason": "unclear",
          "error": "Missing arguments",
        ])
        return
      }
      let mode = (args["mode"] as? String) ?? "prefer_on_device"
      let systemInstruction = (args["systemInstruction"] as? String) ?? ""
      let prompt = (args["prompt"] as? String) ?? ""
      let cloudModel = (args["cloudModel"] as? String) ?? "gemini-3.8-flash"

      Task {
        let payload = await executeHybridRuleCompile(
          mode: mode,
          systemInstruction: systemInstruction,
          prompt: prompt,
          cloudModel: cloudModel
        )
        DispatchQueue.main.async { result(payload) }
      }
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func checkAvailability() async -> [String: Any] {
    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      switch SystemLanguageModel.default.availability {
      case .available:
        return [
          "platform": "ios",
          "onDeviceStatus": "ready",
          "reason": "Apple Intelligence Foundation Model ready on this iPhone",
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
    #endif
    return [
      "platform": "ios",
      "onDeviceStatus": "unavailable",
      "reason": "Requires iOS 26+ with Apple Intelligence",
      "maxTokens": 3500,
    ]
  }

  private func executeHybridAsk(
    mode: String,
    systemInstruction: String,
    prompt: String,
    cloudModel: String,
    timeoutMs: Int
  ) async -> [String: Any] {
    switch mode {
    case "only_on_device":
      return await runOnDevice(systemInstruction: systemInstruction, prompt: prompt)

    case "only_in_cloud":
      return await runInCloud(
        systemInstruction: systemInstruction,
        prompt: prompt,
        cloudModel: cloudModel
      )

    default:
      let local = await runOnDevice(systemInstruction: systemInstruction, prompt: prompt)
      if (local["ok"] as? Bool) == true {
        return local
      }
      var cloud = await runInCloud(
        systemInstruction: systemInstruction,
        prompt: prompt,
        cloudModel: cloudModel
      )
      if (cloud["ok"] as? Bool) == true {
        cloud["escalationReason"] = local["escalationReason"] ?? "no_on_device"
      }
      return cloud
    }
  }

  private func runOnDevice(
    systemInstruction: String,
    prompt: String
  ) async -> [String: Any] {
    let start = Date()
    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      guard case .available = SystemLanguageModel.default.availability else {
        return [
          "ok": false,
          "answer": "",
          "noteTimes": [String](),
          "confidence": "not_found",
          "source": "on_device",
          "latencyMs": 0,
          "modelName": "apple_foundation_model",
          "escalationReason": "no_on_device",
          "error": "Apple Foundation Model not available",
        ]
      }

      do {
        // Strip raw JSON formatting instructions when using native @Generable structured output.
        let cleanInstructions = systemInstruction
          .replacingOccurrences(
            of: #"Respond with JSON:.*$"#,
            with: "",
            options: .regularExpression
          )
          .trimmingCharacters(in: .whitespacesAndNewlines)

        let session = LanguageModelSession(
          model: SystemLanguageModel.default,
          instructions: cleanInstructions
        )
        // Prefer structured @Generable output; fall back conservatively to plain text.
        do {
          let structured = try await session.respond(
            to: prompt,
            generating: AskGenerableOutput.self
          )
          let out = structured.content
          let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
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
            "source": "on_device",
            "latencyMs": latencyMs,
            "modelName": "apple_foundation_model",
            "escalationReason": NSNull(),
            "error": NSNull(),
          ]
        } catch {
          // Plain-text fallback with conservative confidence per CONTRACT §7.2 (v1.1).
          let plainSession = LanguageModelSession(
            model: SystemLanguageModel.default,
            instructions: systemInstruction
          )
          let response = try await plainSession.respond(to: prompt)
          let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
          let parsed = Self.parseAskOutput(raw: response.content)
          return [
            "ok": true,
            "answer": parsed.answer,
            "noteTimes": parsed.noteTimes,
            "confidence": parsed.confidence,
            "source": "on_device",
            "latencyMs": latencyMs,
            "modelName": "apple_foundation_model",
            "escalationReason": NSNull(),
            "error": NSNull(),
          ]
        }
      } catch {
        let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
        let msg = error.localizedDescription
        let reason = msg.lowercased().contains("context") || msg.lowercased().contains("token")
          ? "too_long"
          : "no_on_device"
        return [
          "ok": false,
          "answer": "",
          "noteTimes": [String](),
          "confidence": "not_found",
          "source": "on_device",
          "latencyMs": latencyMs,
          "modelName": "apple_foundation_model",
          "escalationReason": reason,
          "error": msg,
        ]
      }
    }
    #endif

    return [
      "ok": false,
      "answer": "",
      "noteTimes": [String](),
      "confidence": "not_found",
      "source": "on_device",
      "latencyMs": 0,
      "modelName": "apple_foundation_model",
      "escalationReason": "no_on_device",
      "error": "Requires iOS 26+ with Apple Intelligence",
    ]
  }

  private func executeHybridRuleCompile(
    mode: String,
    systemInstruction: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    switch mode {
    case "only_on_device":
      return await compileRuleOnDevice(systemInstruction: systemInstruction, prompt: prompt)
    case "only_in_cloud":
      return await compileRuleInCloud(
        systemInstruction: systemInstruction,
        prompt: prompt,
        cloudModel: cloudModel
      )
    default:
      let local = await compileRuleOnDevice(systemInstruction: systemInstruction, prompt: prompt)
      if (local["ok"] as? Bool) == true {
        return local
      }
      var cloud = await compileRuleInCloud(
        systemInstruction: systemInstruction,
        prompt: prompt,
        cloudModel: cloudModel
      )
      if (cloud["ok"] as? Bool) == true {
        cloud["escalationReason"] = local["escalationReason"] ?? "no_on_device"
      }
      return cloud
    }
  }

  private func compileRuleOnDevice(
    systemInstruction: String,
    prompt: String
  ) async -> [String: Any] {
    let start = Date()
    #if canImport(FoundationModels)
    if #available(iOS 26.0, *) {
      guard case .available = SystemLanguageModel.default.availability else {
        return [
          "ok": false,
          "rawJson": "",
          "source": "on_device",
          "latencyMs": 0,
          "modelName": "apple_foundation_model",
          "escalationReason": "no_on_device",
          "error": "Apple Foundation Model not available",
        ]
      }

      do {
        let cleanInstructions = systemInstruction
          .replacingOccurrences(
            of: #"Respond ONLY with JSON matching:.*$"#,
            with: "",
            options: .regularExpression
          )
          .trimmingCharacters(in: .whitespacesAndNewlines)

        let session = LanguageModelSession(
          model: SystemLanguageModel.default,
          instructions: cleanInstructions
        )
        let structured = try await session.respond(
          to: prompt,
          generating: RuleCompileGenerableOutput.self
        )
        let out = structured.content
        let latencyMs = Int(Date().timeIntervalSince(start) * 1000)

        var clausesArray: [[String: Any]] = []
        if let evt = out.eventType, !evt.isEmpty {
          var sched: [String: Any] = [
            "all_day": out.allDay,
            "days": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
          ]
          if !out.allDay {
            if let s = out.startHhMm, !s.isEmpty { sched["start_hhmm"] = s }
            if let e = out.endHhMm, !e.isEmpty { sched["end_hhmm"] = e }
          }
          var clause: [String: Any] = [
            "event_type": evt,
            "schedule": sched,
          ]
          if let z = out.zoneName, !z.isEmpty { clause["zone_name"] = z }
          if let d = out.durationMin, d > 0 { clause["duration_min"] = d }
          if let vq = out.visualQuestion, !vq.isEmpty { clause["visual_question"] = vq }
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
          "source": "on_device",
          "latencyMs": latencyMs,
          "modelName": "apple_foundation_model",
          "escalationReason": NSNull(),
          "error": NSNull(),
        ]
      } catch {
        let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
        return [
          "ok": false,
          "rawJson": "",
          "source": "on_device",
          "latencyMs": latencyMs,
          "modelName": "apple_foundation_model",
          "escalationReason": "unclear",
          "error": error.localizedDescription,
        ]
      }
    }
    #endif
    return [
      "ok": false,
      "rawJson": "",
      "source": "on_device",
      "latencyMs": 0,
      "modelName": "apple_foundation_model",
      "escalationReason": "no_on_device",
      "error": "Requires iOS 26+ with Apple Intelligence",
    ]
  }

  private func compileRuleInCloud(
    systemInstruction: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    let start = Date()
    do {
      let ai = FirebaseAI.firebaseAI(backend: .googleAI())
      let model = ai.generativeModel(
        modelName: cloudModel,
        systemInstruction: ModelContent(role: "system", parts: systemInstruction)
      )
      let response = try await model.generateContent(prompt)
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return [
        "ok": true,
        "rawJson": response.text ?? "{}",
        "source": "in_cloud",
        "latencyMs": latencyMs,
        "modelName": cloudModel,
        "escalationReason": NSNull(),
        "error": NSNull(),
      ]
    } catch {
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return [
        "ok": false,
        "rawJson": "",
        "source": "in_cloud",
        "latencyMs": latencyMs,
        "modelName": cloudModel,
        "escalationReason": "no_on_device",
        "error": error.localizedDescription,
      ]
    }
  }

  private func runInCloud(
    systemInstruction: String,
    prompt: String,
    cloudModel: String
  ) async -> [String: Any] {
    let start = Date()
    do {
      let ai = FirebaseAI.firebaseAI(backend: .googleAI())
      let model = ai.generativeModel(
        modelName: cloudModel,
        systemInstruction: ModelContent(role: "system", parts: systemInstruction)
      )
      let response = try await model.generateContent(prompt)
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      let parsed = Self.parseAskOutput(raw: response.text ?? "")
      return [
        "ok": true,
        "answer": parsed.answer,
        "noteTimes": parsed.noteTimes,
        "confidence": parsed.confidence,
        "source": "in_cloud",
        "latencyMs": latencyMs,
        "modelName": cloudModel,
        "escalationReason": NSNull(),
        "error": NSNull(),
      ]
    } catch {
      let latencyMs = Int(Date().timeIntervalSince(start) * 1000)
      return [
        "ok": false,
        "answer": "",
        "noteTimes": [String](),
        "confidence": "not_found",
        "source": "in_cloud",
        "latencyMs": latencyMs,
        "modelName": cloudModel,
        "escalationReason": "no_on_device",
        "error": error.localizedDescription,
      ]
    }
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
struct RuleCompileGenerableOutput {
  @Guide(description: "Trigger event type: one of person_present, zone_entry, zone_exit, possible_fall, help_gesture, absence, still_too_long. Leave nil if the request is unsupported.")
  var eventType: String?

  @Guide(description: "Zone name matching the provided home zones list, or nil if unspecified.")
  var zoneName: String?

  @Guide(description: "True if the rule applies all day or no specific hours were given; false if explicit start and end hours were provided.")
  var allDay: Bool

  @Guide(description: "Start time in 24-hour HH:MM format (e.g. '22:00') when allDay is false, otherwise nil.")
  var startHhMm: String?

  @Guide(description: "End time in 24-hour HH:MM format (e.g. '06:00') when allDay is false, otherwise nil.")
  var endHhMm: String?

  @Guide(description: "Duration in minutes (5..720) for absence or still_too_long rules, otherwise nil.")
  var durationMin: Int?

  @Guide(description: "Optional yes/no visual question (<= 120 chars) like 'Is the person holding a cardboard box?', otherwise nil.")
  var visualQuestion: String?

  @Guide(description: "List of concise clarification questions if hours (e.g. 'at night'), zone, or duration are ambiguous; empty array if clear.")
  var ambiguities: [String]

  @Guide(description: "List of reasons if the request asks for unsupported things like identifying a specific person, checking medication/pills, listening for audio, or medical diagnosis; empty array if supported.")
  var unsupported: [String]

  @Guide(description: "A warm, clear 1-sentence summary of the alert rule (e.g. 'Alert when someone enters the doorway between 22:00 and 06:00.').")
  var humanSummary: String
}
#endif

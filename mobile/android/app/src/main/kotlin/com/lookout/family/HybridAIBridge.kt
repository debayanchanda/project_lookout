package com.lookout.family

import android.content.Context
import android.os.SystemClock
import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.InferenceMode
import com.google.firebase.ai.type.OnDeviceConfig
import com.google.firebase.ai.type.content
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native Android Firebase AI Logic Hybrid Inference bridge for Lookout.
 *
 * Uses official com.google.firebase:firebase-ai + firebase-ai-ondevice (Gemini Nano 4 via AICore)
 * with explicit on-device / cloud routing and honest source attribution.
 */
class HybridAIBridge(private val context: Context) : MethodChannel.MethodCallHandler {

    companion object {
        const val CHANNEL_NAME = "com.lookout.family/hybrid_ai"
        private val TIME_REGEX = Regex("\\b\\d{2}:\\d{2}\\b")
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    fun register(messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL_NAME).setMethodCallHandler(this)
    }

    fun dispose() {
        scope.cancel()
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "checkAvailability" -> handleCheckAvailability(result)
            "generateAsk" -> handleGenerateAsk(call, result)
            "compileRule" -> handleCompileRule(call, result)
            else -> result.notImplemented()
        }
    }

    private fun handleCheckAvailability(result: MethodChannel.Result) {
        scope.launch {
            val (status, reason) = withContext(Dispatchers.IO) {
                try {
                    // Class presence only confirms the SDK is bundled; actual Gemini Nano
                    // readiness is verified when AICore/ML Kit completes model download.
                    Class.forName("com.google.firebase.ai.ondevice.FirebaseAIOnDevice")
                    "downloading" to "Gemini Nano requires AICore model verification on a supported Android device"
                } catch (_: Throwable) {
                    "unavailable" to "On-device AI SDK unavailable on this device"
                }
            }
            result.success(
                mapOf(
                    "platform" to "android",
                    "onDeviceStatus" to status,
                    "reason" to reason,
                    "maxTokens" to 3000
                )
            )
        }
    }

    private fun handleGenerateAsk(call: MethodCall, result: MethodChannel.Result) {
        val mode = call.argument<String>("mode") ?: "prefer_on_device"
        val systemInstruction = call.argument<String>("systemInstruction") ?: ""
        val prompt = call.argument<String>("prompt") ?: ""
        val cloudModel = call.argument<String>("cloudModel") ?: "gemini-3.8-flash"
        val timeoutMs = (call.argument<Number>("timeoutMs") ?: 15000).toLong()

        scope.launch {
            val responseMap = withContext(Dispatchers.IO) {
                executeHybridAsk(mode, systemInstruction, prompt, cloudModel, timeoutMs)
            }
            result.success(responseMap)
        }
    }

    private fun handleCompileRule(call: MethodCall, result: MethodChannel.Result) {
        val mode = call.argument<String>("mode") ?: "prefer_on_device"
        val systemInstruction = call.argument<String>("systemInstruction") ?: ""
        val prompt = call.argument<String>("prompt") ?: ""
        val cloudModel = call.argument<String>("cloudModel") ?: "gemini-3.8-flash"
        val timeoutMs = (call.argument<Number>("timeoutMs") ?: 15000).toLong()

        scope.launch {
            val responseMap = withContext(Dispatchers.IO) {
                executeHybridRuleCompile(mode, systemInstruction, prompt, cloudModel, timeoutMs)
            }
            result.success(responseMap)
        }
    }

    private suspend fun executeHybridRuleCompile(
        mode: String,
        systemInstruction: String,
        prompt: String,
        cloudModel: String,
        timeoutMs: Long
    ): Map<String, Any?> {
        suspend fun runRaw(inferenceMode: InferenceMode, sourceLabel: String, modelLabel: String): Map<String, Any?> {
            val start = SystemClock.elapsedRealtime()
            return try {
                val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                    modelName = cloudModel,
                    systemInstruction = content { text(systemInstruction) },
                    onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
                )
                val text = withTimeout(timeoutMs) { model.generateContent(prompt).text ?: "{}" }
                mapOf(
                    "ok" to true,
                    "rawJson" to text,
                    "source" to sourceLabel,
                    "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                    "modelName" to modelLabel,
                    "escalationReason" to null,
                    "error" to null
                )
            } catch (t: Throwable) {
                mapOf(
                    "ok" to false,
                    "rawJson" to "",
                    "source" to sourceLabel,
                    "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                    "modelName" to modelLabel,
                    "escalationReason" to "no_on_device",
                    "error" to (t.message ?: "unavailable")
                )
            }
        }

        return when (mode) {
            "only_on_device" -> runRaw(InferenceMode.ONLY_ON_DEVICE, "on_device", "gemini_nano")
            "only_in_cloud" -> runRaw(InferenceMode.ONLY_IN_CLOUD, "in_cloud", cloudModel)
            else -> {
                val local = runRaw(InferenceMode.ONLY_ON_DEVICE, "on_device", "gemini_nano")
                if (local["ok"] == true) local else {
                    val cloud = runRaw(InferenceMode.ONLY_IN_CLOUD, "in_cloud", cloudModel)
                    if (cloud["ok"] == true) cloud + ("escalationReason" to "no_on_device") else cloud
                }
            }
        }
    }

    private suspend fun executeHybridAsk(
        mode: String,
        systemInstruction: String,
        prompt: String,
        cloudModel: String,
        timeoutMs: Long
    ): Map<String, Any?> {
        return when (mode) {
            "only_on_device" -> runSingleRoute(
                inferenceMode = InferenceMode.ONLY_ON_DEVICE,
                sourceLabel = "on_device",
                modelLabel = "gemini_nano",
                systemInstruction = systemInstruction,
                prompt = prompt,
                cloudModel = cloudModel,
                timeoutMs = timeoutMs
            )

            "only_in_cloud" -> runSingleRoute(
                inferenceMode = InferenceMode.ONLY_IN_CLOUD,
                sourceLabel = "in_cloud",
                modelLabel = cloudModel,
                systemInstruction = systemInstruction,
                prompt = prompt,
                cloudModel = cloudModel,
                timeoutMs = timeoutMs
            )

            else -> {
                // Explicit prefer_on_device: try on-device first so source attribution is 100% honest,
                // then escalate to cloud Gemini via Firebase AI Logic if unavailable or failed.
                val localAttempt = runSingleRoute(
                    inferenceMode = InferenceMode.ONLY_ON_DEVICE,
                    sourceLabel = "on_device",
                    modelLabel = "gemini_nano",
                    systemInstruction = systemInstruction,
                    prompt = prompt,
                    cloudModel = cloudModel,
                    timeoutMs = timeoutMs
                )
                if (localAttempt["ok"] == true) {
                    localAttempt
                } else {
                    val cloudAttempt = runSingleRoute(
                        inferenceMode = InferenceMode.ONLY_IN_CLOUD,
                        sourceLabel = "in_cloud",
                        modelLabel = cloudModel,
                        systemInstruction = systemInstruction,
                        prompt = prompt,
                        cloudModel = cloudModel,
                        timeoutMs = timeoutMs
                    )
                    if (cloudAttempt["ok"] == true) {
                        cloudAttempt + ("escalationReason" to (localAttempt["escalationReason"] ?: "no_on_device"))
                    } else {
                        cloudAttempt
                    }
                }
            }
        }
    }

    private suspend fun runSingleRoute(
        inferenceMode: InferenceMode,
        sourceLabel: String,
        modelLabel: String,
        systemInstruction: String,
        prompt: String,
        cloudModel: String,
        timeoutMs: Long
    ): Map<String, Any?> {
        val start = SystemClock.elapsedRealtime()
        return try {
            val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                modelName = cloudModel,
                systemInstruction = content { text(systemInstruction) },
                onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
            )
            val text = withTimeout(timeoutMs) {
                model.generateContent(prompt).text ?: ""
            }
            val latencyMs = (SystemClock.elapsedRealtime() - start).toInt()
            val parsed = parseAskOutput(text)
            mapOf(
                "ok" to true,
                "answer" to parsed.answer,
                "noteTimes" to parsed.noteTimes,
                "confidence" to parsed.confidence,
                "source" to sourceLabel,
                "latencyMs" to latencyMs,
                "modelName" to modelLabel,
                "escalationReason" to null,
                "error" to null
            )
        } catch (t: Throwable) {
            val latencyMs = (SystemClock.elapsedRealtime() - start).toInt()
            val reason = when {
                t.message?.contains("timeout", ignoreCase = true) == true -> "on_device_busy"
                t.message?.contains("token", ignoreCase = true) == true -> "too_long"
                else -> "no_on_device"
            }
            mapOf(
                "ok" to false,
                "answer" to "",
                "noteTimes" to emptyList<String>(),
                "confidence" to "not_found",
                "source" to sourceLabel,
                "latencyMs" to latencyMs,
                "modelName" to modelLabel,
                "escalationReason" to reason,
                "error" to (t.message ?: "unavailable")
            )
        }
    }

    private data class ParsedAsk(
        val answer: String,
        val noteTimes: List<String>,
        val confidence: String
    )

    private fun parseAskOutput(raw: String): ParsedAsk {
        val trimmed = raw.trim()
        // Attempt JSON parse (stripping markdown fences if present)
        val jsonText = trimmed
            .removePrefix("```json")
            .removePrefix("```")
            .removeSuffix("```")
            .trim()
        try {
            val startIdx = jsonText.indexOf('{')
            val endIdx = jsonText.lastIndexOf('}')
            if (startIdx >= 0 && endIdx > startIdx) {
                val obj = JSONObject(jsonText.substring(startIdx, endIdx + 1))
                val answer = obj.optString("answer", "").trim()
                val arr: JSONArray? = obj.optJSONArray("noteTimes")
                val times = mutableListOf<String>()
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val t = arr.optString(i).trim()
                        if (TIME_REGEX.matches(t)) times.add(t)
                    }
                }
                val confRaw = obj.optString("confidence", "not_found")
                val conf = if (confRaw in listOf("found", "partial", "not_found")) confRaw else "not_found"
                if (answer.isNotEmpty()) {
                    return ParsedAsk(answer, times.distinct(), conf)
                }
            }
        } catch (_: Throwable) {
            // Fall through to conservative plain-text extraction.
        }

        val extractedTimes = TIME_REGEX.findAll(trimmed).map { it.value }.distinct().toList()
        val lower = trimmed.lowercase()
        val isRefusal = lower.contains("didn't see") ||
            lower.contains("did not see") ||
            lower.contains("don't know") ||
            lower.contains("no notes")
        val confidence = if (extractedTimes.isNotEmpty() && !isRefusal) "found" else "not_found"
        return ParsedAsk(
            answer = trimmed.ifEmpty { "I didn't see that in today's notes." },
            noteTimes = extractedTimes,
            confidence = confidence
        )
    }
}

package com.lookout.family

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.ondevice.DownloadStatus
import com.google.firebase.ai.ondevice.FirebaseAIOnDevice
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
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
 * Uses official com.google.firebase:firebase-ai + firebase-ai-ondevice (Gemini Nano via AICore /
 * ML Kit Prompt API) with real OnDeviceModelStatus checks, background model download/warm-up,
 * and native InferenceMode.PREFER_ON_DEVICE + response.inferenceSource attribution.
 */
@OptIn(PublicPreviewAPI::class)
class HybridAIBridge(private val context: Context) : MethodChannel.MethodCallHandler {

    companion object {
        private const val TAG = "LookoutHybridAI"
        const val CHANNEL_NAME = "com.lookout.family/hybrid_ai"
        private val TIME_REGEX = Regex("\\b\\d{2}:\\d{2}\\b")
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Volatile
    private var downloadStarted = false

    fun register(messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL_NAME).setMethodCallHandler(this)
        // Kick off early status check / download so Gemini Nano is ready before first user tap.
        scope.launch(Dispatchers.IO) {
            runCatching { prepareOnDeviceModelIfNeeded() }
        }
    }

    fun dispose() {
        scope.cancel()
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "checkAvailability" -> handleCheckAvailability(result)
            "generateAsk" -> handleGenerateAsk(call, result)
            "compileRule" -> handleCompileRule(call, result)
            "detectZones" -> handleDetectZones(call, result)
            else -> result.notImplemented()
        }
    }

    private suspend fun prepareOnDeviceModelIfNeeded(): Pair<String, String> {
        return try {
            when (FirebaseAIOnDevice.checkStatus()) {
                OnDeviceModelStatus.AVAILABLE -> {
                    "ready" to "Gemini Nano is ready on this Android device (AICore)"
                }

                OnDeviceModelStatus.DOWNLOADABLE -> {
                    startBackgroundDownloadOnce()
                    "downloading" to "Gemini Nano is supported and downloading in the background via AICore"
                }

                OnDeviceModelStatus.DOWNLOADING -> {
                    "downloading" to "Gemini Nano is downloading via AICore"
                }

                else -> {
                    "unavailable" to "On-device Gemini Nano is unavailable on this Android device; using Cloud Gemini fallback"
                }
            }
        } catch (t: Throwable) {
            Log.w(TAG, "On-device status check failed: ${t.message}")
            "unavailable" to (t.message ?: "On-device AI unavailable on this device")
        }
    }

    private fun startBackgroundDownloadOnce() {
        if (downloadStarted) return
        downloadStarted = true
        scope.launch(Dispatchers.IO) {
            runCatching {
                FirebaseAIOnDevice.download().collect { dl ->
                    when (dl) {
                        is DownloadStatus.DownloadStarted ->
                            Log.i(TAG, "Gemini Nano download started (${dl.bytesToDownload} bytes)")
                        is DownloadStatus.DownloadCompleted ->
                            Log.i(TAG, "Gemini Nano download completed")
                        is DownloadStatus.DownloadFailed -> {
                            Log.w(TAG, "Gemini Nano download failed: $dl")
                            downloadStarted = false
                        }
                        else -> Unit
                    }
                }
            }.onFailure {
                downloadStarted = false
            }
        }
    }

    private fun handleCheckAvailability(result: MethodChannel.Result) {
        scope.launch {
            val (status, reason) = withContext(Dispatchers.IO) {
                prepareOnDeviceModelIfNeeded()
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

    private fun toInferenceMode(mode: String): InferenceMode = when (mode) {
        "only_on_device" -> InferenceMode.ONLY_ON_DEVICE
        "only_in_cloud" -> InferenceMode.ONLY_IN_CLOUD
        else -> InferenceMode.PREFER_ON_DEVICE
    }

    private suspend fun executeHybridRuleCompile(
        mode: String,
        systemInstruction: String,
        prompt: String,
        cloudModel: String,
        timeoutMs: Long
    ): Map<String, Any?> {
        val inferenceMode = toInferenceMode(mode)
        val start = SystemClock.elapsedRealtime()
        return try {
            val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                modelName = cloudModel,
                systemInstruction = content { text(systemInstruction) },
                onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
            )
            val response = withTimeout(timeoutMs) { model.generateContent(prompt) }
            val usedOnDevice = response.inferenceSource == InferenceSource.ON_DEVICE
            val sourceLabel = if (usedOnDevice) "on_device" else "in_cloud"
            val escalationReason =
                if (inferenceMode == InferenceMode.PREFER_ON_DEVICE && !usedOnDevice) {
                    "no_on_device"
                } else {
                    null
                }
            mapOf(
                "ok" to true,
                "rawJson" to (response.text ?: "{}"),
                "source" to sourceLabel,
                "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                "modelName" to (if (usedOnDevice) "gemini_nano" else cloudModel),
                "escalationReason" to escalationReason,
                "error" to null
            )
        } catch (t: Throwable) {
            val fallbackSource =
                if (inferenceMode == InferenceMode.ONLY_IN_CLOUD) "in_cloud" else "on_device"
            mapOf(
                "ok" to false,
                "rawJson" to "",
                "source" to fallbackSource,
                "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                "modelName" to (if (fallbackSource == "on_device") "gemini_nano" else cloudModel),
                "escalationReason" to classifyFailure(t),
                "error" to (t.message ?: "unavailable")
            )
        }
    }

    private fun handleDetectZones(call: MethodCall, result: MethodChannel.Result) {
        val imageBytes = call.argument<ByteArray>("imageBytes")
        if (imageBytes == null || imageBytes.isEmpty()) {
            result.success(
                mapOf(
                    "ok" to false,
                    "rawJson" to "",
                    "source" to "in_cloud",
                    "latencyMs" to 0,
                    "escalationReason" to "unclear",
                    "error" to "Missing image bytes"
                )
            )
            return
        }
        val mode = call.argument<String>("mode") ?: "prefer_on_device"
        val inferenceMode = toInferenceMode(mode)
        val mimeType = call.argument<String>("mimeType") ?: "image/jpeg"
        val prompt = call.argument<String>("prompt") ?: ""
        val cloudModel = call.argument<String>("cloudModel") ?: "gemini-3.8-flash"
        val timeoutMs = (call.argument<Number>("timeoutMs")?.toLong() ?: 20000L).coerceIn(3000L, 45000L)

        scope.launch {
            val start = SystemClock.elapsedRealtime()
            val payload = withContext(Dispatchers.IO) {
                try {
                    val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                        modelName = cloudModel,
                        onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
                    )
                    val input = content {
                        inlineData(imageBytes, mimeType)
                        text(prompt)
                    }
                    val response = withTimeout(timeoutMs) { model.generateContent(input) }
                    val usedOnDevice = response.inferenceSource == InferenceSource.ON_DEVICE
                    mapOf(
                        "ok" to true,
                        "rawJson" to (response.text ?: ""),
                        "source" to (if (usedOnDevice) "on_device" else "in_cloud"),
                        "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                        "modelName" to (if (usedOnDevice) "gemini_nano" else cloudModel),
                        "escalationReason" to (if (usedOnDevice) null else "no_on_device"),
                        "error" to null
                    )
                } catch (t: Throwable) {
                    val isLocalOnly = inferenceMode == InferenceMode.ONLY_ON_DEVICE
                    mapOf(
                        "ok" to false,
                        "rawJson" to "",
                        "source" to (if (isLocalOnly) "blocked" else "in_cloud"),
                        "latencyMs" to (SystemClock.elapsedRealtime() - start).toInt(),
                        "modelName" to (if (isLocalOnly) "gemini_nano" else cloudModel),
                        "escalationReason" to (if (isLocalOnly) "policy_blocked" else classifyFailure(t)),
                        "error" to (t.message ?: "unavailable")
                    )
                }
            }
            result.success(payload)
        }
    }

    private suspend fun executeHybridAsk(
        mode: String,
        systemInstruction: String,
        prompt: String,
        cloudModel: String,
        timeoutMs: Long
    ): Map<String, Any?> {
        val inferenceMode = toInferenceMode(mode)
        val start = SystemClock.elapsedRealtime()
        return try {
            val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
                modelName = cloudModel,
                systemInstruction = content { text(systemInstruction) },
                onDeviceConfig = OnDeviceConfig(mode = inferenceMode)
            )
            val response = withTimeout(timeoutMs) { model.generateContent(prompt) }
            val latencyMs = (SystemClock.elapsedRealtime() - start).toInt()
            val usedOnDevice = response.inferenceSource == InferenceSource.ON_DEVICE
            val sourceLabel = if (usedOnDevice) "on_device" else "in_cloud"
            val escalationReason =
                if (inferenceMode == InferenceMode.PREFER_ON_DEVICE && !usedOnDevice) {
                    "no_on_device"
                } else {
                    null
                }
            val parsed = parseAskOutput(response.text ?: "")
            mapOf(
                "ok" to true,
                "answer" to parsed.answer,
                "noteTimes" to parsed.noteTimes,
                "confidence" to parsed.confidence,
                "source" to sourceLabel,
                "latencyMs" to latencyMs,
                "modelName" to (if (usedOnDevice) "gemini_nano" else cloudModel),
                "escalationReason" to escalationReason,
                "error" to null
            )
        } catch (t: Throwable) {
            val latencyMs = (SystemClock.elapsedRealtime() - start).toInt()
            val fallbackSource =
                if (inferenceMode == InferenceMode.ONLY_IN_CLOUD) "in_cloud" else "on_device"
            mapOf(
                "ok" to false,
                "answer" to "",
                "noteTimes" to emptyList<String>(),
                "confidence" to "not_found",
                "source" to fallbackSource,
                "latencyMs" to latencyMs,
                "modelName" to (if (fallbackSource == "on_device") "gemini_nano" else cloudModel),
                "escalationReason" to classifyFailure(t),
                "error" to (t.message ?: "unavailable")
            )
        }
    }

    private fun classifyFailure(t: Throwable): String {
        val msg = t.message.orEmpty()
        return when {
            msg.contains("timeout", ignoreCase = true) -> "on_device_busy"
            msg.contains("token", ignoreCase = true) -> "too_long"
            else -> "no_on_device"
        }
    }

    private data class ParsedAsk(
        val answer: String,
        val noteTimes: List<String>,
        val confidence: String
    )

    private fun parseAskOutput(raw: String): ParsedAsk {
        val trimmed = raw.trim()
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
                val conf =
                    if (confRaw in listOf("found", "partial", "not_found")) confRaw else "not_found"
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

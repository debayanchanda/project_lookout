import 'package:flutter/material.dart';
import '../../config/constants.dart';
import '../../config/remote_config.dart';
import '../../models/timeline.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../theme.dart';
import '../widgets/lookout_header.dart';
import '../widgets/shared_widgets.dart';

/// Go/No-Go Hybrid AI Smoke Test screen (Task M1).
/// Tests Apple Foundation Models (iOS) / Gemini Nano 4 (Android) on-device
/// AND Firebase AI Logic Cloud Gemini fallback with App Check.
class SmokeTestScreen extends StatefulWidget {
  const SmokeTestScreen({
    super.key,
    required this.bridge,
    required this.config,
  });

  final HybridAiPort bridge;
  final AppConfig config;

  @override
  State<SmokeTestScreen> createState() => _SmokeTestScreenState();
}

class _SmokeTestScreenState extends State<SmokeTestScreen> {
  final TextEditingController _questionCtrl = TextEditingController(
    text: 'When did she last eat?',
  );

  AiAvailability? _availability;
  HybridBridgeResult? _lastResult;
  bool _running = false;
  String? _activeLabel;

  @override
  void initState() {
    super.initState();
    _checkAvailability();
  }

  @override
  void dispose() {
    _questionCtrl.dispose();
    super.dispose();
  }

  String _buildSamplePrompt(String question) {
    final buf = StringBuffer()
      ..writeln('Home time zone: Asia/Kolkata. Today is Sun 29 Nov.')
      ..writeln('Notes (time range | zone | activity | concern):');
    for (final n in AppConstants.sampleSmokeNotes) {
      buf.writeln(
        "${n['range']} | ${n['zone']} | ${n['activity']} | ${n['concern']}",
      );
    }
    buf
      ..writeln()
      ..writeln('Question: $question');
    return buf.toString();
  }

  Future<void> _checkAvailability() async {
    setState(() {
      _running = true;
      _activeLabel = 'Checking native on-device AI...';
    });
    final avail = await widget.bridge.checkAvailability();
    if (!mounted) return;
    setState(() {
      _availability = avail;
      _running = false;
      _activeLabel = null;
    });
  }

  Future<void> _runTest(String mode, String label) async {
    setState(() {
      _running = true;
      _activeLabel = label;
    });
    final res = await widget.bridge.generateAsk(
      mode: mode,
      systemInstruction: AppConstants.askSystemInstruction,
      prompt: _buildSamplePrompt(_questionCtrl.text.trim()),
      cloudModel: widget.config.cloudFastModel,
    );
    if (!mounted) return;
    setState(() {
      _lastResult = res;
      _running = false;
      _activeLabel = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    final avail = _availability;
    final res = _lastResult;

    return LookoutPageScaffold(
      title: 'Hybrid AI Smoke Test',
      body: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          16 + LookoutPageScaffold.topInset(context),
          16,
          16,
        ),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Expanded(
                        child: Text(
                          'On-device model',
                          style: LookoutTheme.sectionTitle,
                        ),
                      ),
                      TextButton.icon(
                        onPressed: _running ? null : _checkAvailability,
                        icon: const Icon(Icons.refresh, size: 18),
                        label: const Text('Recheck'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  if (avail == null)
                    const Text('Checking...')
                  else ...[
                    RouteBadge(
                      source: avail.isReady ? 'on_device' : 'blocked',
                      labelOverride:
                          '${avail.platform.toUpperCase()} · ${avail.onDeviceStatus}',
                    ),
                    const SizedBox(height: 8),
                    Text(
                      avail.reason,
                      style: const TextStyle(color: LookoutTheme.muted),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Token budget: ${avail.maxTokens} · Cloud model: ${widget.config.cloudFastModel}',
                      style: const TextStyle(
                        fontSize: 12.5,
                        color: LookoutTheme.muted,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: _questionCtrl,
            decoration: const InputDecoration(
              labelText: 'Test Question (against 5 sample home notes)',
              hintText: 'When did she last eat?',
            ),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton.icon(
                onPressed: _running
                    ? null
                    : () => _runTest(
                        'only_on_device',
                        'Running On-Device Only...',
                      ),
                icon: const Icon(Icons.memory_rounded),
                label: const Text('On-Device Only (Offline OK)'),
              ),
              OutlinedButton.icon(
                onPressed: _running
                    ? null
                    : () => _runTest(
                        'prefer_on_device',
                        'Running Hybrid (Prefer On-Device)...',
                      ),
                icon: const Icon(Icons.auto_awesome_rounded),
                label: const Text('Hybrid (Prefer On-Device)'),
              ),
              OutlinedButton.icon(
                onPressed: _running
                    ? null
                    : () => _runTest(
                        'only_in_cloud',
                        'Running Cloud Gemini (App Check)...',
                      ),
                icon: const Icon(Icons.cloud_outlined),
                label: const Text('Cloud Gemini Only'),
              ),
            ],
          ),
          const SizedBox(height: 16),
          if (_running)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20),
                child: Row(
                  children: [
                    const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2.5),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Text(
                        _activeLabel ?? 'Running...',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          if (res != null && !_running)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        RouteBadge(
                          source: res.ok ? res.source : 'blocked',
                          labelOverride: res.ok
                              ? (res.source == 'on_device'
                                    ? 'Answered on this phone'
                                    : 'Answered in the cloud')
                              : 'Failed (${res.source})',
                          latencyMs: res.latencyMs,
                        ),
                        if (res.escalationReason != null)
                          ReasonChip(reason: res.escalationReason!),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                      res.ok
                          ? res.answer
                          : 'Error: ${res.error ?? "Unknown error"}',
                      style: const TextStyle(
                        fontSize: 16,
                        height: 1.45,
                        color: LookoutTheme.ink,
                      ),
                    ),
                    if (res.noteTimes.isNotEmpty) ...[
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 6,
                        children: res.noteTimes
                            .map(
                              (t) => Chip(
                                label: Text(t),
                                visualDensity: VisualDensity.compact,
                              ),
                            )
                            .toList(),
                      ),
                    ],
                    const SizedBox(height: 8),
                    Text(
                      'model=${res.modelName ?? 'unknown'} · ok=${res.ok} · confidence=${res.confidence} · latency=${res.latencyMs}ms',
                      style: const TextStyle(
                        fontSize: 12,
                        color: LookoutTheme.muted,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 20),
          const DisclaimerFooter(),
        ],
      ),
    );
  }
}

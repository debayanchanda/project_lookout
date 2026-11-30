import 'dart:convert';
import 'package:flutter/material.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/lookout_header.dart';
import '../widgets/shared_widgets.dart';

class _StandaloneChatMessage {
  const _StandaloneChatMessage({
    required this.isUser,
    required this.text,
    this.compiled,
    this.quickReplies = const [],
  });

  final bool isUser;
  final String text;
  final CompiledRuleResult? compiled;
  final List<String> quickReplies;
}

/// Standalone conversational rule composer (used when opened from SignInScreen
/// preview outside HomeShell). Uses honest privacy guardrails without fake
/// person recognition.
class RuleComposerScreen extends StatefulWidget {
  const RuleComposerScreen({
    super.key,
    required this.compiler,
    required this.availableZones,
    this.initialText,
    this.onSaveDraft,
  });

  final RuleCompiler compiler;
  final List<String> availableZones;
  final String? initialText;
  final void Function(
    CompiledRuleResult compiled,
    bool urgent,
    int cooldownMin,
  )?
  onSaveDraft;

  @override
  State<RuleComposerScreen> createState() => _RuleComposerScreenState();
}

class _RuleComposerScreenState extends State<RuleComposerScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  final ScrollController _scrollCtrl = ScrollController();
  final List<_StandaloneChatMessage> _messages = [];

  bool _thinking = false;
  bool _proofModeOnDevice = false;
  bool _urgent = false;
  int _cooldownMin = 10;
  bool _showJson = false;

  String? _rootRuleText;
  CompiledRuleResult? _activeDraft;

  static const List<(String, String)> _starters = [
    (
      '🌙 Doorway 10pm–6am',
      'Alert me if someone enters the doorway between 10 pm and 6 am',
    ),
    (
      '⏱️ Absence 2h daytime',
      'Alert if nobody is seen in the living room for 2 hours between 8 am and 8 pm',
    ),
    (
      '📦 Holding a box',
      'Alert when someone enters the doorway holding a cardboard box',
    ),
    ('❓ Vague "at night"', 'Alert when someone enters the kitchen at night'),
  ];

  @override
  void initState() {
    super.initState();
    _messages.add(
      _StandaloneChatMessage(
        isUser: false,
        text:
            "Describe what Lookout should watch for.\n\nAvailable zones: ${widget.availableZones.join(', ')}.",
      ),
    );
    if (widget.initialText != null && widget.initialText!.trim().isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _sendMessage(widget.initialText!.trim());
      });
    }
  }

  @override
  void dispose() {
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollCtrl.hasClients) {
        _scrollCtrl.animateTo(
          _scrollCtrl.position.maxScrollExtent + 120,
          duration: const Duration(milliseconds: 260),
          curve: Curves.easeOutCubic,
        );
      }
    });
  }

  List<String> _buildQuickReplies(CompiledRuleResult res) {
    final replies = <String>[];
    final joined = res.ambiguities.join(' ').toLowerCase();
    if (joined.contains('night') ||
        joined.contains('time') ||
        joined.contains('hour')) {
      replies.addAll(const [
        'Between 22:00 and 06:00',
        'Between 21:00 and 07:00',
      ]);
    }
    if (joined.contains('zone')) {
      for (final z in widget.availableZones.take(3)) {
        replies.add('Use zone "$z"');
      }
    }
    if (joined.contains('minute') || joined.contains('duration')) {
      replies.addAll(const ['After 45 minutes', 'After 120 minutes']);
    }
    return replies;
  }

  Future<void> _sendMessage(String raw) async {
    final text = raw.trim();
    if (text.isEmpty || _thinking) return;
    _inputCtrl.clear();

    final isClarification =
        _activeDraft != null &&
        !_activeDraft!.canActivate &&
        _activeDraft!.unsupported.isEmpty &&
        _rootRuleText != null;
    final baseRequest = isClarification ? _rootRuleText! : text;
    if (!isClarification) {
      _rootRuleText = text;
      _activeDraft = null;
      _showJson = false;
    }

    setState(() {
      _messages.add(_StandaloneChatMessage(isUser: true, text: text));
      _thinking = true;
    });
    _scrollToBottom();

    final compiled = await widget.compiler.compile(
      ruleText: baseRequest,
      availableZones: widget.availableZones,
      previousDraft: isClarification ? _activeDraft : null,
      clarificationAnswer: isClarification ? text : null,
      proofModeOnDeviceOnly: _proofModeOnDevice,
    );

    if (!mounted) return;

    String reply;
    if (compiled.error != null) {
      reply =
          "I couldn't compile that right now (${compiled.error}). Try again or turn off Offline mode.";
    } else if (compiled.unsupported.isNotEmpty) {
      reply =
          "Lookout can't monitor that directly:\n${compiled.unsupported.map((u) => '• $u').join('\n')}";
    } else if (compiled.ambiguities.isNotEmpty) {
      reply =
          "Almost ready! Just clarify:\n${compiled.ambiguities.map((a) => '• $a').join('\n')}";
    } else {
      reply = "Got it — here's your compiled rule draft:";
    }

    setState(() {
      _thinking = false;
      _activeDraft = compiled;
      _messages.add(
        _StandaloneChatMessage(
          isUser: false,
          text: reply,
          compiled: compiled.error == null ? compiled : null,
          quickReplies: compiled.error == null
              ? _buildQuickReplies(compiled)
              : const [],
        ),
      );
    });
    _scrollToBottom();
  }

  @override
  Widget build(BuildContext context) {
    final showStarters = _messages.length == 1 && !_thinking;
    return LookoutPageScaffold(
      title: 'Rule Assistant',
      actions: [
        Padding(
          padding: const EdgeInsets.only(right: 12),
          child: FilterChip(
            label: const Text('Offline'),
            avatar: const Icon(Icons.memory_rounded, size: 14),
            selected: _proofModeOnDevice,
            onSelected: (v) => setState(() => _proofModeOnDevice = v),
            visualDensity: VisualDensity.compact,
          ),
        ),
      ],
      body: Column(
        children: [
          Expanded(
            child: ListView.builder(
              controller: _scrollCtrl,
              padding: EdgeInsets.fromLTRB(
                16,
                10 + LookoutPageScaffold.topInset(context),
                16,
                16,
              ),
              itemCount:
                  _messages.length +
                  (showStarters ? 1 : 0) +
                  (_thinking ? 1 : 0),
              itemBuilder: (context, index) {
                if (showStarters && index == 1) {
                  return Padding(
                    padding: const EdgeInsets.only(top: 10),
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: _starters
                          .map(
                            (pair) => ActionChip(
                              backgroundColor: LookoutTheme.cardBg,
                              label: Text(pair.$1),
                              onPressed: () => _sendMessage(pair.$2),
                            ),
                          )
                          .toList(),
                    ),
                  );
                }
                if (_thinking && index == _messages.length) {
                  return const Padding(
                    padding: EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      'Compiling on this phone...',
                      style: TextStyle(color: LookoutTheme.muted),
                    ),
                  );
                }
                final msg = _messages[index];
                final isLatest = index == _messages.length - 1;
                if (msg.isUser) {
                  return Padding(
                    padding: const EdgeInsets.only(top: 8, bottom: 6, left: 48),
                    child: Align(
                      alignment: Alignment.centerRight,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 12,
                        ),
                        decoration: BoxDecoration(
                          color: LookoutTheme.primaryDark,
                          borderRadius: BorderRadius.circular(18),
                        ),
                        child: Text(
                          msg.text,
                          style: const TextStyle(color: Colors.white),
                        ),
                      ),
                    ),
                  );
                }
                final compiled = msg.compiled;
                return Padding(
                  padding: const EdgeInsets.only(top: 6, bottom: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Container(
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: LookoutTheme.cardBg,
                          borderRadius: BorderRadius.circular(18),
                          border: Border.all(color: LookoutTheme.border),
                        ),
                        child: Text(msg.text),
                      ),
                      if (isLatest && msg.quickReplies.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 8),
                          child: Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: msg.quickReplies
                                .map(
                                  (r) => ActionChip(
                                    label: Text(r),
                                    onPressed: () => _sendMessage(r),
                                  ),
                                )
                                .toList(),
                          ),
                        ),
                      if (compiled != null && compiled.clauses.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 10),
                          child: Card(
                            child: Padding(
                              padding: const EdgeInsets.all(14),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  RouteBadge(
                                    source: compiled.source,
                                    latencyMs: compiled.latencyMs,
                                  ),
                                  const SizedBox(height: 8),
                                  Text(
                                    compiled.humanSummary,
                                    style: const TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  if (isLatest) ...[
                                    const SizedBox(height: 8),
                                    Row(
                                      children: [
                                        FilterChip(
                                          label: const Text('Urgent'),
                                          selected: _urgent,
                                          onSelected: (v) =>
                                              setState(() => _urgent = v),
                                          visualDensity: VisualDensity.compact,
                                        ),
                                        const SizedBox(width: 6),
                                        for (final m in const [5, 10, 30])
                                          Padding(
                                            padding: const EdgeInsets.only(
                                              right: 4,
                                            ),
                                            child: ChoiceChip(
                                              label: Text('${m}m'),
                                              selected: _cooldownMin == m,
                                              onSelected: (_) => setState(
                                                () => _cooldownMin = m,
                                              ),
                                              visualDensity:
                                                  VisualDensity.compact,
                                            ),
                                          ),
                                      ],
                                    ),
                                    TextButton(
                                      onPressed: () => setState(
                                        () => _showJson = !_showJson,
                                      ),
                                      child: Text(
                                        _showJson ? 'Hide JSON' : 'View JSON',
                                      ),
                                    ),
                                    if (_showJson)
                                      SelectableText(
                                        const JsonEncoder.withIndent(
                                          '  ',
                                        ).convert(compiled.toSchemaJson()),
                                        style: const TextStyle(
                                          fontFamily: 'Courier',
                                          fontSize: 11,
                                        ),
                                      ),
                                    if (compiled.canActivate) ...[
                                      const SizedBox(height: 8),
                                      SizedBox(
                                        width: double.infinity,
                                        child: FilledButton(
                                          onPressed: () {
                                            widget.onSaveDraft?.call(
                                              compiled,
                                              _urgent,
                                              _cooldownMin,
                                            );
                                            Navigator.of(context).pop(compiled);
                                          },
                                          child: const Text('Save draft'),
                                        ),
                                      ),
                                    ],
                                  ],
                                ],
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                );
              },
            ),
          ),
          Container(
            padding: EdgeInsets.fromLTRB(
              14,
              10,
              14,
              MediaQuery.of(context).padding.bottom + 10,
            ),
            decoration: const BoxDecoration(
              color: LookoutTheme.cardBg,
              border: Border(top: BorderSide(color: LookoutTheme.border)),
            ),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _inputCtrl,
                    textInputAction: TextInputAction.send,
                    onSubmitted: _sendMessage,
                    decoration: const InputDecoration(
                      hintText: 'Describe an alert rule in plain English...',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: _thinking
                      ? null
                      : () => _sendMessage(_inputCtrl.text),
                  style: FilledButton.styleFrom(
                    shape: const CircleBorder(),
                    minimumSize: const Size(46, 46),
                    padding: EdgeInsets.zero,
                  ),
                  child: const Icon(Icons.arrow_upward_rounded, size: 20),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

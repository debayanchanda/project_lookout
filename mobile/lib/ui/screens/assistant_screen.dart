import 'dart:convert';
import 'package:flutter/material.dart';
import '../../ai/ask_router.dart';
import '../../config/constants.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/local_rules_store.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/liquid_glass.dart';
import '../widgets/shared_widgets.dart';

enum AssistantMode { ask, rule }

class _AskMessage {
  const _AskMessage({required this.isUser, required this.text, this.answer});

  final bool isUser;
  final String text;
  final AnswerDoc? answer;
}

class _RuleChatMessage {
  const _RuleChatMessage({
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

/// Unified conversational "Assistant" tab with an explicit segmented switcher:
/// [ Ask about today | Create a rule ] — zero fragile intent routing, real
/// multi-turn chat for both Ask and Plain-English Rules.
class AssistantScreen extends StatefulWidget {
  const AssistantScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.notes,
    required this.rollups,
    required this.askRouter,
    required this.ruleCompiler,
    required this.localRulesStore,
    required this.modeNotifier,
    this.onSaveSyncedRule,
    this.onJumpToTime,
    this.onOpenWatching,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<NoteDoc> notes;
  final List<RollupDoc> rollups;
  final AskRouter askRouter;
  final RuleCompiler ruleCompiler;
  final LocalRulesStore localRulesStore;
  final ValueNotifier<AssistantMode> modeNotifier;
  final Future<void> Function(
    CompiledRuleResult compiled,
    bool urgent,
    int cooldownMin,
  )?
  onSaveSyncedRule;
  final ValueChanged<String>? onJumpToTime;
  final VoidCallback? onOpenWatching;

  @override
  State<AssistantScreen> createState() => _AssistantScreenState();
}

class _AssistantScreenState extends State<AssistantScreen> {
  final TextEditingController _inputCtrl = TextEditingController();
  final ScrollController _scrollCtrl = ScrollController();

  bool _proofModeOnDevice = false;
  bool _busy = false;
  bool _savingRule = false;

  // Ask thread state
  final List<_AskMessage> _askMessages = [];

  // Rule chat state
  final List<_RuleChatMessage> _ruleMessages = [];
  String? _rootRuleText;
  CompiledRuleResult? _activeDraft;
  bool _urgent = false;
  int _cooldownMin = 10;
  bool _showJson = false;

  static const List<(String, String)> _ruleStarters = [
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
    ('🚫 Guardrail test', 'Alert me if Mum did not take her pills'),
  ];

  List<String> get _zones => zoneNamesFromHome(widget.home);

  @override
  void initState() {
    super.initState();
    widget.modeNotifier.addListener(_onModeChanged);

    _askMessages.add(
      const _AskMessage(
        isUser: false,
        text:
            "Ask about meals, rest, or gaps in today's activity. Lookout uses text notes and tries this phone first.",
      ),
    );
    _ruleMessages.add(
      _RuleChatMessage(
        isUser: false,
        text:
            "Describe what Lookout should watch for. Rules can use movement, time, zones, or visible objects.\n\nZones: ${_zones.join(', ')}.",
      ),
    );
  }

  @override
  void dispose() {
    widget.modeNotifier.removeListener(_onModeChanged);
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    super.dispose();
  }

  void _onModeChanged() {
    if (mounted) {
      setState(() {});
      _scrollToBottom();
    }
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scrollCtrl.hasClients) {
        _scrollCtrl.animateTo(
          _scrollCtrl.position.maxScrollExtent + 160,
          duration: const Duration(milliseconds: 260),
          curve: Curves.easeOutCubic,
        );
      }
    });
  }

  Future<void> _handleSend(String raw) async {
    final text = raw.trim();
    if (text.isEmpty || _busy) return;
    _inputCtrl.clear();
    FocusScope.of(context).unfocus();

    if (widget.modeNotifier.value == AssistantMode.ask) {
      await _sendAsk(text);
    } else {
      await _sendRule(text);
    }
  }

  Future<void> _sendAsk(String question) async {
    setState(() {
      _askMessages.add(_AskMessage(isUser: true, text: question));
      _busy = true;
    });
    _scrollToBottom();

    final ans = await widget.askRouter.ask(
      question: question,
      notes: widget.notes,
      rollups: widget.rollups,
      homeTimezone: widget.home.timezone,
      hubStatus: widget.hubStatus,
      proofModeOnDeviceOnly: _proofModeOnDevice,
    );

    if (!mounted) return;
    setState(() {
      _busy = false;
      _askMessages.add(
        _AskMessage(isUser: false, text: ans.answer, answer: ans),
      );
    });
    _scrollToBottom();
  }

  List<String> _buildRuleQuickReplies(CompiledRuleResult res) {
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
      for (final z in _zones.take(3)) {
        replies.add('Use zone "$z"');
      }
    }
    if (joined.contains('minute') || joined.contains('duration')) {
      replies.addAll(const ['After 45 minutes', 'After 120 minutes']);
    }
    return replies;
  }

  Future<void> _sendRule(String text) async {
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
      _ruleMessages.add(_RuleChatMessage(isUser: true, text: text));
      _busy = true;
    });
    _scrollToBottom();

    final compiled = await widget.ruleCompiler.compile(
      ruleText: baseRequest,
      availableZones: _zones,
      previousDraft: isClarification ? _activeDraft : null,
      clarificationAnswer: isClarification ? text : null,
      proofModeOnDeviceOnly: _proofModeOnDevice,
    );

    if (!mounted) return;

    String replyText;
    if (compiled.error != null) {
      replyText =
          "I couldn't compile that right now (${compiled.error}). Try again or switch off Offline mode.";
    } else if (compiled.unsupported.isNotEmpty) {
      replyText =
          "Lookout can't monitor that directly:\n${compiled.unsupported.map((u) => '• $u').join('\n')}\n\nWant to set a room, time window, or doorway rule instead?";
    } else if (compiled.ambiguities.isNotEmpty) {
      replyText =
          "Almost ready — just clarify:\n${compiled.ambiguities.map((a) => '• $a').join('\n')}";
    } else {
      replyText = "Here's your compiled alert rule draft:";
    }

    setState(() {
      _busy = false;
      _activeDraft = compiled;
      _ruleMessages.add(
        _RuleChatMessage(
          isUser: false,
          text: replyText,
          compiled: compiled.error == null ? compiled : null,
          quickReplies: compiled.error == null
              ? _buildRuleQuickReplies(compiled)
              : const [],
        ),
      );
    });
    _scrollToBottom();
  }

  Future<void> _saveRuleDraft(CompiledRuleResult draft) async {
    if (!draft.canActivate || _savingRule) return;
    final syncSave = widget.onSaveSyncedRule;
    if (syncSave != null) {
      setState(() => _savingRule = true);
      try {
        await syncSave(draft, _urgent, _cooldownMin);
      } catch (e) {
        if (!mounted) return;
        setState(() => _savingRule = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not sync rule to Home Hub ($e).')),
        );
        return;
      }
      if (!mounted) return;
      setState(() {
        _savingRule = false;
        _activeDraft = null;
        _rootRuleText = null;
        _ruleMessages.add(
          const _RuleChatMessage(
            isUser: false,
            text:
                'Rule activated and synced to your Home Hub. You can pause or remove it anytime in the Watching tab.',
          ),
        );
      });
      _scrollToBottom();
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: const Text('Rule active on Home Hub.'),
          action: widget.onOpenWatching != null
              ? SnackBarAction(
                  label: 'View in Watching',
                  onPressed: widget.onOpenWatching!,
                )
              : null,
        ),
      );
      return;
    }

    await widget.localRulesStore.addRule(
      compiled: draft,
      urgent: _urgent,
      cooldownMin: _cooldownMin,
    );
    if (!mounted) return;
    setState(() {
      _activeDraft = null;
      _rootRuleText = null;
      _ruleMessages.add(
        const _RuleChatMessage(
          isUser: false,
          text:
              'Saved as a draft on this phone. You can review or toggle it anytime in the Watching tab.',
        ),
      );
    });
    _scrollToBottom();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: const Text('Rule draft saved on this phone.'),
        action: widget.onOpenWatching != null
            ? SnackBarAction(
                label: 'View in Watching',
                onPressed: widget.onOpenWatching!,
              )
            : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final mode = widget.modeNotifier.value;
    final isAsk = mode == AssistantMode.ask;
    final topPad = MediaQuery.of(context).padding.top;
    final bottomPad = MediaQuery.of(context).padding.bottom + 4;

    return Column(
      children: [
        // Choose a mode before composing.
        Padding(
          padding: EdgeInsets.fromLTRB(16, 4 + topPad, 16, 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                width: double.infinity,
                child: SegmentedButton<AssistantMode>(
                  showSelectedIcon: false,
                  style: ButtonStyle(
                    minimumSize: const WidgetStatePropertyAll(
                      Size(0, LookoutTheme.touchTarget),
                    ),
                    backgroundColor: WidgetStateProperty.resolveWith((states) {
                      if (states.contains(WidgetState.selected)) {
                        return LookoutTheme.primaryDark;
                      }
                      return LookoutTheme.cardBg;
                    }),
                    foregroundColor: WidgetStateProperty.resolveWith((states) {
                      if (states.contains(WidgetState.selected)) {
                        return Colors.white;
                      }
                      return LookoutTheme.ink;
                    }),
                    side: const WidgetStatePropertyAll(
                      BorderSide(color: LookoutTheme.border),
                    ),
                  ),
                  segments: const [
                    ButtonSegment(value: AssistantMode.ask, label: Text('Ask')),
                    ButtonSegment(
                      value: AssistantMode.rule,
                      label: Text('Create a rule'),
                    ),
                  ],
                  selected: {mode},
                  onSelectionChanged: (set) {
                    widget.modeNotifier.value = set.first;
                  },
                ),
              ),
              const SizedBox(height: 4),
              FilterChip(
                label: const Text('Offline'),
                avatar: const Icon(Icons.memory_rounded, size: 14),
                selected: _proofModeOnDevice,
                onSelected: (v) => setState(() => _proofModeOnDevice = v),
              ),
            ],
          ),
        ),

        // Chat Stream
        Expanded(child: isAsk ? _buildAskList() : _buildRuleList()),

        // Floating composer: a real Liquid Glass control above the tab bar.
        GlassContainer(
          margin: EdgeInsets.fromLTRB(14, 6, 14, bottomPad),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          shape: const LiquidRoundedSuperellipse(borderRadius: 26),
          useOwnLayer: true,
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _inputCtrl,
                  minLines: 1,
                  maxLines: 3,
                  textInputAction: TextInputAction.send,
                  onSubmitted: _handleSend,
                  decoration: InputDecoration(
                    hintText: isAsk ? 'Ask about the day' : 'Describe a rule',
                    filled: false,
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 8,
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              FilledButton(
                onPressed: _busy ? null : () => _handleSend(_inputCtrl.text),
                style: FilledButton.styleFrom(
                  shape: const CircleBorder(),
                  minimumSize: const Size(44, 44),
                  padding: EdgeInsets.zero,
                  backgroundColor: LookoutTheme.primaryDark,
                ),
                child: _busy
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(
                        Icons.arrow_upward_rounded,
                        size: 19,
                        semanticLabel: 'Send',
                      ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildAskList() {
    final showStarters = _askMessages.length == 1 && !_busy;
    return ListView.builder(
      controller: _scrollCtrl,
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
      itemCount: _askMessages.length + (showStarters ? 1 : 0) + (_busy ? 1 : 0),
      itemBuilder: (context, index) {
        if (showStarters && index == 1) {
          return Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: AppConstants.askQuickChips
                  .map(
                    (chip) => ActionChip(
                      backgroundColor: LookoutTheme.cardBg,
                      label: Text(chip),
                      onPressed: () => _handleSend(chip),
                    ),
                  )
                  .toList(),
            ),
          );
        }
        if (_busy && index == _askMessages.length) {
          return const _ThinkingBubble(label: 'Answering on this phone...');
        }
        final msg = _askMessages[index];
        return _AskBubble(message: msg, onTapTime: widget.onJumpToTime);
      },
    );
  }

  Widget _buildRuleList() {
    final showStarters = _ruleMessages.length == 1 && !_busy;
    return ListView.builder(
      controller: _scrollCtrl,
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
      itemCount:
          _ruleMessages.length + (showStarters ? 1 : 0) + (_busy ? 1 : 0),
      itemBuilder: (context, index) {
        if (showStarters && index == 1) {
          return Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: _ruleStarters
                  .map(
                    (pair) => ActionChip(
                      backgroundColor: LookoutTheme.cardBg,
                      label: Text(pair.$1),
                      onPressed: () => _handleSend(pair.$2),
                    ),
                  )
                  .toList(),
            ),
          );
        }
        if (_busy && index == _ruleMessages.length) {
          return const _ThinkingBubble(
            label: 'Compiling rule on this phone...',
          );
        }
        final msg = _ruleMessages[index];
        final isLatest = index == _ruleMessages.length - 1;
        return _RuleBubble(
          message: msg,
          isLatest: isLatest,
          urgent: _urgent,
          cooldownMin: _cooldownMin,
          showJson: _showJson,
          syncsToHub: widget.onSaveSyncedRule != null,
          savingRule: _savingRule,
          onToggleUrgent: (v) => setState(() => _urgent = v),
          onSelectCooldown: (m) => setState(() => _cooldownMin = m),
          onToggleJson: () => setState(() => _showJson = !_showJson),
          onQuickReply: _handleSend,
          onSaveDraft: _saveRuleDraft,
        );
      },
    );
  }
}

class _AskBubble extends StatelessWidget {
  const _AskBubble({required this.message, this.onTapTime});
  final _AskMessage message;
  final ValueChanged<String>? onTapTime;

  @override
  Widget build(BuildContext context) {
    if (message.isUser) {
      return _UserChatBubble(text: message.text);
    }
    final ans = message.answer;
    return Padding(
      padding: const EdgeInsets.only(top: 6, bottom: 8, right: 16),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const _BotAvatar(),
          const SizedBox(width: 8),
          Expanded(
            child: SurfaceCard(
              padding: const EdgeInsets.all(14),
              borderRadius: const BorderRadius.only(
                topLeft: Radius.circular(6),
                topRight: Radius.circular(20),
                bottomLeft: Radius.circular(20),
                bottomRight: Radius.circular(20),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    message.text,
                    style: const TextStyle(
                      fontSize: 15,
                      height: 1.45,
                      color: LookoutTheme.ink,
                    ),
                  ),
                  if (ans != null) ...[
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        RouteBadge(
                          source: ans.source,
                          labelOverride: ans.sourceLabel,
                          latencyMs: ans.latencyMs,
                        ),
                        if (ans.escalationReason != null)
                          ReasonChip(reason: ans.escalationReason!),
                      ],
                    ),
                    if (ans.noteTimes.isNotEmpty) ...[
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: ans.noteTimes
                            .map(
                              (t) => ActionChip(
                                backgroundColor: LookoutTheme.surfaceBg,
                                label: Text('Jump to $t'),
                                visualDensity: VisualDensity.compact,
                                onPressed: onTapTime != null
                                    ? () => onTapTime!(t)
                                    : null,
                              ),
                            )
                            .toList(),
                      ),
                    ],
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _RuleBubble extends StatelessWidget {
  const _RuleBubble({
    required this.message,
    required this.isLatest,
    required this.urgent,
    required this.cooldownMin,
    required this.showJson,
    required this.syncsToHub,
    required this.savingRule,
    required this.onToggleUrgent,
    required this.onSelectCooldown,
    required this.onToggleJson,
    required this.onQuickReply,
    required this.onSaveDraft,
  });

  final _RuleChatMessage message;
  final bool isLatest;
  final bool urgent;
  final int cooldownMin;
  final bool showJson;
  final bool syncsToHub;
  final bool savingRule;
  final ValueChanged<bool> onToggleUrgent;
  final ValueChanged<int> onSelectCooldown;
  final VoidCallback onToggleJson;
  final ValueChanged<String> onQuickReply;
  final ValueChanged<CompiledRuleResult> onSaveDraft;

  @override
  Widget build(BuildContext context) {
    if (message.isUser) {
      return _UserChatBubble(text: message.text);
    }

    final compiled = message.compiled;
    return Padding(
      padding: const EdgeInsets.only(top: 6, bottom: 8, right: 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const _BotAvatar(),
              const SizedBox(width: 8),
              Expanded(
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: LookoutTheme.cardBg,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(6),
                      topRight: Radius.circular(20),
                      bottomLeft: Radius.circular(20),
                      bottomRight: Radius.circular(20),
                    ),
                    border: Border.all(color: LookoutTheme.border),
                  ),
                  child: Text(
                    message.text,
                    style: const TextStyle(
                      fontSize: 14.5,
                      height: 1.45,
                      color: LookoutTheme.ink,
                    ),
                  ),
                ),
              ),
            ],
          ),
          if (isLatest && message.quickReplies.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 38, top: 8),
              child: Wrap(
                spacing: 8,
                runSpacing: 8,
                children: message.quickReplies
                    .map(
                      (reply) => ActionChip(
                        backgroundColor: LookoutTheme.cardBg,
                        label: Text(reply),
                        onPressed: () => onQuickReply(reply),
                      ),
                    )
                    .toList(),
              ),
            ),
          if (compiled != null && compiled.clauses.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 38, top: 10),
              child: Container(
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  color: LookoutTheme.cardBg,
                  borderRadius: BorderRadius.circular(20),
                  border: Border.all(
                    color: compiled.canActivate
                        ? LookoutTheme.primary
                        : LookoutTheme.border,
                    width: compiled.canActivate ? 1.5 : 1,
                  ),
                  boxShadow: LookoutTheme.softShadow,
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          compiled.canActivate
                              ? Icons.verified_rounded
                              : Icons.pending_outlined,
                          size: 17,
                          color: compiled.canActivate
                              ? LookoutTheme.ok
                              : LookoutTheme.warning,
                        ),
                        const SizedBox(width: 6),
                        Text(
                          compiled.canActivate
                              ? 'Ready to save'
                              : 'Needs detail',
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w700,
                            color: compiled.canActivate
                                ? LookoutTheme.ok
                                : LookoutTheme.warning,
                          ),
                        ),
                        const Spacer(),
                        RouteBadge(
                          source: compiled.source,
                          labelOverride: compiled.source == 'on_device'
                              ? 'On-device'
                              : 'Cloud',
                          latencyMs: compiled.latencyMs,
                        ),
                      ],
                    ),
                    const SizedBox(height: 10),
                    Text(
                      compiled.humanSummary,
                      style: const TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        height: 1.35,
                        color: LookoutTheme.ink,
                      ),
                    ),
                    const SizedBox(height: 10),
                    for (final clause in compiled.clauses)
                      Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(bottom: 6),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: LookoutTheme.surfaceBg,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(color: LookoutTheme.border),
                        ),
                        child: Column(
                          children: [
                            _ClauseMetaRow(
                              icon: Icons.sensors_rounded,
                              label: 'Trigger',
                              value: clause.eventDisplayLabel,
                            ),
                            _ClauseMetaRow(
                              icon: Icons.place_outlined,
                              label: 'Zone',
                              value: clause.zoneName ?? 'Anywhere in view',
                            ),
                            _ClauseMetaRow(
                              icon: clause.schedule.wrapsMidnight
                                  ? Icons.nightlight_outlined
                                  : Icons.schedule_rounded,
                              label: 'Schedule',
                              value: clause.schedule.displayLabel,
                            ),
                            if (clause.durationMin != null)
                              _ClauseMetaRow(
                                icon: Icons.hourglass_bottom_rounded,
                                label: 'Duration',
                                value: '${clause.durationMin} minutes',
                              ),
                            if (clause.visualQuestion != null)
                              _ClauseMetaRow(
                                icon: Icons.remove_red_eye_outlined,
                                label: 'Check',
                                value: clause.visualQuestion!,
                              ),
                            if (clause.qualifiers.isNotEmpty)
                              _ClauseMetaRow(
                                icon: Icons.tune_rounded,
                                label: 'Details',
                                value: clause.qualifiers.join(' · '),
                              ),
                          ],
                        ),
                      ),
                    if (isLatest) ...[
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          FilterChip(
                            label: const Text('Urgent'),
                            selected: urgent,
                            onSelected: onToggleUrgent,
                            visualDensity: VisualDensity.compact,
                          ),
                          const SizedBox(width: 6),
                          for (final m in const [5, 10, 30]) ...[
                            ChoiceChip(
                              label: Text('${m}m'),
                              selected: cooldownMin == m,
                              onSelected: (_) => onSelectCooldown(m),
                              visualDensity: VisualDensity.compact,
                            ),
                            const SizedBox(width: 4),
                          ],
                        ],
                      ),
                      InkWell(
                        onTap: onToggleJson,
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Row(
                            children: [
                              Icon(
                                showJson
                                    ? Icons.expand_less_rounded
                                    : Icons.code_rounded,
                                size: 15,
                                color: LookoutTheme.muted,
                              ),
                              const SizedBox(width: 5),
                              Text(
                                showJson
                                    ? 'Hide JSON schema'
                                    : 'View JSON schema',
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w600,
                                  color: LookoutTheme.muted,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      if (showJson)
                        Container(
                          width: double.infinity,
                          margin: const EdgeInsets.only(bottom: 10),
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: const Color(0xFF18181B),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: SelectableText(
                            const JsonEncoder.withIndent(
                              '  ',
                            ).convert(compiled.toSchemaJson()),
                            style: const TextStyle(
                              fontFamily: 'Courier',
                              fontSize: 11,
                              color: Color(0xFFE4E4E7),
                            ),
                          ),
                        ),
                      if (compiled.canActivate) ...[
                        const SizedBox(height: 6),
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton.icon(
                            onPressed: savingRule
                                ? null
                                : () => onSaveDraft(compiled),
                            icon: savingRule
                                ? const SizedBox(
                                    width: 16,
                                    height: 16,
                                    child: CircularProgressIndicator(
                                      strokeWidth: 2,
                                      color: Colors.white,
                                    ),
                                  )
                                : Icon(
                                    syncsToHub
                                        ? Icons.cloud_done_outlined
                                        : Icons.bookmark_add_outlined,
                                    size: 18,
                                  ),
                            label: Text(
                              savingRule
                                  ? 'Syncing to Hub…'
                                  : (syncsToHub
                                        ? 'Activate on Home Hub'
                                        : 'Save Rule Draft'),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _UserChatBubble extends StatelessWidget {
  const _UserChatBubble({required this.text});
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 8, bottom: 6, left: 48),
      child: Align(
        alignment: Alignment.centerRight,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
          decoration: const BoxDecoration(
            color: LookoutTheme.primaryDark,
            borderRadius: BorderRadius.only(
              topLeft: Radius.circular(20),
              topRight: Radius.circular(20),
              bottomLeft: Radius.circular(20),
              bottomRight: Radius.circular(6),
            ),
          ),
          child: Text(
            text,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 15,
              height: 1.4,
            ),
          ),
        ),
      ),
    );
  }
}

class _BotAvatar extends StatelessWidget {
  const _BotAvatar();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 30,
      height: 30,
      margin: const EdgeInsets.only(top: 2),
      decoration: BoxDecoration(
        color: LookoutTheme.primary.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(10),
      ),
      child: const Icon(
        Icons.auto_awesome_rounded,
        size: 16,
        color: LookoutTheme.primary,
      ),
    );
  }
}

class _ThinkingBubble extends StatelessWidget {
  const _ThinkingBubble({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          const _BotAvatar(),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: LookoutTheme.cardBg,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: LookoutTheme.border),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
                const SizedBox(width: 10),
                Text(
                  label,
                  style: const TextStyle(
                    fontSize: 13.5,
                    fontWeight: FontWeight.w600,
                    color: LookoutTheme.muted,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ClauseMetaRow extends StatelessWidget {
  const _ClauseMetaRow({
    required this.icon,
    required this.label,
    required this.value,
  });

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 15, color: LookoutTheme.muted),
          const SizedBox(width: 7),
          SizedBox(
            width: 66,
            child: Text(
              label,
              style: const TextStyle(
                fontSize: 12.5,
                color: LookoutTheme.muted,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w700,
                color: LookoutTheme.ink,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

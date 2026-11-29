import 'dart:convert';
import 'package:flutter/material.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/shared_widgets.dart';

class RuleComposerScreen extends StatefulWidget {
  const RuleComposerScreen({
    super.key,
    required this.compiler,
    required this.availableZones,
    this.initialText,
    this.onActivate,
  });

  final RuleCompiler compiler;
  final List<String> availableZones;
  final String? initialText;
  final void Function(CompiledRuleResult compiled, bool urgent, int cooldownMin)?
      onActivate;

  @override
  State<RuleComposerScreen> createState() => _RuleComposerScreenState();
}

class _RuleComposerScreenState extends State<RuleComposerScreen> {
  late final TextEditingController _ruleCtrl;
  final TextEditingController _clarifyCtrl = TextEditingController();

  bool _compiling = false;
  bool _proofModeOnDevice = false;
  bool _urgent = false;
  int _cooldownMin = 10;
  bool _showJson = false;
  CompiledRuleResult? _draft;

  static const List<(String, String)> _starterTemplates = [
    ('🌙 Doorway 10pm–6am', 'Alert me when someone enters the doorway between 10 pm and 6 am'),
    ('⏱️ Absence 2h daytime', 'Alert if nobody is seen for 2 hours between 7 am and 10 pm'),
    ('📦 Holding a box', 'Alert when someone enters the doorway holding a cardboard box'),
    ('❓ Vague "at night"', 'Alert when someone enters the kitchen at night'),
    ('🚫 Unsupported test', 'Let me know if Mum took her pills'),
  ];

  @override
  void initState() {
    super.initState();
    _ruleCtrl = TextEditingController(text: widget.initialText ?? '');
  }

  @override
  void dispose() {
    _ruleCtrl.dispose();
    _clarifyCtrl.dispose();
    super.dispose();
  }

  Future<void> _compile({String? clarification}) async {
    final text = _ruleCtrl.text.trim();
    if (text.isEmpty || _compiling) return;
    FocusScope.of(context).unfocus();

    setState(() {
      _compiling = true;
      if (clarification == null) _showJson = false;
    });

    final result = await widget.compiler.compile(
      ruleText: text,
      availableZones: widget.availableZones,
      previousDraft: clarification != null ? _draft : null,
      clarificationAnswer: clarification,
      proofModeOnDeviceOnly: _proofModeOnDevice,
    );

    if (!mounted) return;
    setState(() {
      _draft = result;
      _compiling = false;
      if (clarification != null) _clarifyCtrl.clear();
    });
  }

  List<String> _quickFixChipsFor(List<String> ambiguities) {
    final joined = ambiguities.join(' ').toLowerCase();
    final chips = <String>[];
    if (joined.contains('night') || joined.contains('time') || joined.contains('hour')) {
      chips.addAll(const ['Between 22:00 and 06:00', 'Between 21:00 and 07:00']);
    }
    if (joined.contains('zone')) {
      for (final z in widget.availableZones.take(4)) {
        chips.add('Use zone "$z"');
      }
    }
    if (joined.contains('minute') || joined.contains('duration')) {
      chips.addAll(const ['After 45 minutes', 'After 120 minutes']);
    }
    return chips;
  }

  void _activate() {
    final d = _draft;
    if (d == null || !d.canActivate) return;
    widget.onActivate?.call(d, _urgent, _cooldownMin);
    Navigator.of(context).pop(d);
  }

  @override
  Widget build(BuildContext context) {
    final draft = _draft;

    return Scaffold(
      appBar: AppBar(
        title: const Text('New Alert Rule'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: FilterChip(
              label: const Text('Offline Proof'),
              avatar: const Icon(Icons.memory_rounded, size: 15),
              selected: _proofModeOnDevice,
              onSelected: (v) => setState(() => _proofModeOnDevice = v),
              visualDensity: VisualDensity.compact,
            ),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          // Conversational Prompt Card
          Card(
            child: Padding(
              padding: const EdgeInsets.all(18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.all(8),
                        decoration: BoxDecoration(
                          color: LookoutTheme.primary.withValues(alpha: 0.1),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: const Icon(
                          Icons.auto_awesome_rounded,
                          size: 18,
                          color: LookoutTheme.primary,
                        ),
                      ),
                      const SizedBox(width: 10),
                      const Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'Describe when to alert you',
                              style: TextStyle(
                                fontSize: 16,
                                fontWeight: FontWeight.w700,
                                color: LookoutTheme.ink,
                              ),
                            ),
                            Text(
                              'Plain English · Compiles privately on this phone first',
                              style: TextStyle(
                                fontSize: 12.5,
                                color: LookoutTheme.muted,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: _ruleCtrl,
                    minLines: 2,
                    maxLines: 4,
                    textInputAction: TextInputAction.done,
                    onSubmitted: (_) => _compile(),
                    style: const TextStyle(fontSize: 15.5, height: 1.4),
                    decoration: const InputDecoration(
                      hintText:
                          'e.g. Alert me when someone enters the doorway between 10 pm and 6 am',
                    ),
                  ),
                  const SizedBox(height: 12),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: _starterTemplates.map((pair) {
                        return Padding(
                          padding: const EdgeInsets.only(right: 8),
                          child: ActionChip(
                            label: Text(pair.$1),
                            visualDensity: VisualDensity.compact,
                            onPressed: _compiling
                                ? null
                                : () {
                                    _ruleCtrl.text = pair.$2;
                                    _compile();
                                  },
                          ),
                        );
                      }).toList(),
                    ),
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          'Zones: ${widget.availableZones.join(", ")}',
                          style: const TextStyle(
                            fontSize: 12,
                            color: LookoutTheme.muted,
                          ),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      const SizedBox(width: 10),
                      FilledButton.icon(
                        onPressed: _compiling ? null : () => _compile(),
                        icon: _compiling
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.check_rounded, size: 18),
                        label: Text(_compiling ? 'Checking...' : 'Check Rule'),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),

          const SizedBox(height: 16),

          // Compiling State
          if (_compiling)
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
                        _proofModeOnDevice
                            ? 'Compiling rule strictly on this phone...'
                            : 'Understanding your rule on-device first...',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                    ),
                  ],
                ),
              ),
            ),

          // Error State
          if (!_compiling && draft != null && draft.error != null)
            Card(
              color: LookoutTheme.urgentBg,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Could not compile rule',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        color: LookoutTheme.urgent,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      draft.error!,
                      style: const TextStyle(color: LookoutTheme.ink),
                    ),
                  ],
                ),
              ),
            ),

          // Compiled Result Section
          if (!_compiling && draft != null && draft.error == null) ...[
            // Unsupported Guardrail Card
            if (draft.unsupported.isNotEmpty) ...[
              _GuardrailCard(
                reasons: draft.unsupported,
                onTrySafeExample: () {
                  _ruleCtrl.text =
                      'Alert when someone enters the kitchen between 8 am and 10 am';
                  _compile();
                },
              ),
              const SizedBox(height: 14),
            ],

            // Ambiguity Clarification Card
            if (draft.ambiguities.isNotEmpty) ...[
              _AmbiguityCard(
                questions: draft.ambiguities,
                quickChips: _quickFixChipsFor(draft.ambiguities),
                controller: _clarifyCtrl,
                onSubmitClarification: (ans) => _compile(clarification: ans),
              ),
              const SizedBox(height: 14),
            ],

            // Structured Visual Preview Card
            Card(
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(16),
                side: BorderSide(
                  color: draft.canActivate
                      ? LookoutTheme.primary
                      : LookoutTheme.border,
                  width: draft.canActivate ? 1.5 : 1,
                ),
              ),
              child: Padding(
                padding: const EdgeInsets.all(18),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          draft.canActivate
                              ? Icons.verified_rounded
                              : Icons.edit_note_rounded,
                          size: 20,
                          color: draft.canActivate
                              ? LookoutTheme.ok
                              : LookoutTheme.warning,
                        ),
                        const SizedBox(width: 8),
                        Text(
                          draft.canActivate
                              ? 'Ready to activate'
                              : 'Draft preview',
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: draft.canActivate
                                ? LookoutTheme.ok
                                : LookoutTheme.warning,
                          ),
                        ),
                        const Spacer(),
                        RouteBadge(
                          source: draft.source,
                          labelOverride: draft.source == 'on_device'
                              ? 'Compiled on phone'
                              : 'Compiled in cloud',
                          latencyMs: draft.latencyMs,
                        ),
                      ],
                    ),
                    const SizedBox(height: 12),
                    Text(
                      draft.humanSummary,
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w700,
                        height: 1.35,
                        color: LookoutTheme.ink,
                      ),
                    ),
                    if (draft.clauses.isNotEmpty) ...[
                      const SizedBox(height: 14),
                      for (final clause in draft.clauses) ...[
                        _ClauseDetailBox(clause: clause),
                        const SizedBox(height: 8),
                      ],
                    ],
                    if (draft.escalationReason != null) ...[
                      const SizedBox(height: 4),
                      ReasonChip(reason: draft.escalationReason!),
                    ],
                    const SizedBox(height: 6),
                    InkWell(
                      borderRadius: BorderRadius.circular(8),
                      onTap: () => setState(() => _showJson = !_showJson),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(vertical: 6),
                        child: Row(
                          children: [
                            Icon(
                              _showJson
                                  ? Icons.expand_less_rounded
                                  : Icons.code_rounded,
                              size: 16,
                              color: LookoutTheme.muted,
                            ),
                            const SizedBox(width: 6),
                            Text(
                              _showJson
                                  ? 'Hide structured schema'
                                  : 'Behind the scenes · View structured schema',
                              style: const TextStyle(
                                fontSize: 12.5,
                                fontWeight: FontWeight.w600,
                                color: LookoutTheme.muted,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (_showJson)
                      Container(
                        width: double.infinity,
                        margin: const EdgeInsets.only(top: 6),
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: const Color(0xFF18181B),
                          borderRadius: BorderRadius.circular(10),
                        ),
                        child: SelectableText(
                          const JsonEncoder.withIndent('  ')
                              .convert(draft.toSchemaJson()),
                          style: const TextStyle(
                            fontFamily: 'Courier',
                            fontSize: 11.5,
                            color: Color(0xFFE4E4E7),
                            height: 1.4,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 14),

            // Fine-tune & Activate Footer
            if (draft.clauses.isNotEmpty)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SwitchListTile.adaptive(
                        contentPadding: EdgeInsets.zero,
                        title: const Text(
                          'Mark as urgent alert',
                          style: TextStyle(fontWeight: FontWeight.w600),
                        ),
                        subtitle: const Text(
                          'Uses high-priority notification sound and escalation.',
                          style: TextStyle(fontSize: 12.5),
                        ),
                        value: _urgent,
                        onChanged: (v) => setState(() => _urgent = v),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        'Repeat cooldown',
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w600,
                          color: LookoutTheme.muted,
                        ),
                      ),
                      const SizedBox(height: 8),
                      SegmentedButton<int>(
                        segments: const [
                          ButtonSegment(value: 5, label: Text('5 min')),
                          ButtonSegment(value: 10, label: Text('10 min')),
                          ButtonSegment(value: 30, label: Text('30 min')),
                        ],
                        selected: {_cooldownMin},
                        onSelectionChanged: (set) =>
                            setState(() => _cooldownMin = set.first),
                      ),
                      const SizedBox(height: 16),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton.icon(
                          onPressed: draft.canActivate ? _activate : null,
                          icon: const Icon(Icons.bolt_rounded),
                          label: Text(
                            draft.canActivate
                                ? 'Activate Alert Rule'
                                : 'Resolve questions above to activate',
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ],
      ),
    );
  }
}

class _ClauseDetailBox extends StatelessWidget {
  const _ClauseDetailBox({required this.clause});

  final RuleClauseDraft clause;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: LookoutTheme.surfaceBg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: LookoutTheme.border),
      ),
      child: Column(
        children: [
          _MetaRow(
            icon: Icons.sensors_rounded,
            label: 'Trigger',
            value: clause.eventDisplayLabel,
          ),
          _MetaRow(
            icon: Icons.place_outlined,
            label: 'Zone',
            value: clause.zoneName ?? 'Anywhere in view',
          ),
          _MetaRow(
            icon: clause.schedule.wrapsMidnight
                ? Icons.nightlight_outlined
                : Icons.schedule_rounded,
            label: 'Schedule',
            value: clause.schedule.displayLabel,
          ),
          if (clause.durationMin != null)
            _MetaRow(
              icon: Icons.hourglass_bottom_rounded,
              label: 'Duration',
              value: '${clause.durationMin} minutes',
            ),
          if (clause.visualQuestion != null)
            _MetaRow(
              icon: Icons.remove_red_eye_outlined,
              label: 'Visual check',
              value: clause.visualQuestion!,
            ),
        ],
      ),
    );
  }
}

class _MetaRow extends StatelessWidget {
  const _MetaRow({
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
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 16, color: LookoutTheme.primary),
          const SizedBox(width: 8),
          SizedBox(
            width: 84,
            child: Text(
              label,
              style: const TextStyle(
                fontSize: 13,
                color: LookoutTheme.muted,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(
                fontSize: 13.5,
                color: LookoutTheme.ink,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _AmbiguityCard extends StatelessWidget {
  const _AmbiguityCard({
    required this.questions,
    required this.quickChips,
    required this.controller,
    required this.onSubmitClarification,
  });

  final List<String> questions;
  final List<String> quickChips;
  final TextEditingController controller;
  final void Function(String answer) onSubmitClarification;

  @override
  Widget build(BuildContext context) {
    return Card(
      color: LookoutTheme.warningBg,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: BorderSide(color: LookoutTheme.warning.withValues(alpha: 0.4)),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.help_outline_rounded,
                    size: 18, color: LookoutTheme.warning),
                SizedBox(width: 8),
                Text(
                  'Quick clarification needed',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: LookoutTheme.warning,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            for (final q in questions)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(
                  '• $q',
                  style: const TextStyle(
                    fontSize: 14,
                    color: LookoutTheme.ink,
                    height: 1.35,
                  ),
                ),
              ),
            if (quickChips.isNotEmpty) ...[
              const SizedBox(height: 10),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: quickChips
                    .map(
                      (c) => ActionChip(
                        backgroundColor: Colors.white,
                        label: Text(c),
                        onPressed: () => onSubmitClarification(c),
                      ),
                    )
                    .toList(),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: controller,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (v) {
                      if (v.trim().isNotEmpty) onSubmitClarification(v.trim());
                    },
                    decoration: const InputDecoration(
                      hintText: 'Or type your answer (e.g. 22:00 to 06:00)...',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: () {
                    final v = controller.text.trim();
                    if (v.isNotEmpty) onSubmitClarification(v);
                  },
                  child: const Text('Update'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _GuardrailCard extends StatelessWidget {
  const _GuardrailCard({
    required this.reasons,
    required this.onTrySafeExample,
  });

  final List<String> reasons;
  final VoidCallback onTrySafeExample;

  @override
  Widget build(BuildContext context) {
    return Card(
      color: const Color(0xFFF4F4F5),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(16),
        side: const BorderSide(color: LookoutTheme.border),
      ),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.privacy_tip_outlined,
                    size: 18, color: LookoutTheme.ink),
                SizedBox(width: 8),
                Text(
                  "What Lookout can't monitor",
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: LookoutTheme.ink,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            for (final r in reasons)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(
                  '• $r',
                  style: const TextStyle(
                    fontSize: 14,
                    color: LookoutTheme.muted,
                    height: 1.4,
                  ),
                ),
              ),
            const SizedBox(height: 10),
            OutlinedButton.icon(
              onPressed: onTrySafeExample,
              icon: const Icon(Icons.lightbulb_outline_rounded, size: 18),
              label: const Text('Try a kitchen morning rule instead'),
            ),
          ],
        ),
      ),
    );
  }
}

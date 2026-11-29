import 'package:flutter/material.dart';
import '../../ai/ask_router.dart';
import '../../ai/time_parse.dart';
import '../../config/constants.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../theme.dart';
import '../widgets/shared_widgets.dart';

class AskTimelineScreen extends StatefulWidget {
  const AskTimelineScreen({
    super.key,
    required this.home,
    required this.hubStatus,
    required this.notes,
    required this.rollups,
    required this.askRouter,
    this.onDailyBriefTap,
  });

  final HomeDoc home;
  final HubStatusDoc? hubStatus;
  final List<NoteDoc> notes;
  final List<RollupDoc> rollups;
  final AskRouter askRouter;
  final VoidCallback? onDailyBriefTap;

  @override
  State<AskTimelineScreen> createState() => _AskTimelineScreenState();
}

class _AskTimelineScreenState extends State<AskTimelineScreen> {
  final TextEditingController _ctrl = TextEditingController();
  bool _asking = false;
  bool _proofModeOnDeviceOnly = false;
  String? _lastQuestion;
  AnswerDoc? _lastAnswer;
  String? _highlightedTime;

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  Future<void> _submit(String question) async {
    final trimmed = question.trim();
    if (trimmed.isEmpty || _asking) return;
    FocusScope.of(context).unfocus();
    _ctrl.text = trimmed;
    setState(() {
      _asking = true;
      _lastQuestion = trimmed;
      _highlightedTime = null;
    });

    final ans = await widget.askRouter.ask(
      question: trimmed,
      notes: widget.notes,
      rollups: widget.rollups,
      homeTimezone: widget.home.timezone,
      hubStatus: widget.hubStatus,
      proofModeOnDeviceOnly: _proofModeOnDeviceOnly,
    );

    if (!mounted) return;
    setState(() {
      _lastAnswer = ans;
      _asking = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final answer = _lastAnswer;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 112),
      children: [
        // Elevated Conversational Ask Card
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: LookoutTheme.cardBg,
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: LookoutTheme.border),
            boxShadow: LookoutTheme.softShadow,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    width: 34,
                    height: 34,
                    decoration: BoxDecoration(
                      color: LookoutTheme.primary.withValues(alpha: 0.10),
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
                          'Ask about her day',
                          style: TextStyle(
                            fontSize: 17,
                            fontWeight: FontWeight.w800,
                            letterSpacing: -0.2,
                          ),
                        ),
                        Text(
                          'Answers on this phone first · Text notes only',
                          style: TextStyle(
                            fontSize: 12,
                            color: LookoutTheme.muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                  FilterChip(
                    label: const Text('Offline'),
                    avatar: const Icon(Icons.memory_rounded, size: 14),
                    selected: _proofModeOnDeviceOnly,
                    onSelected: (v) =>
                        setState(() => _proofModeOnDeviceOnly = v),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _ctrl,
                      textInputAction: TextInputAction.send,
                      onSubmitted: _submit,
                      decoration: const InputDecoration(
                        hintText: 'When did she last eat?',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    onPressed: _asking ? null : () => _submit(_ctrl.text),
                    style: FilledButton.styleFrom(
                      minimumSize: const Size(52, 50),
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                    ),
                    child: _asking
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.arrow_upward_rounded, size: 20),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: AppConstants.askQuickChips
                      .map(
                        (chip) => Padding(
                          padding: const EdgeInsets.only(right: 8),
                          child: ActionChip(
                            label: Text(chip),
                            visualDensity: VisualDensity.compact,
                            onPressed: _asking ? null : () => _submit(chip),
                          ),
                        ),
                      )
                      .toList(),
                ),
              ),
              if (answer != null) ...[
                const SizedBox(height: 16),
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(15),
                  decoration: BoxDecoration(
                    color: LookoutTheme.surfaceBg,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: LookoutTheme.primary.withValues(alpha: 0.25),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (_lastQuestion != null)
                        Text(
                          _lastQuestion!,
                          style: const TextStyle(
                            fontSize: 12.5,
                            fontWeight: FontWeight.w600,
                            color: LookoutTheme.muted,
                          ),
                        ),
                      const SizedBox(height: 6),
                      Text(
                        answer.answer,
                        style: const TextStyle(
                          fontSize: 15.5,
                          height: 1.45,
                          fontWeight: FontWeight.w500,
                          color: LookoutTheme.ink,
                        ),
                      ),
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          RouteBadge(
                            source: answer.source,
                            labelOverride: answer.sourceLabel,
                            latencyMs: answer.latencyMs,
                          ),
                          if (answer.escalationReason != null)
                            ReasonChip(reason: answer.escalationReason!),
                        ],
                      ),
                      if (answer.noteTimes.isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 6,
                          children: answer.noteTimes
                              .map(
                                (t) => ActionChip(
                                  backgroundColor: Colors.white,
                                  label: Text('Highlight $t'),
                                  visualDensity: VisualDensity.compact,
                                  onPressed: () =>
                                      setState(() => _highlightedTime = t),
                                ),
                              )
                              .toList(),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ],
          ),
        ),

        const SizedBox(height: 22),

        // Editorial Vertical Timeline
        Row(
          children: [
            const Text(
              "Today's Timeline",
              style: TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                letterSpacing: -0.2,
                color: LookoutTheme.ink,
              ),
            ),
            const Spacer(),
            if (widget.onDailyBriefTap != null)
              TextButton.icon(
                onPressed: widget.onDailyBriefTap,
                icon: const Icon(Icons.summarize_rounded, size: 17),
                label: const Text('Daily Brief'),
              )
            else
              Text(
                '${widget.notes.length} notes · ${widget.home.timezone}',
                style: const TextStyle(
                  fontSize: 12.5,
                  fontWeight: FontWeight.w600,
                  color: LookoutTheme.muted,
                ),
              ),
          ],
        ),
        const SizedBox(height: 12),

        if (widget.notes.isEmpty)
          const EmptyStateCard(
            icon: Icons.event_note_outlined,
            title: 'No activity notes yet',
            subtitle:
                'As the Home Hub observes activity, text-only notes will stream here.',
          )
        else
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            decoration: BoxDecoration(
              color: LookoutTheme.cardBg,
              borderRadius: BorderRadius.circular(20),
              border: Border.all(color: LookoutTheme.border),
              boxShadow: LookoutTheme.softShadow,
            ),
            child: Column(
              children: List.generate(widget.notes.length, (i) {
                final note = widget.notes[i];
                final isLast = i == widget.notes.length - 1;
                final start =
                    formatHomeHhMm(note.detectedAtMs, widget.home.timezone);
                final end =
                    formatHomeHhMm(note.untilAtMs, widget.home.timezone);
                final rangeStr = start == end ? start : '$start–$end';
                final highlighted = _highlightedTime != null &&
                    rangeStr.contains(_highlightedTime!);
                final dotColor = note.concern == 'high'
                    ? LookoutTheme.urgent
                    : (note.concern == 'low'
                        ? LookoutTheme.warning
                        : LookoutTheme.primary);

                return AnimatedContainer(
                  duration: const Duration(milliseconds: 220),
                  padding: EdgeInsets.only(
                    top: i == 0 ? 0 : 8,
                    bottom: isLast ? 0 : 12,
                    left: highlighted ? 8 : 0,
                    right: highlighted ? 8 : 0,
                  ),
                  decoration: BoxDecoration(
                    color: highlighted ? LookoutTheme.okBg : Colors.transparent,
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: IntrinsicHeight(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        SizedBox(
                          width: 22,
                          child: Column(
                            children: [
                              const SizedBox(height: 4),
                              Container(
                                width: 10,
                                height: 10,
                                decoration: BoxDecoration(
                                  color: dotColor,
                                  shape: BoxShape.circle,
                                ),
                              ),
                              if (!isLast)
                                Expanded(
                                  child: Container(
                                    width: 1.5,
                                    margin: const EdgeInsets.only(top: 4),
                                    color: LookoutTheme.border,
                                  ),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Text(
                                    rangeStr,
                                    style: const TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w700,
                                      color: LookoutTheme.primary,
                                      fontFeatures: [
                                        FontFeature.tabularFigures()
                                      ],
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 7,
                                      vertical: 2,
                                    ),
                                    decoration: BoxDecoration(
                                      color: LookoutTheme.surfaceBg,
                                      borderRadius: BorderRadius.circular(6),
                                    ),
                                    child: Text(
                                      note.zone ?? 'home',
                                      style: const TextStyle(
                                        fontSize: 11,
                                        fontWeight: FontWeight.w600,
                                        color: LookoutTheme.muted,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 3),
                              Text(
                                note.activity,
                                style: const TextStyle(
                                  fontSize: 15,
                                  fontWeight: FontWeight.w700,
                                  color: LookoutTheme.ink,
                                ),
                              ),
                              if (note.summary.isNotEmpty &&
                                  note.summary != note.activity) ...[
                                const SizedBox(height: 2),
                                Text(
                                  note.summary,
                                  style: const TextStyle(
                                    fontSize: 13.5,
                                    color: LookoutTheme.muted,
                                    height: 1.35,
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              }),
            ),
          ),
      ],
    );
  }
}

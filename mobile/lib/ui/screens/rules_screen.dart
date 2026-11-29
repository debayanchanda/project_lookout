import 'package:flutter/material.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/shared_widgets.dart';
import 'rule_composer_screen.dart';

class _LocalCustomRule {
  _LocalCustomRule({
    required this.id,
    required this.compiled,
    required this.urgent,
    required this.cooldownMin,
  });

  final String id;
  final CompiledRuleResult compiled;
  final bool urgent;
  final int cooldownMin;
  bool active = true;
}

class RulesScreen extends StatefulWidget {
  const RulesScreen({
    super.key,
    required this.compiler,
    this.home,
    this.syncedRules = const [],
    this.standalonePreview = false,
  });

  final RuleCompiler compiler;
  final HomeDoc? home;
  final List<RuleDoc> syncedRules;
  final bool standalonePreview;

  @override
  State<RulesScreen> createState() => _RulesScreenState();
}

class _RulesScreenState extends State<RulesScreen> {
  final List<_LocalCustomRule> _localRules = [];

  List<String> get _zones => zoneNamesFromHome(widget.home);

  Future<void> _openComposer({String? initialText}) async {
    await Navigator.of(context).push<CompiledRuleResult>(
      MaterialPageRoute(
        builder: (_) => RuleComposerScreen(
          compiler: widget.compiler,
          availableZones: _zones,
          initialText: initialText,
          onActivate: (compiled, urgent, cooldownMin) {
            setState(() {
              _localRules.insert(
                0,
                _LocalCustomRule(
                  id: 'local_${DateTime.now().millisecondsSinceEpoch}',
                  compiled: compiled,
                  urgent: urgent,
                  cooldownMin: cooldownMin,
                ),
              );
            });
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  'Rule activated (${compiled.source == "on_device" ? "compiled on this phone" : "compiled in cloud"}).',
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final totalCustom = widget.syncedRules.length + _localRules.length;

    final body = ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 112),
      children: [
        // Hero Banner Card
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              colors: [LookoutTheme.primaryDark, LookoutTheme.primary],
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
            borderRadius: BorderRadius.circular(18),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                        horizontal: 10, vertical: 5),
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.16),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: const Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.memory_rounded,
                            size: 14, color: Colors.white),
                        SizedBox(width: 6),
                        Text(
                          'On-device rule compiler',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              const Text(
                'What Lookout watches for',
                style: TextStyle(
                  color: Colors.white,
                  fontSize: 20,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.3,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                '3 built-in safety rules always on · $totalCustom custom ${totalCustom == 1 ? "rule" : "rules"}',
                style: TextStyle(
                  color: Colors.white.withValues(alpha: 0.88),
                  fontSize: 13.5,
                ),
              ),
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: () => _openComposer(),
                style: FilledButton.styleFrom(
                  backgroundColor: Colors.white,
                  foregroundColor: LookoutTheme.primaryDark,
                ),
                icon: const Icon(Icons.add_rounded),
                label: const Text('Create Plain-English Alert Rule'),
              ),
            ],
          ),
        ),

        const SizedBox(height: 20),

        // Always-On Built-In Protections
        const Text(
          'Always-On Safety Protections',
          style: TextStyle(
            fontSize: 15,
            fontWeight: FontWeight.w700,
            color: LookoutTheme.ink,
          ),
        ),
        const SizedBox(height: 8),
        const Card(
          child: Column(
            children: [
              _BuiltInRuleTile(
                icon: Icons.personal_injury_outlined,
                title: 'Possible fall',
                subtitle: 'Always active · Instant movement detection + 2 min backstop',
              ),
              Divider(height: 1, indent: 56),
              _BuiltInRuleTile(
                icon: Icons.front_hand_outlined,
                title: 'Help gesture',
                subtitle: 'Always active · Both wrists raised above shoulders for 3 s',
              ),
              Divider(height: 1, indent: 56),
              _BuiltInRuleTile(
                icon: Icons.wifi_off_rounded,
                title: 'Home Hub offline',
                subtitle: 'Always active · Alerts after 2 min without heartbeat',
              ),
            ],
          ),
        ),

        const SizedBox(height: 22),

        // Custom Rules Section
        Row(
          children: [
            const Expanded(
              child: Text(
                'Your Custom Rules',
                style: TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w700,
                  color: LookoutTheme.ink,
                ),
              ),
            ),
            TextButton.icon(
              onPressed: () => _openComposer(),
              icon: const Icon(Icons.add_rounded, size: 18),
              label: const Text('Add'),
            ),
          ],
        ),
        const SizedBox(height: 6),

        if (_localRules.isEmpty && widget.syncedRules.isEmpty)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                children: [
                  const Icon(
                    Icons.auto_awesome_outlined,
                    size: 32,
                    color: LookoutTheme.primary,
                  ),
                  const SizedBox(height: 10),
                  const Text(
                    'No custom rules yet',
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 4),
                  const Text(
                    'Describe a routine or doorway check in plain English — no setup menus or YAML.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 13.5,
                      color: LookoutTheme.muted,
                      height: 1.4,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    alignment: WrapAlignment.center,
                    children: [
                      ActionChip(
                        label: const Text('Doorway 10pm–6am'),
                        onPressed: () => _openComposer(
                          initialText:
                              'Alert me when someone enters the doorway between 10 pm and 6 am',
                        ),
                      ),
                      ActionChip(
                        label: const Text('Not seen for 2h'),
                        onPressed: () => _openComposer(
                          initialText:
                              'Alert if nobody is seen for 2 hours between 7 am and 10 pm',
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          )
        else ...[
          for (final r in _localRules)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Card(
                child: Padding(
                  padding: const EdgeInsets.all(14),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              r.compiled.humanSummary,
                              style: TextStyle(
                                fontSize: 15.5,
                                fontWeight: FontWeight.w700,
                                color: r.active
                                    ? LookoutTheme.ink
                                    : LookoutTheme.muted,
                              ),
                            ),
                          ),
                          Switch.adaptive(
                            value: r.active,
                            onChanged: (v) => setState(() => r.active = v),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          if (r.compiled.clauses.isNotEmpty) ...[
                            _SmallTag(
                              icon: Icons.place_outlined,
                              text: r.compiled.clauses.first.zoneName ??
                                  'Any zone',
                            ),
                            _SmallTag(
                              icon: Icons.schedule_rounded,
                              text: r.compiled.clauses.first.schedule
                                  .displayLabel,
                            ),
                          ],
                          RouteBadge(
                            source: r.compiled.source,
                            labelOverride: r.compiled.source == 'on_device'
                                ? 'On-device'
                                : 'Cloud',
                            latencyMs: r.compiled.latencyMs,
                          ),
                          if (r.urgent)
                            const _SmallTag(
                              icon: Icons.priority_high_rounded,
                              text: 'Urgent',
                            ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      Row(
                        children: [
                          const Expanded(
                            child: Text(
                              'Saved on device · Syncs when rule writes are enabled',
                              style: TextStyle(
                                fontSize: 11.5,
                                color: LookoutTheme.muted,
                              ),
                            ),
                          ),
                          IconButton(
                            tooltip: 'Delete rule',
                            icon: const Icon(Icons.delete_outline_rounded,
                                size: 20, color: LookoutTheme.muted),
                            onPressed: () =>
                                setState(() => _localRules.remove(r)),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          for (final synced in widget.syncedRules)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Card(
                child: ListTile(
                  title: Text(
                    synced.humanSummary,
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                  subtitle: Text(
                    'Synced from home · ${synced.state} · ${synced.cooldownMin}m cooldown',
                  ),
                  trailing: Icon(
                    synced.state == 'active'
                        ? Icons.check_circle_rounded
                        : Icons.pause_circle_outline_rounded,
                    color: synced.state == 'active'
                        ? LookoutTheme.ok
                        : LookoutTheme.muted,
                  ),
                ),
              ),
            ),
        ],
        const SizedBox(height: 12),
        const DisclaimerFooter(),
      ],
    );

    if (widget.standalonePreview) {
      return Scaffold(
        appBar: AppBar(title: const Text('Alert Rules')),
        body: body,
      );
    }
    return body;
  }
}

class _BuiltInRuleTile extends StatelessWidget {
  const _BuiltInRuleTile({
    required this.icon,
    required this.title,
    required this.subtitle,
  });

  final IconData icon;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      leading: Container(
        width: 38,
        height: 38,
        decoration: BoxDecoration(
          color: LookoutTheme.okBg,
          borderRadius: BorderRadius.circular(10),
        ),
        child: Icon(icon, size: 20, color: LookoutTheme.ok),
      ),
      title: Text(
        title,
        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
      ),
      subtitle: Text(
        subtitle,
        style: const TextStyle(fontSize: 12.5, color: LookoutTheme.muted),
      ),
      trailing: const Tooltip(
        message: 'Built-in safety protection (always active)',
        child: Icon(Icons.lock_outline_rounded,
            size: 18, color: LookoutTheme.muted),
      ),
    );
  }
}

class _SmallTag extends StatelessWidget {
  const _SmallTag({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: LookoutTheme.surfaceBg,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: LookoutTheme.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: LookoutTheme.muted),
          const SizedBox(width: 4),
          Text(
            text,
            style: const TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: LookoutTheme.ink,
            ),
          ),
        ],
      ),
    );
  }
}

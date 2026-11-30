import 'package:flutter/material.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/local_rules_store.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/liquid_glass.dart';
import '../widgets/shared_widgets.dart';
import 'rule_composer_screen.dart';

/// "Watching" tab: Built-in always-on protections + synced Hub rules + persisted
/// on-device rule drafts (SharedPreferences via LocalRulesStore).
class RulesScreen extends StatelessWidget {
  const RulesScreen({
    super.key,
    required this.compiler,
    required this.localRulesStore,
    this.home,
    this.syncedRules = const [],
    this.standalonePreview = false,
    this.onCreateRuleTap,
    this.onEditZonesTap,
  });

  final RuleCompiler compiler;
  final LocalRulesStore localRulesStore;
  final HomeDoc? home;
  final List<RuleDoc> syncedRules;
  final bool standalonePreview;
  final VoidCallback? onCreateRuleTap;
  final VoidCallback? onEditZonesTap;

  Future<void> _openStandaloneComposer(BuildContext context) async {
    await Navigator.of(context).push<CompiledRuleResult>(
      MaterialPageRoute(
        builder: (_) => RuleComposerScreen(
          compiler: compiler,
          availableZones: zoneNamesFromHome(home),
          onSaveDraft: (compiled, urgent, cooldownMin) async {
            await localRulesStore.addRule(
              compiled: compiled,
              urgent: urgent,
              cooldownMin: cooldownMin,
            );
            if (!context.mounted) return;
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  'Rule draft saved on this phone (${compiled.source == "on_device" ? "compiled on-device" : "compiled in cloud"}).',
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
    final handleCreate =
        onCreateRuleTap ?? () => _openStandaloneComposer(context);

    final body = ListenableBuilder(
      listenable: localRulesStore,
      builder: (context, _) {
        final drafts = localRulesStore.rules;
        final totalCustom = syncedRules.length + drafts.length;

        return ListView(
          padding: EdgeInsets.fromLTRB(
            16,
            8 + MediaQuery.paddingOf(context).top,
            16,
            16 + MediaQuery.paddingOf(context).bottom,
          ),
          children: [
            // Hero Summary Card
            Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [LookoutTheme.primaryDark, LookoutTheme.primaryDeep],
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                ),
                borderRadius: BorderRadius.circular(24),
                boxShadow: LookoutTheme.softShadow,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 10,
                      vertical: 5,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: const Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.shield_outlined,
                          size: 13,
                          color: Colors.white,
                        ),
                        SizedBox(width: 6),
                        Text(
                          'Privacy-first · Zone & movement rules only',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 12),
                  const Text(
                    'What Lookout watches for',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 21,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.4,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '3 always-on protections · $totalCustom custom ${totalCustom == 1 ? "rule" : "rules"}',
                    style: TextStyle(
                      color: Colors.white.withValues(alpha: 0.85),
                      fontSize: 13.5,
                    ),
                  ),
                  const SizedBox(height: 14),
                  FilledButton.icon(
                    onPressed: handleCreate,
                    style: FilledButton.styleFrom(
                      backgroundColor: Colors.white,
                      foregroundColor: LookoutTheme.primaryDark,
                      minimumSize: const Size(double.infinity, 46),
                    ),
                    icon: const Icon(Icons.auto_awesome_rounded, size: 18),
                    label: const Text('Create a Plain-English Rule'),
                  ),
                  if (onEditZonesTap != null) ...[
                    const SizedBox(height: 8),
                    OutlinedButton.icon(
                      onPressed: onEditZonesTap,
                      style: OutlinedButton.styleFrom(
                        backgroundColor: Colors.white.withValues(alpha: 0.14),
                        foregroundColor: Colors.white,
                        side: BorderSide(
                          color: Colors.white.withValues(alpha: 0.35),
                        ),
                        minimumSize: const Size(double.infinity, 44),
                      ),
                      icon: const Icon(Icons.videocam_outlined, size: 18),
                      label: Text('Room Zones (${home?.zones.length ?? 0})'),
                    ),
                  ],
                ],
              ),
            ),

            const SizedBox(height: 20),

            // Always-On Built-In Protections
            const Text(
              'Always-On Safety Protections',
              style: TextStyle(
                fontSize: 15.5,
                fontWeight: FontWeight.w800,
                color: LookoutTheme.ink,
              ),
            ),
            const SizedBox(height: 8),
            const SurfaceCard(
              padding: EdgeInsets.zero,
              child: Column(
                children: [
                  _BuiltInRuleTile(
                    icon: Icons.personal_injury_outlined,
                    title: 'Possible fall',
                    subtitle:
                        'Always active · Instant movement detection + 2 min backstop',
                  ),
                  Divider(height: 1, indent: 56),
                  _BuiltInRuleTile(
                    icon: Icons.front_hand_outlined,
                    title: 'Help gesture',
                    subtitle:
                        'Always active · Both wrists raised above shoulders for 3 s',
                  ),
                  Divider(height: 1, indent: 56),
                  _BuiltInRuleTile(
                    icon: Icons.wifi_off_rounded,
                    title: 'Home Hub offline',
                    subtitle:
                        'Always active · Alerts after 2 min without heartbeat',
                  ),
                ],
              ),
            ),

            const SizedBox(height: 20),

            // Custom Rules Section
            Row(
              children: [
                const Expanded(
                  child: Text(
                    'Your Custom Rules',
                    style: TextStyle(
                      fontSize: 15.5,
                      fontWeight: FontWeight.w800,
                      color: LookoutTheme.ink,
                    ),
                  ),
                ),
                TextButton.icon(
                  onPressed: handleCreate,
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: const Text('New rule'),
                ),
              ],
            ),
            const SizedBox(height: 6),

            if (drafts.isEmpty && syncedRules.isEmpty)
              const SurfaceCard(
                padding: EdgeInsets.all(20),
                child: Column(
                  children: [
                    Icon(
                      Icons.chat_outlined,
                      size: 30,
                      color: LookoutTheme.primary,
                    ),
                    SizedBox(height: 10),
                    Text(
                      'No custom rules yet',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    SizedBox(height: 4),
                    Text(
                      'Chat with Lookout in plain English to create doorway, room, or absence alerts.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 13.5,
                        color: LookoutTheme.muted,
                        height: 1.4,
                      ),
                    ),
                  ],
                ),
              )
            else ...[
              for (final r in drafts)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: SurfaceCard(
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
                              onChanged: (v) =>
                                  localRulesStore.toggleRule(r.id, v),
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
                                icon: Icons.sensors_rounded,
                                text:
                                    r.compiled.clauses.first.eventDisplayLabel,
                              ),
                              _SmallTag(
                                icon: Icons.place_outlined,
                                text:
                                    r.compiled.clauses.first.zoneName ??
                                    'Any zone',
                              ),
                              _SmallTag(
                                icon: Icons.schedule_rounded,
                                text: r
                                    .compiled
                                    .clauses
                                    .first
                                    .schedule
                                    .displayLabel,
                              ),
                              for (final q
                                  in r.compiled.clauses.first.qualifiers)
                                _SmallTag(icon: Icons.tune_rounded, text: q),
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
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            const Expanded(
                              child: Text(
                                'Saved on this phone · Draft (not yet sent to Hub)',
                                style: TextStyle(
                                  fontSize: 12,
                                  color: LookoutTheme.muted,
                                ),
                              ),
                            ),
                            IconButton(
                              tooltip: 'Delete rule draft',
                              icon: const Icon(
                                Icons.delete_outline_rounded,
                                size: 20,
                                color: LookoutTheme.muted,
                              ),
                              onPressed: () => localRulesStore.deleteRule(r.id),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              for (final synced in syncedRules)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: SurfaceCard(
                    padding: EdgeInsets.zero,
                    child: ListTile(
                      title: Text(
                        synced.humanSummary,
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                      subtitle: Text(
                        'Active on Home Hub · ${synced.state} · ${synced.cooldownMin}m cooldown',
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
      },
    );

    if (standalonePreview) {
      final mq = MediaQuery.of(context);
      return GlassScaffold(
        background: const LookoutGlassBackground(),
        statusBarStyle: GlassStatusBarStyle.auto,
        appBar: GlassAppBar(
          title: const Text('Watching'),
          leading: GlassIconButton(
            size: 38,
            semanticLabel: 'Back',
            onPressed: () => Navigator.of(context).maybePop(),
            icon: const Icon(Icons.arrow_back_ios_new_rounded),
          ),
        ),
        body: Material(
          type: MaterialType.transparency,
          child: MediaQuery(
            data: mq.copyWith(
              padding: mq.padding.copyWith(top: mq.padding.top + 44),
            ),
            child: body,
          ),
        ),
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
        child: Icon(
          Icons.lock_outline_rounded,
          size: 18,
          color: LookoutTheme.muted,
        ),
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

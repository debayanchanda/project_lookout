import 'package:flutter/material.dart';
import '../../models/home.dart';
import '../../models/timeline.dart';
import '../../rules/local_rules_store.dart';
import '../../rules/rule_compiler.dart';
import '../theme.dart';
import '../widgets/liquid_glass.dart';
import '../widgets/lookout_header.dart';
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
    this.onToggleSyncedRule,
    this.onDeleteSyncedRule,
    this.onPromoteDraftToHub,
  });

  final RuleCompiler compiler;
  final LocalRulesStore localRulesStore;
  final HomeDoc? home;
  final List<RuleDoc> syncedRules;
  final bool standalonePreview;
  final VoidCallback? onCreateRuleTap;
  final VoidCallback? onEditZonesTap;
  final Future<void> Function(RuleDoc rule, bool active)? onToggleSyncedRule;
  final Future<void> Function(RuleDoc rule)? onDeleteSyncedRule;
  final Future<void> Function(SavedLocalRule draft)? onPromoteDraftToHub;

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
                  const Text(
                    'Safety rules',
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
                    label: const Text('Create a rule'),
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
              'Always on',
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
                    subtitle: 'Detects possible falls from movement.',
                  ),
                  Divider(height: 1, indent: 56),
                  _BuiltInRuleTile(
                    icon: Icons.front_hand_outlined,
                    title: 'Help gesture',
                    subtitle:
                        'Both wrists raised above shoulders for 3 seconds.',
                  ),
                  Divider(height: 1, indent: 56),
                  _BuiltInRuleTile(
                    icon: Icons.wifi_off_rounded,
                    title: 'Home Hub offline',
                    subtitle: 'Alerts after 2 minutes without a connection.',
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
                    'Custom rules',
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
                      'Create alerts for doorways, rooms, or absences.',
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
                            if (onPromoteDraftToHub != null &&
                                r.compiled.canActivate)
                              TextButton.icon(
                                onPressed: () async {
                                  try {
                                    await onPromoteDraftToHub!(r);
                                    await localRulesStore.deleteRule(r.id);
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      const SnackBar(
                                        content: Text(
                                          'Rule synced to Home Hub.',
                                        ),
                                      ),
                                    );
                                  } catch (e) {
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text(
                                          'Could not sync rule ($e).',
                                        ),
                                      ),
                                    );
                                  }
                                },
                                icon: const Icon(
                                  Icons.cloud_upload_outlined,
                                  size: 16,
                                ),
                                label: const Text('Sync'),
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
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                synced.humanSummary,
                                style: TextStyle(
                                  fontSize: 15.5,
                                  fontWeight: FontWeight.w700,
                                  color: synced.isActive
                                      ? LookoutTheme.ink
                                      : LookoutTheme.muted,
                                ),
                              ),
                            ),
                            if (onToggleSyncedRule != null && !synced.locked)
                              Switch.adaptive(
                                value: synced.isActive,
                                onChanged: (v) async {
                                  try {
                                    await onToggleSyncedRule!(synced, v);
                                  } catch (e) {
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text(
                                          'Could not update rule ($e).',
                                        ),
                                      ),
                                    );
                                  }
                                },
                              )
                            else
                              Icon(
                                synced.isActive
                                    ? Icons.check_circle_rounded
                                    : Icons.pause_circle_outline_rounded,
                                color: synced.isActive
                                    ? LookoutTheme.ok
                                    : LookoutTheme.muted,
                              ),
                          ],
                        ),
                        if (synced.clauses.isNotEmpty || synced.urgent) ...[
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 6,
                            runSpacing: 6,
                            children: [
                              for (final clause in synced.clauses) ...[
                                _SmallTag(
                                  icon: Icons.sensors_rounded,
                                  text: clause.eventDisplayLabel,
                                ),
                                _SmallTag(
                                  icon: Icons.place_outlined,
                                  text: clause.zoneName ?? 'Any area',
                                ),
                                _SmallTag(
                                  icon: Icons.schedule_rounded,
                                  text: clause.schedule.displayLabel,
                                ),
                                for (final q in clause.qualifiers)
                                  _SmallTag(icon: Icons.tune_rounded, text: q),
                              ],
                              if (synced.urgent)
                                const _SmallTag(
                                  icon: Icons.priority_high_rounded,
                                  text: 'Urgent',
                                ),
                            ],
                          ),
                        ],
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                'Synced with Home Hub · ${synced.state} · ${synced.cooldownMin}m cooldown',
                                style: const TextStyle(
                                  fontSize: 12,
                                  color: LookoutTheme.muted,
                                ),
                              ),
                            ),
                            if (onDeleteSyncedRule != null &&
                                !synced.locked &&
                                !synced.builtIn)
                              IconButton(
                                tooltip: 'Delete rule',
                                icon: const Icon(
                                  Icons.delete_outline_rounded,
                                  size: 20,
                                  color: LookoutTheme.muted,
                                ),
                                onPressed: () async {
                                  try {
                                    await onDeleteSyncedRule!(synced);
                                  } catch (e) {
                                    if (!context.mounted) return;
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                        content: Text(
                                          'Could not delete rule ($e).',
                                        ),
                                      ),
                                    );
                                  }
                                },
                              ),
                          ],
                        ),
                      ],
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
        topEdgeFade: true,
        topEdgeFadeExtent: 12,
        appBar: LookoutGlassAppBar(
          title: LookoutTitlePill(title: 'Watching'),
          leading: GlassIconButton(
            size: LookoutTheme.touchTarget,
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

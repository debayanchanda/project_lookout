import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../../demo/demo_home_data.dart';
import '../../models/home.dart';
import '../../services/pairing_service.dart';
import '../theme.dart';
import 'liquid_glass.dart';

class FamilyContactsCard extends StatefulWidget {
  const FamilyContactsCard({
    super.key,
    required this.home,
    required this.contacts,
    required this.pairingService,
    this.demoController,
  });

  final HomeDoc home;
  final List<ContactDoc> contacts;
  final PairingService pairingService;
  final DemoHomeController? demoController;

  @override
  State<FamilyContactsCard> createState() => _FamilyContactsCardState();
}

class _FamilyContactsCardState extends State<FamilyContactsCard> {
  String? _sendingContactId;
  bool _generatingInvite = false;

  Future<void> _sendTest(ContactDoc contact) async {
    if (widget.demoController != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Preview test alert sent to ${contact.name} (${contact.isMain ? "Main" : "Backup"}).',
          ),
        ),
      );
      return;
    }

    setState(() => _sendingContactId = contact.id);
    try {
      await widget.pairingService.sendTestAlert(
        homeId: widget.home.id,
        contactId: contact.id,
      );
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('Test alert sent to ${contact.name}.')),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _sendingContactId = null);
    }
  }

  Future<void> _inviteSibling() async {
    if (widget.demoController != null) {
      _showInviteDialog(code: '482915', isPreview: true);
      return;
    }

    setState(() => _generatingInvite = true);
    try {
      final created = await widget.pairingService.createCaregiverCode(
        widget.home.id,
      );
      if (!mounted) return;
      _showInviteDialog(code: created.code, isPreview: false);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _generatingInvite = false);
    }
  }

  void _showInviteDialog({required String code, required bool isPreview}) {
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
        title: const Text(
          'Invite Family Caregiver',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              isPreview
                  ? 'In a connected home, share this 15-minute single-use code with another family member:'
                  : 'Share this single-use code (valid for 15 minutes) with another family member:',
              style: const TextStyle(color: LookoutTheme.muted, height: 1.4),
            ),
            const SizedBox(height: 16),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 16),
              decoration: BoxDecoration(
                color: LookoutTheme.surfaceBg,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: LookoutTheme.border),
              ),
              child: Text(
                code,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 30,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 8,
                  color: LookoutTheme.primaryDark,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () {
              Clipboard.setData(ClipboardData(text: code));
              Navigator.of(ctx).pop();
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('Pairing code copied.')),
              );
            },
            child: const Text('Copy Code'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Done'),
          ),
        ],
      ),
    );
  }

  Future<void> _showAddPreviewContact() async {
    final demo = widget.demoController;
    if (demo == null) return;
    final nameCtrl = TextEditingController();
    final emailCtrl = TextEditingController();
    String role = 'backup';

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (modalCtx, setModal) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            6,
            20,
            MediaQuery.of(modalCtx).viewInsets.bottom + 24,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Add Family Contact',
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: nameCtrl,
                decoration: const InputDecoration(
                  labelText: 'Name',
                  hintText: 'e.g. Rohan (Brother)',
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: emailCtrl,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(
                  labelText: 'Email (optional)',
                  hintText: 'rohan@example.com',
                ),
              ),
              const SizedBox(height: 12),
              SegmentedButton<String>(
                segments: const [
                  ButtonSegment(value: 'main', label: Text('Main (0 min)')),
                  ButtonSegment(value: 'backup', label: Text('Backup (5 min)')),
                ],
                selected: {role},
                onSelectionChanged: (s) => setModal(() => role = s.first),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () {
                    if (nameCtrl.text.trim().isEmpty) return;
                    demo.addPreviewContact(
                      name: nameCtrl.text,
                      role: role,
                      email: emailCtrl.text,
                    );
                    Navigator.of(modalCtx).pop();
                  },
                  child: const Text('Add to Escalation Chain'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    nameCtrl.dispose();
    emailCtrl.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SurfaceCard(
      padding: const EdgeInsets.all(18),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 36,
                height: 36,
                decoration: BoxDecoration(
                  color: LookoutTheme.primary.withValues(alpha: 0.10),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: const Icon(
                  Icons.groups_2_outlined,
                  size: 20,
                  color: LookoutTheme.primary,
                ),
              ),
              const SizedBox(width: 12),
              const Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Family & Escalation Chain',
                      style: TextStyle(
                        fontSize: 16.5,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    Text(
                      'Urgent alerts never give up until acknowledged',
                      style: TextStyle(fontSize: 12, color: LookoutTheme.muted),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 14),

          // 3-step visual escalation timeline
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: LookoutTheme.surfaceBg,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: LookoutTheme.border),
            ),
            child: const Row(
              children: [
                Expanded(
                  child: _EscalationStep(
                    time: '0 min',
                    label: 'Main',
                    active: true,
                  ),
                ),
                Icon(
                  Icons.arrow_forward_rounded,
                  size: 14,
                  color: LookoutTheme.muted,
                ),
                Expanded(
                  child: _EscalationStep(
                    time: '2 min',
                    label: 'Re-send',
                    active: false,
                  ),
                ),
                Icon(
                  Icons.arrow_forward_rounded,
                  size: 14,
                  color: LookoutTheme.muted,
                ),
                Expanded(
                  child: _EscalationStep(
                    time: '5 min',
                    label: '+ Backups',
                    active: false,
                  ),
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          if (widget.contacts.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 6),
              child: Text(
                'Family contacts are managed by the home owner in the web portal.',
                style: TextStyle(fontSize: 13.5, color: LookoutTheme.muted),
              ),
            )
          else
            ...widget.contacts.map((c) {
              final initials = c.name
                  .trim()
                  .split(RegExp(r'\s+'))
                  .take(2)
                  .map((w) => w.isNotEmpty ? w[0].toUpperCase() : '')
                  .join();
              final testing = _sendingContactId == c.id;

              return Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(
                  children: [
                    CircleAvatar(
                      radius: 20,
                      backgroundColor: c.isMain
                          ? LookoutTheme.primaryDark
                          : LookoutTheme.subtleFill,
                      child: Text(
                        initials.isEmpty ? '?' : initials,
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w800,
                          color: c.isMain ? Colors.white : LookoutTheme.ink,
                        ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Flexible(
                                child: Text(
                                  c.name,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                    fontSize: 14.5,
                                    fontWeight: FontWeight.w700,
                                    color: LookoutTheme.ink,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 6),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 7,
                                  vertical: 2,
                                ),
                                decoration: BoxDecoration(
                                  color: c.isMain
                                      ? LookoutTheme.okBg
                                      : LookoutTheme.subtleFill,
                                  borderRadius: BorderRadius.circular(99),
                                ),
                                child: Text(
                                  c.isMain ? 'Main' : 'Backup',
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w700,
                                    color: c.isMain
                                        ? LookoutTheme.ok
                                        : LookoutTheme.muted,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 3),
                          Wrap(
                            spacing: 6,
                            children: [
                              if (c.hasPush)
                                const _ChannelChip(
                                  label: 'Phone Push',
                                  verified: true,
                                ),
                              if (c.hasTelegram)
                                _ChannelChip(
                                  label: 'Telegram',
                                  verified: c.telegramVerified,
                                ),
                              if (c.hasEmail)
                                _ChannelChip(
                                  label: 'Email',
                                  verified: c.emailVerified,
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    TextButton(
                      onPressed: testing ? null : () => _sendTest(c),
                      child: Text(testing ? '...' : 'Test'),
                    ),
                  ],
                ),
              );
            }),

          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: _generatingInvite ? null : _inviteSibling,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 44),
                  ),
                  icon: const Icon(Icons.person_add_alt_1_outlined, size: 17),
                  label: Text(
                    _generatingInvite ? 'Generating...' : 'Invite Family',
                  ),
                ),
              ),
              if (widget.demoController != null) ...[
                const SizedBox(width: 8),
                OutlinedButton.icon(
                  onPressed: _showAddPreviewContact,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(0, 44),
                  ),
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: const Text('Add'),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

class _EscalationStep extends StatelessWidget {
  const _EscalationStep({
    required this.time,
    required this.label,
    required this.active,
  });

  final String time;
  final String label;
  final bool active;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Text(
          time,
          style: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w800,
            color: active ? LookoutTheme.primary : LookoutTheme.ink,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
        Text(
          label,
          style: const TextStyle(
            fontSize: 11,
            color: LookoutTheme.muted,
            fontWeight: FontWeight.w600,
          ),
        ),
      ],
    );
  }
}

class _ChannelChip extends StatelessWidget {
  const _ChannelChip({required this.label, required this.verified});
  final String label;
  final bool verified;

  @override
  Widget build(BuildContext context) {
    return Text(
      verified ? '$label ✓' : '$label (pending)',
      style: TextStyle(
        fontSize: 11.5,
        fontWeight: FontWeight.w600,
        color: verified ? LookoutTheme.ok : LookoutTheme.warning,
      ),
    );
  }
}

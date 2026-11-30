import 'dart:io';
import 'package:flutter/material.dart';
import '../../services/auth_service.dart';
import '../../services/pairing_service.dart';
import '../theme.dart';
import '../widgets/lookout_mark.dart';
import '../widgets/shared_widgets.dart';

class JoinHomeScreen extends StatefulWidget {
  const JoinHomeScreen({
    super.key,
    required this.uid,
    required this.pairingService,
    required this.authService,
    required this.onJoinedHome,
    required this.onOpenSmokeTest,
  });

  final String uid;
  final PairingService pairingService;
  final AuthService authService;
  final void Function(String homeId) onJoinedHome;
  final VoidCallback onOpenSmokeTest;

  @override
  State<JoinHomeScreen> createState() => _JoinHomeScreenState();
}

class _JoinHomeScreenState extends State<JoinHomeScreen> {
  final TextEditingController _codeCtrl = TextEditingController();
  final TextEditingController _devHomeCtrl = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _codeCtrl.dispose();
    _devHomeCtrl.dispose();
    super.dispose();
  }

  Future<void> _submitCode() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.pairingService.claimCode(
        _codeCtrl.text,
        deviceName: Platform.isIOS ? 'Caregiver iPhone' : 'Caregiver Android',
      );
      if (!mounted) return;
      widget.onJoinedHome(result.homeId);
    } on PairingException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.userMessage);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Could not join home: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Row(
          children: [
            LookoutMark(size: 24),
            SizedBox(width: 8),
            Flexible(
              child: Text('Join a Home', overflow: TextOverflow.ellipsis),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: _busy
                ? null
                : () async {
                    await widget.authService.signOut();
                    if (context.mounted) Navigator.of(context).pop();
                  },
            child: const Text('Sign out'),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Card(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Enter 6-digit pairing code',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  const Text(
                    'In the Lookout web portal, open Settings → Devices → Add device to generate a 15-minute pairing code.',
                    style: TextStyle(color: LookoutTheme.muted, height: 1.4),
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    controller: _codeCtrl,
                    keyboardType: TextInputType.number,
                    maxLength: 6,
                    style: const TextStyle(
                      fontSize: 24,
                      letterSpacing: 8,
                      fontWeight: FontWeight.w700,
                    ),
                    decoration: const InputDecoration(
                      hintText: '123456',
                      counterText: '',
                    ),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      _error!,
                      style: const TextStyle(color: LookoutTheme.urgent),
                    ),
                  ],
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: _busy ? null : _submitCode,
                      child: Text(_busy ? 'Joining...' : 'Join Home'),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text(
                    'Developer / Pre-Provisioned Access',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  SelectableText(
                    'Your UID: ${widget.uid}',
                    style: const TextStyle(
                      fontSize: 12.5,
                      color: LookoutTheme.muted,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _devHomeCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Open provisioned Home ID',
                      hintText: 'e.g. dev',
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: () {
                            final id = _devHomeCtrl.text.trim();
                            if (id.isNotEmpty) widget.onJoinedHome(id);
                          },
                          child: const Text('Open Home ID'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: widget.onOpenSmokeTest,
                          icon: const Icon(Icons.memory_rounded, size: 18),
                          label: const Text('AI Smoke Test'),
                        ),
                      ),
                    ],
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

import 'package:flutter/material.dart';
import '../../services/auth_service.dart';
import '../theme.dart';
import '../widgets/lookout_header.dart';
import '../widgets/lookout_mark.dart';
import '../widgets/shared_widgets.dart';

class SignInScreen extends StatefulWidget {
  const SignInScreen({
    super.key,
    required this.authService,
    required this.onOpenSmokeTest,
    required this.onOpenRulesPreview,
  });

  final AuthService authService;
  final VoidCallback onOpenSmokeTest;
  final VoidCallback onOpenRulesPreview;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _handleSignIn() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.authService.signInWithGoogle();
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Sign-in failed: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return LookoutPageScaffold(
      title: 'Connect Real Home',
      body: SafeArea(
        top: !LookoutPageScaffold.usesGlass(context),
        child: ListView(
          padding: EdgeInsets.fromLTRB(
            24,
            24 + LookoutPageScaffold.topInset(context),
            24,
            24,
          ),
          children: [
            const Align(
              alignment: Alignment.centerLeft,
              child: LookoutMark(size: 44),
            ),
            const SizedBox(height: 16),
            const Text('Connect your home', style: LookoutTheme.pageTitle),
            const SizedBox(height: 8),
            const Text(
              'Get safety alerts and check in with family.',
              style: TextStyle(
                fontSize: 15,
                color: LookoutTheme.muted,
                height: 1.45,
              ),
            ),
            const SizedBox(height: 28),
            if (_error != null) ...[
              Container(
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(
                  color: LookoutTheme.urgentBg,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(
                    color: LookoutTheme.urgent.withValues(alpha: 0.3),
                  ),
                ),
                child: Text(
                  _error!,
                  style: const TextStyle(color: LookoutTheme.urgent),
                ),
              ),
              const SizedBox(height: 16),
            ],
            SizedBox(
              width: double.infinity,
              child: FilledButton.icon(
                onPressed: _busy ? null : _handleSignIn,
                icon: _busy
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: Colors.white,
                        ),
                      )
                    : const Icon(Icons.login_rounded),
                label: Text(_busy ? 'Signing in...' : 'Continue with Google'),
              ),
            ),
            const SizedBox(height: 12),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: widget.onOpenRulesPreview,
                icon: const Icon(Icons.tune_rounded),
                label: const Text('Preview safety rules'),
              ),
            ),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: widget.onOpenSmokeTest,
                icon: const Icon(Icons.memory_rounded),
                label: const Text('Run AI diagnostics'),
              ),
            ),
            const SizedBox(height: 24),
            const DisclaimerFooter(),
          ],
        ),
      ),
    );
  }
}

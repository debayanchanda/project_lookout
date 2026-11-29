import 'package:flutter/material.dart';
import '../../services/auth_service.dart';
import '../theme.dart';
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
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = 'Sign-in failed: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Connect Real Home')),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Spacer(),
              Container(
                width: 56,
                height: 56,
                decoration: BoxDecoration(
                  color: LookoutTheme.primary.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(16),
                ),
                child: const Icon(
                  Icons.shield_outlined,
                  size: 30,
                  color: LookoutTheme.primary,
                ),
              ),
              const SizedBox(height: 20),
              const Text(
                'Lookout',
                style: TextStyle(
                  fontSize: 32,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.8,
                  color: LookoutTheme.ink,
                ),
              ),
              const SizedBox(height: 8),
              const Text(
                "Know she's okay, without watching her.",
                style: TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w600,
                  color: LookoutTheme.ink,
                ),
              ),
              const SizedBox(height: 8),
              const Text(
                'Receive safety alerts, acknowledge them with family, and ask plain-English questions about the day — answered on-device first.',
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
                  label: const Text('Try Plain-English Alert Rules'),
                ),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: widget.onOpenSmokeTest,
                  icon: const Icon(Icons.memory_rounded),
                  label: const Text('Run On-Device AI Smoke Test'),
                ),
              ),
              const Spacer(),
              const DisclaimerFooter(),
            ],
          ),
        ),
      ),
    );
  }
}

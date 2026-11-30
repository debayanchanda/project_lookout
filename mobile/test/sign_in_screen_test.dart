import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/services/auth_service.dart';
import 'package:lookout_mobile/services/pairing_service.dart';
import 'package:lookout_mobile/ui/screens/join_home_screen.dart';
import 'package:lookout_mobile/ui/screens/sign_in_screen.dart';

class _Credential extends Fake implements UserCredential {}

class _PairingService extends Fake implements PairingService {}

class _AuthService extends Fake implements AuthService {
  bool signedOut = false;

  @override
  Future<UserCredential> signInWithGoogle() async => _Credential();

  @override
  Future<void> signOut() async {
    signedOut = true;
  }
}

void main() {
  testWidgets('successful Google sign-in returns to the connection flow', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: TextButton(
                onPressed: () async {
                  final signedIn = await Navigator.of(context).push<bool>(
                    MaterialPageRoute(
                      builder: (_) => SignInScreen(
                        authService: _AuthService(),
                        onOpenSmokeTest: () {},
                        onOpenRulesPreview: () {},
                      ),
                    ),
                  );
                  if (signedIn == true && context.mounted) {
                    Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) =>
                            const Scaffold(body: Text('Ready to pair')),
                      ),
                    );
                  }
                },
                child: const Text('Connect'),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Connect'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Continue with Google'));
    await tester.pumpAndSettle();

    expect(find.text('Ready to pair'), findsOneWidget);
  });

  testWidgets('tapping Sign out on JoinHomeScreen signs out and pops route', (
    tester,
  ) async {
    final authService = _AuthService();
    await tester.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (context) {
            return Scaffold(
              body: TextButton(
                onPressed: () {
                  Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => JoinHomeScreen(
                        uid: 'uid_1',
                        pairingService: _PairingService(),
                        authService: authService,
                        onJoinedHome: (_) {},
                        onOpenSmokeTest: () {},
                      ),
                    ),
                  );
                },
                child: const Text('Open Join'),
              ),
            );
          },
        ),
      ),
    );

    await tester.tap(find.text('Open Join'));
    await tester.pumpAndSettle();
    expect(find.text('Join a Home'), findsOneWidget);

    await tester.tap(find.text('Sign out'));
    await tester.pumpAndSettle();

    expect(authService.signedOut, isTrue);
    expect(find.text('Open Join'), findsOneWidget);
  });
}

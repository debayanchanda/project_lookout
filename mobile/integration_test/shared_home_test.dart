import 'dart:convert';
import 'dart:io';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cloud_functions/cloud_functions.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:lookout_mobile/services/firestore_repo.dart';
import 'package:lookout_mobile/services/pairing_service.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('caregiver joins a web home and exchanges live data', (_) async {
    const code = String.fromEnvironment('LOOKOUT_PAIRING_CODE');
    const homeId = String.fromEnvironment('LOOKOUT_HOME_ID');
    expect(code, matches(RegExp(r'^\d{6}$')));
    expect(homeId, isNotEmpty);

    final host = Platform.isAndroid ? '10.0.2.2' : '127.0.0.1';
    debugPrint('Connecting to the Firebase emulators');
    final app = await Firebase.initializeApp(
      name: 'lookout-integration-test',
      options: FirebaseOptions(
        // Firebase Installations validates the key's shape even for an emulator app.
        apiKey: 'A${'0' * 38}',
        appId:
            '1:1234567890:${Platform.isAndroid ? 'android' : 'ios'}:0000000000000000',
        messagingSenderId: '1234567890',
        projectId: 'demo-lookout',
      ),
    );
    final auth = FirebaseAuth.instanceFor(app: app);
    final db = FirebaseFirestore.instanceFor(app: app);
    final functions = FirebaseFunctions.instanceFor(
      app: app,
      region: 'us-central1',
    );
    await auth.useAuthEmulator(host, 9099);
    db.useFirestoreEmulator(host, 8080);
    functions.useFunctionsEmulator(host, 5001);
    addTearDown(() async {
      await auth.signOut();
      await db.terminate();
      await app.delete();
    });

    debugPrint('Signing in to the Auth emulator');
    // The Auth emulator accepts an unsigned provider token for test users.
    final identity = DateTime.now().microsecondsSinceEpoch;
    final credential = await auth.signInWithCredential(
      GoogleAuthProvider.credential(
        idToken: jsonEncode({
          'sub': 'caregiver-$identity',
          'email': 'caregiver-$identity@example.test',
          'email_verified': true,
        }),
      ),
    );
    final uid = credential.user!.uid;
    expect(credential.user!.providerData.single.providerId, 'google.com');

    debugPrint('Claiming the caregiver pairing code');
    final pairing = PairingService(functions: functions);
    final result = await pairing.claimCode(code, deviceName: 'Flutter QA');
    expect(result.homeId, homeId);
    expect(result.role, 'caregiver');

    debugPrint('Checking shared Firestore records');
    final repo = FirestoreRepo(db: db);
    const wait = Duration(seconds: 20);
    final profile = await repo
        .watchUser(uid)
        .firstWhere((profile) => profile?.homes.contains(homeId) ?? false)
        .timeout(wait);
    expect(profile, isNotNull);
    final status = await repo
        .watchHubStatus(homeId)
        .firstWhere((status) => status != null)
        .timeout(wait);
    expect(status?.state, 'monitoring');
    final notes = await repo
        .watchNotes(homeId)
        .firstWhere((notes) => notes.isNotEmpty)
        .timeout(wait);
    expect(notes.first.summary, 'Synthetic pose note.');
    final alerts = await repo
        .watchAlerts(homeId)
        .firstWhere((alerts) => alerts.isNotEmpty)
        .timeout(wait);
    expect(alerts.single.title, 'Synthetic integration alert');
    final ack = await repo.acknowledgeAlert(
      homeId: homeId,
      alertId: alerts.single.id,
      uid: uid,
      displayName: 'Flutter QA',
      outcome: 'false_alarm',
    );
    expect(ack.wasFirstAck, isTrue);

    final now = DateTime.now().millisecondsSinceEpoch;
    final answer = await repo.sendAskCommand(
      homeId: homeId,
      uid: uid,
      question: 'What happened today?',
      rangeStartMs: now - 3600000,
      rangeEndMs: now,
      timeout: wait,
    );
    expect(answer?.answer, 'Observed standing.');
    expect(answer?.answeredBy, 'hub');

    await repo.sendPrivacyCommand(homeId: homeId, uid: uid, minutes: 15);
    await repo
        .watchHome(homeId)
        .firstWhere((home) => home?.privacyUntil != null)
        .timeout(wait);
  });
}

# Web and mobile integration testing

## Isolated Firebase smoke test

Install the web and Functions dependencies with `npm ci` and `npm --prefix functions ci`. Put Java 21 or newer on PATH for the Firebase emulators. Run from the repository root:

```sh
npm run test:integration
```

The test uses the real web repositories, Hub command handler, Functions and Firestore rules in the disposable `demo-lookout` emulator project. It creates a home, pairs the Hub and a caregiver, checks the alert trigger and acknowledgement, and sends Ask and Privacy Mode commands. The Ask model response is a fixture.

To use the actual Flutter caregiver client in the same test, boot an iOS simulator or a standard Android emulator. Install Flutter dependencies with `cd mobile && flutter pub get` and place the native Firebase config files in the paths below for Xcode or Gradle to build the runner. Then from the repository root run:

```sh
LOOKOUT_TEST_DEVICE=emulator-5554 npm run test:integration
```

Replace `emulator-5554` with the ID shown by `flutter devices`. The Flutter test connects a separate test app instance to the local Firebase emulators. It signs in with an emulated Google identity, uses the production mobile pairing and repository code, and verifies the Hub heartbeat, timeline, acknowledgement, Ask response, and privacy state. Use the live checklist for the Google account picker, production App Check and push delivery.

## Hosted web and a real phone

1. In the [hosted web portal](https://project-lookout-11c52.firebaseapp.com/signin), sign in with a Google account and create a disposable test home. Open **Settings → Devices → Add device** and generate separate **Home Hub** and **Caregiver** codes.
2. In Chrome, open [Hub pairing](https://project-lookout-11c52.firebaseapp.com/hub/pair), use the Home Hub code and start monitoring a bundled fall clip. Confirm that the portal sees the Hub heartbeat, and that the clip creates an alert.
3. Install the mobile build with the Firebase files for the same project. Select **Connect yours**, complete **Continue with Google** using a second test account, and enter the Caregiver code. Confirm that the live home name, Hub status, timeline and alert match the portal, then acknowledge the alert on the phone and confirm the change on the web.
4. On the phone, ask about the clip and enable Privacy Mode. Confirm the live Hub receives the privacy change. Record which device or model answered the question.
5. For a push receipt check, allow notifications on the phone, add the paired member as a contact in the web portal, then background the app and use **Contacts → Send test alert**. Confirm receipt on the phone. To check tap routing and acknowledgement from a notification, trigger a new Hub alert and tap its notification.
6. Delete the disposable home from the web portal after recording results.

### Native setup

- **Android** uses package `com.lookout.family` and `mobile/android/app/google-services.json`. Register the SHA-1 for the key that signs the installed APK in Firebase Project Settings, then download a fresh config. Use `cd mobile/android && ./gradlew signingReport` to identify the fingerprint. The config needs an Android OAuth entry for that signature and a web OAuth client entry. A Play-distributed build uses its Play app-signing fingerprint. [Android sign-in setup](https://pub.dev/packages/google_sign_in_android)
- **iOS** uses bundle ID `com.lookout.family` and `mobile/ios/Runner/GoogleService-Info.plist`. The OAuth client ID and reversed URL scheme in Runner’s `Info.plist` must match the downloaded config. Use an Apple team that can sign this bundle for the device. iOS push additionally needs a profile with Push Notifications enabled and an APNs key uploaded to Firebase. [iOS sign-in setup](https://firebase.google.com/docs/auth/ios/google-signin) · [FCM setup](https://firebase.google.com/docs/cloud-messaging/flutter/get-started)
- **Debug builds connected to production Firebase** use App Check debug providers. Register the token from the native SDK log for the corresponding Firebase app before running the hosted checklist. Keep it out of source control and revoke disposable tokens after testing. [Firebase App Check debug setup](https://firebase.google.com/docs/app-check/flutter/debug-provider)

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';
import 'package:google_sign_in/google_sign_in.dart';

class AuthService {
  AuthService({FirebaseAuth? auth, FirebaseFirestore? db})
    : _auth = auth ?? FirebaseAuth.instance,
      _db = db ?? FirebaseFirestore.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _db;
  static Future<void>? _googleInitialization;

  Stream<User?> get authStateChanges => _auth.authStateChanges();
  User? get currentUser => _auth.currentUser;

  /// Obtain a native Google ID token before exchanging it with Firebase Auth.
  Future<UserCredential> signInWithGoogle() async {
    final UserCredential cred;
    if (kIsWeb) {
      cred = await _auth.signInWithPopup(GoogleAuthProvider());
    } else {
      final initFuture = _googleInitialization ??=
          GoogleSignIn.instance.initialize().catchError((Object e, StackTrace st) {
        _googleInitialization = null;
        Error.throwWithStackTrace(e, st);
      });
      await initFuture;
      final account = await GoogleSignIn.instance.authenticate();
      final idToken = account.authentication.idToken;
      if (idToken == null) {
        throw FirebaseAuthException(code: 'missing-google-id-token');
      }
      cred = await _auth.signInWithCredential(
        GoogleAuthProvider.credential(idToken: idToken),
      );
    }
    final user = cred.user;
    if (user != null) {
      await _ensureUserDoc(user);
    }
    return cred;
  }

  Future<void> _ensureUserDoc(User user) async {
    try {
      final ref = _db.collection('users').doc(user.uid);
      final snap = await ref.get();
      if (!snap.exists) {
        final name = (user.displayName ?? user.email ?? 'Caregiver').trim();
        await ref.set({
          'displayName': name.length > 100 ? name.substring(0, 100) : name,
          'homes': <String>[],
          'createdAt': FieldValue.serverTimestamp(),
        });
      }
    } catch (e) {
      debugPrint('ensureUserDoc note: $e');
    }
  }

  Future<void> signOut() async {
    await _auth.signOut();
    if (!kIsWeb && _googleInitialization != null) {
      try {
        await GoogleSignIn.instance.signOut();
      } catch (e) {
        debugPrint('google signOut note: $e');
      }
    }
  }
}

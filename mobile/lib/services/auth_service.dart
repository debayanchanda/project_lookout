import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart';

class AuthService {
  AuthService({FirebaseAuth? auth, FirebaseFirestore? db})
      : _auth = auth ?? FirebaseAuth.instance,
        _db = db ?? FirebaseFirestore.instance;

  final FirebaseAuth _auth;
  final FirebaseFirestore _db;

  Stream<User?> get authStateChanges => _auth.authStateChanges();
  User? get currentUser => _auth.currentUser;

  /// Native Firebase Auth Google sign-in (works on both iOS & Android without
  /// the conflicting googlesignin-ios SPM dependency).
  Future<UserCredential> signInWithGoogle() async {
    final provider = GoogleAuthProvider()..addScope('email');
    final cred = await _auth.signInWithProvider(provider);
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
  }
}

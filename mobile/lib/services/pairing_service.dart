import 'package:cloud_functions/cloud_functions.dart';
import 'package:flutter/foundation.dart';

class PairingClaimResult {
  const PairingClaimResult({
    required this.homeId,
    required this.homeName,
    required this.role,
  });

  final String homeId;
  final String homeName;
  final String role;
}

class PairingException implements Exception {
  const PairingException(this.code, this.userMessage);
  final String code;
  final String userMessage;

  @override
  String toString() => userMessage;
}

class CreatedPairingCode {
  const CreatedPairingCode({
    required this.code,
    required this.qr,
  });

  final String code;
  final String qr;
}

class PairingService {
  PairingService({FirebaseFunctions? functions})
      : _functions =
            functions ?? FirebaseFunctions.instanceFor(region: 'us-central1');

  final FirebaseFunctions _functions;

  /// Generates a 15-minute 6-digit pairing code for inviting a caregiver (owner only).
  Future<CreatedPairingCode> createCaregiverCode(String homeId) async {
    try {
      final callable = _functions.httpsCallable('createPairingCode');
      final response = await callable.call<Map<String, dynamic>>({
        'homeId': homeId,
        'role': 'caregiver',
      });
      final data = Map<String, dynamic>.from(response.data);
      final code = (data['code'] as String?) ?? '';
      final qr = (data['qr'] as String?) ?? 'fsm://pair?code=$code';
      return CreatedPairingCode(code: code, qr: qr);
    } on FirebaseFunctionsException catch (e) {
      final msg = (e.code == 'not-found' || e.code == 'unimplemented')
          ? 'Available once the home backend is deployed.'
          : (e.message ?? 'Only the home owner can create pairing codes.');
      throw PairingException(e.code, msg);
    }
  }

  /// Calls sendTestAlert({ homeId, contactId }) callable (owner only).
  Future<void> sendTestAlert({
    required String homeId,
    required String contactId,
  }) async {
    try {
      final callable = _functions.httpsCallable('sendTestAlert');
      await callable.call<dynamic>({
        'homeId': homeId,
        'contactId': contactId,
      });
    } on FirebaseFunctionsException catch (e) {
      final msg = (e.code == 'not-found' || e.code == 'unimplemented')
          ? 'Available once the home backend is deployed.'
          : (e.message ?? 'Could not send test alert right now.');
      throw PairingException(e.code, msg);
    }
  }

  /// Calls claimPairingCode({ code, deviceName }) per CONTRACT.md §4 (v1.1).
  /// The stored pairing code determines the granted role server-side.
  Future<PairingClaimResult> claimCode(
    String rawCode, {
    String? deviceName,
  }) async {
    final code = rawCode.replaceAll(RegExp(r'[^0-9]'), '');
    if (code.length != 6) {
      throw const PairingException('invalid-argument', 'Enter a 6-digit code.');
    }

    try {
      final callable = _functions.httpsCallable('claimPairingCode');
      final response = await callable.call<Map<String, dynamic>>({
        'code': code,
        if (deviceName != null && deviceName.isNotEmpty)
          'deviceName': deviceName,
      });
      final data = Map<String, dynamic>.from(response.data);
      return PairingClaimResult(
        homeId: (data['homeId'] as String?) ?? '',
        homeName: (data['homeName'] as String?) ?? 'Home',
        role: (data['role'] as String?) ?? 'caregiver',
      );
    } on FirebaseFunctionsException catch (e) {
      debugPrint('claimPairingCode error: ${e.code} ${e.message}');
      switch (e.code) {
        case 'not-found':
          throw const PairingException(
              'not-found', 'Code not found. Double-check the 6 digits.');
        case 'deadline-exceeded':
          throw const PairingException(
              'deadline-exceeded', 'Code expired. Ask for a new one.');
        case 'already-exists':
          throw const PairingException(
              'already-exists', 'Code already used.');
        case 'resource-exhausted':
          throw const PairingException('resource-exhausted',
              'Too many attempts. Wait 10 minutes and try again.');
        default:
          throw PairingException(
            e.code,
            e.message ?? 'Could not join home (${e.code}).',
          );
      }
    }
  }
}

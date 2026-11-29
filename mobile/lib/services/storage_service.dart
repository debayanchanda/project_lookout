import 'dart:typed_data';
import 'package:firebase_storage/firebase_storage.dart';

class AlertStorageService {
  AlertStorageService({FirebaseStorage? storage})
      : _storage = storage ?? FirebaseStorage.instance;

  final FirebaseStorage _storage;

  /// Downloads optional alert JPEG at homes/{homeId}/alerts/{alertId}.jpg.
  /// Returns null cleanly on 404 (expired after 24h) or permission denied.
  Future<Uint8List?> fetchAlertImage(String homeId, String alertId) async {
    try {
      final ref = _storage.ref('homes/$homeId/alerts/$alertId.jpg');
      return await ref.getData(256 * 1024);
    } catch (_) {
      return null;
    }
  }
}

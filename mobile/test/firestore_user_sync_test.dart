// Firestore's sealed classes are implemented here only by test doubles.
// ignore_for_file: subtype_of_sealed_class

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lookout_mobile/services/firestore_repo.dart';

typedef _UserSnapshot = DocumentSnapshot<Map<String, dynamic>>;

class _Firestore extends Fake implements FirebaseFirestore {
  _Firestore(this.snapshots);

  final Iterable<_UserSnapshot> snapshots;

  @override
  CollectionReference<Map<String, dynamic>> collection(String path) =>
      _Users(snapshots);
}

class _Users extends Fake implements CollectionReference<Map<String, dynamic>> {
  _Users(this.updates);

  final Iterable<_UserSnapshot> updates;

  @override
  DocumentReference<Map<String, dynamic>> doc([String? path]) => _User(updates);
}

class _User extends Fake implements DocumentReference<Map<String, dynamic>> {
  _User(this.updates);

  final Iterable<_UserSnapshot> updates;

  @override
  Stream<_UserSnapshot> snapshots({
    bool includeMetadataChanges = false,
    ListenSource source = ListenSource.defaultSource,
  }) {
    expect(includeMetadataChanges, isTrue);
    return Stream.fromIterable(updates);
  }
}

class _Snapshot extends Fake implements _UserSnapshot {
  _Snapshot(this.homes, {bool cached = false, bool pending = false})
    : metadata = _Metadata(cached, pending);

  final List<String>? homes;

  @override
  final SnapshotMetadata metadata;

  @override
  String get id => 'caregiver';

  @override
  Map<String, dynamic>? data() => homes == null ? null : {'homes': homes};
}

class _Metadata extends Fake implements SnapshotMetadata {
  _Metadata(this.isFromCache, this.hasPendingWrites);

  @override
  final bool isFromCache;

  @override
  final bool hasPendingWrites;
}

void main() {
  test('home sync waits for server confirmation of an empty profile', () async {
    final repo = FirestoreRepo(
      db: _Firestore([
        _Snapshot(null, cached: true),
        _Snapshot([], cached: true),
        _Snapshot([], pending: true),
        _Snapshot(['home-1', 'home-2'], cached: true),
        _Snapshot(['home-1', 'home-2', 'home-3']),
        _Snapshot([]),
        _Snapshot(null),
      ]),
    );

    expect(
      await repo
          .watchUser('caregiver')
          .map((profile) => profile?.homes)
          .toList(),
      [
        ['home-1', 'home-2'],
        ['home-1', 'home-2', 'home-3'],
        <String>[],
        null,
      ],
    );
  });
}

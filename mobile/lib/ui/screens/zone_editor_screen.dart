import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../ai/zone_detector.dart';
import '../../models/home.dart';
import '../../models/home_camera.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../theme.dart';
import '../widgets/lookout_header.dart';

/// Interactive Room Zone Editor shared across iOS and Android.
///
/// Supports:
/// - Selecting a synced Hub camera so snapshots and zones are scoped per room
///   (`cameraId`) without manually typing camera URLs.
/// - Viewing, drawing (drag-to-box), deleting, and saving normalized `0..1` zones
///   to Firestore `homes/{homeId}.zones` (live-synced to Web Hub).
/// - One-tap "Auto-detect AI" via Firebase AI Logic (on-device when available,
///   cloud Gemini fallback).
class ZoneEditorScreen extends StatefulWidget {
  const ZoneEditorScreen({
    super.key,
    required this.homeName,
    required this.initialZones,
    this.cameras,
    this.homeStream,
    this.homeSettings = const HomeSettings(),
    this.privacyUntil,
    required this.bridge,
    required this.cloudModel,
    required this.onSaveZones,
    this.canSaveToHome = true,
    this.snapshotFetcher,
  });

  final String homeName;
  final List<HomeZone> initialZones;
  final Stream<List<HomeCamera>>? cameras;
  final Stream<HomeDoc?>? homeStream;
  final HomeSettings homeSettings;
  final DateTime? privacyUntil;
  final HybridAiPort bridge;
  final String cloudModel;
  final Future<void> Function(List<HomeZone> zones, String? cameraId)
  onSaveZones;
  final bool canSaveToHome;
  final Future<Uint8List> Function(Uri uri)? snapshotFetcher;

  @override
  State<ZoneEditorScreen> createState() => _ZoneEditorScreenState();
}

class _ZoneEditorScreenState extends State<ZoneEditorScreen> {
  static const _snapshotPrefKey = 'lookout_mobile_go2rtc_snapshot_url';
  static const _zoneTypes = [
    ('bed', 'Bed', 'Exempts lying down from fall alerts'),
    ('sofa', 'Sofa', 'Exempts resting/napping from fall alerts'),
    ('ignore', 'Ignore', 'Ignores TV screens, monitors, or mirrors'),
    ('exit', 'Exit', 'Tracks leaving the room'),
    ('normal', 'Normal', 'Standard room area'),
  ];

  late List<HomeZone> _allZones;
  late HomeSettings _settings;
  DateTime? _privacyUntil;
  StreamSubscription<List<HomeCamera>>? _camerasSub;
  StreamSubscription<HomeDoc?>? _homeSub;
  List<HomeCamera> _cameras = const [];
  String? _selectedCameraId;
  int _snapshotRequestId = 0;

  bool get _isPrivacyActive =>
      _privacyUntil != null && _privacyUntil!.isAfter(DateTime.now());

  bool get _cloudFramesPermitted =>
      !_isPrivacyActive &&
      !_settings.strictLocal &&
      _settings.cloudFramesAllowed;

  final _nameController = TextEditingController();
  final _snapshotUrlController = TextEditingController();
  String _selectedType = 'bed';
  String? _activeZoneId;
  Uint8List? _snapshotBytes;
  bool _loadingSnapshot = false;
  bool _detecting = false;
  bool _saving = false;
  String? _statusMessage;

  // Drag-to-draw normalized rectangle state (0..1)
  Offset? _dragStart;
  Offset? _dragCurrent;

  HomeCamera? get _selectedCamera {
    final id = _selectedCameraId;
    if (id == null) return null;
    for (final camera in _cameras) {
      if (camera.id == id) return camera;
    }
    return null;
  }

  List<HomeZone> get _visibleZones =>
      _allZones.where((z) => z.cameraId == _selectedCameraId).toList();

  void _replaceVisibleZones(List<HomeZone> next) {
    final others = _allZones.where((z) => z.cameraId != _selectedCameraId);
    _allZones = [...others, ...next];
  }

  @override
  void initState() {
    super.initState();
    _allZones = List<HomeZone>.from(widget.initialZones);
    _settings = widget.homeSettings;
    _privacyUntil = widget.privacyUntil;
    _loadSavedSnapshotUrl();
    _camerasSub = widget.cameras?.listen(
      _onCamerasUpdated,
      onError: (Object _) {},
    );
    _homeSub = widget.homeStream?.listen(
      _onHomeUpdated,
      onError: (Object _) {},
    );
  }

  void _onHomeUpdated(HomeDoc? home) {
    if (!mounted || home == null) return;
    final privacyNow = home.isPrivacyActive();
    setState(() {
      _settings = home.settings;
      _privacyUntil = home.privacyUntil;
      if (privacyNow) {
        _snapshotBytes = null;
        _statusMessage =
            'Privacy Mode is active. Snapshots and AI zone detection are paused.';
      }
    });
  }

  @override
  void dispose() {
    unawaited(_camerasSub?.cancel());
    unawaited(_homeSub?.cancel());
    _nameController.dispose();
    _snapshotUrlController.dispose();
    super.dispose();
  }

  void _onCamerasUpdated(List<HomeCamera> cameras) {
    if (!mounted) return;
    final previousId = _selectedCameraId;
    final hasCurrent = cameras.any((c) => c.id == previousId);
    final nextCamera = hasCurrent
        ? cameras.firstWhere((c) => c.id == previousId)
        : (cameras.isNotEmpty ? cameras.first : null);
    final switched = nextCamera?.id != previousId;
    setState(() {
      _cameras = cameras;
      _selectedCameraId = nextCamera?.id;
      if (switched) {
        _activeZoneId = null;
        _snapshotBytes = null;
        _statusMessage = null;
      }
    });
    if (switched && nextCamera != null) {
      unawaited(
        _fetchSnapshotFromUri(nextCamera.snapshotUrl, silentSuccess: true),
      );
    }
  }

  void _selectCamera(HomeCamera camera) {
    if (_selectedCameraId == camera.id) return;
    setState(() {
      _selectedCameraId = camera.id;
      _activeZoneId = null;
      _snapshotBytes = null;
      _statusMessage = null;
    });
    unawaited(_fetchSnapshotFromUri(camera.snapshotUrl, silentSuccess: true));
  }

  Future<void> _loadSavedSnapshotUrl() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_snapshotPrefKey);
    if (saved != null && saved.isNotEmpty && mounted) {
      _snapshotUrlController.text = saved;
    }
  }

  Future<Uint8List> _defaultFetchSnapshot(Uri uri) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final req = await client.getUrl(uri);
      final resp = await req.close().timeout(const Duration(seconds: 8));
      if (resp.statusCode != 200) {
        throw HttpException('HTTP ${resp.statusCode}');
      }
      final chunks = <int>[];
      await for (final chunk in resp) {
        chunks.addAll(chunk);
      }
      return Uint8List.fromList(chunks);
    } finally {
      client.close(force: true);
    }
  }

  Future<bool> _fetchSnapshotFromUri(
    Uri uri, {
    bool silentSuccess = false,
  }) async {
    if (_isPrivacyActive) {
      setState(() {
        _snapshotBytes = null;
        _statusMessage =
            'Privacy Mode is active. Room snapshots are paused until Privacy Mode ends.';
      });
      return false;
    }
    final reqId = ++_snapshotRequestId;
    setState(() {
      _loadingSnapshot = true;
      if (!silentSuccess) _statusMessage = null;
    });

    try {
      final fetcher = widget.snapshotFetcher ?? _defaultFetchSnapshot;
      final bytes = await fetcher(uri);
      if (!mounted || reqId != _snapshotRequestId) return false;
      setState(() {
        _snapshotBytes = bytes;
        if (!silentSuccess) {
          _statusMessage =
              'Snapshot refreshed. Drag on the image to draw zones or tap Auto-detect AI.';
        }
      });
      return true;
    } catch (e) {
      if (!mounted || reqId != _snapshotRequestId) return false;
      setState(() {
        _statusMessage =
            'Could not load room snapshot on home Wi-Fi ($e). Make sure your phone and Hub are on the same Wi-Fi.';
      });
      return false;
    } finally {
      if (mounted && reqId == _snapshotRequestId) {
        setState(() => _loadingSnapshot = false);
      }
    }
  }

  Future<bool> _fetchLocalSnapshot({bool silentSuccess = false}) async {
    final camera = _selectedCamera;
    if (camera != null) {
      return _fetchSnapshotFromUri(
        camera.snapshotUrl,
        silentSuccess: silentSuccess,
      );
    }
    final rawUrl = _snapshotUrlController.text.trim();
    if (rawUrl.isEmpty) {
      setState(() {
        _statusMessage =
            'Enter your Hub go2rtc snapshot URL, e.g. http://<HUB_IP>:1984/api/frame.jpeg?src=living_room';
      });
      return false;
    }
    final uri = Uri.tryParse(rawUrl);
    if (uri == null || !uri.hasScheme || !uri.hasAuthority) {
      setState(() => _statusMessage = 'Invalid snapshot URL.');
      return false;
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_snapshotPrefKey, rawUrl);
    return _fetchSnapshotFromUri(uri, silentSuccess: silentSuccess);
  }

  Future<({bool useCloud})?> _confirmZoneDetectionDialog(
    Uint8List snapshotBytes,
  ) async {
    final cloudPermitted = _cloudFramesPermitted;
    var useCloud = cloudPermitted;
    final blockedReason = _settings.strictLocal
        ? 'Cloud confirmation is off in Strict local AI.'
        : 'Cloud frames are disabled in this home\'s privacy settings.';

    return showDialog<({bool useCloud})>(
      context: context,
      builder: (dialogContext) {
        return StatefulBuilder(
          builder: (context, setDialogState) {
            return AlertDialog(
              title: const Text('Review snapshot before AI detection'),
              content: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: Image.memory(
                        snapshotBytes,
                        fit: BoxFit.contain,
                        gaplessPlayback: true,
                      ),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'On-device AI is tried first when supported. Nothing is saved until you review and tap Save.',
                      style: TextStyle(fontSize: 13, height: 1.4),
                    ),
                    const SizedBox(height: 8),
                    CheckboxListTile(
                      contentPadding: EdgeInsets.zero,
                      controlAffinity: ListTileControlAffinity.leading,
                      value: cloudPermitted && useCloud,
                      onChanged: cloudPermitted
                          ? (v) => setDialogState(() => useCloud = v ?? false)
                          : null,
                      title: const Text(
                        'Allow cloud Gemini for this snapshot',
                        style: TextStyle(fontSize: 13.5),
                      ),
                      subtitle: !cloudPermitted
                          ? Text(
                              blockedReason,
                              style: const TextStyle(
                                fontSize: 12,
                                color: LookoutTheme.muted,
                              ),
                            )
                          : null,
                    ),
                  ],
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(dialogContext).pop(),
                  child: const Text('Cancel'),
                ),
                FilledButton(
                  onPressed: () => Navigator.of(dialogContext).pop((
                    useCloud: cloudPermitted && useCloud,
                  )),
                  child: const Text('Detect zones'),
                ),
              ],
            );
          },
        );
      },
    );
  }

  Future<void> _autoDetectZones() async {
    if (_isPrivacyActive) {
      setState(() {
        _statusMessage =
            'Area suggestions are paused while Privacy Mode is active.';
      });
      return;
    }
    final bytes = _snapshotBytes;
    if (bytes == null || bytes.isEmpty) {
      setState(() {
        _statusMessage = 'Load a room snapshot first so AI can see your room.';
      });
      return;
    }

    final decision = await _confirmZoneDetectionDialog(bytes);
    if (!mounted || decision == null) return;

    // Re-check live privacy settings after dialog confirmation.
    if (_isPrivacyActive) {
      setState(() {
        _statusMessage =
            'Privacy Mode turned on. No snapshot was sent for AI detection.';
      });
      return;
    }
    final allowCloud = decision.useCloud && _cloudFramesPermitted;
    if (decision.useCloud && !allowCloud) {
      setState(() {
        _statusMessage =
            'Privacy settings changed. No snapshot was sent to the cloud.';
      });
      return;
    }

    setState(() {
      _detecting = true;
      _statusMessage = null;
    });
    try {
      final out = await detectRoomZonesOnPhone(
        bridge: widget.bridge,
        imageBytes: bytes,
        cloudModel: widget.cloudModel,
        allowCloud: allowCloud,
      );
      if (!mounted) return;
      if (out.error != null) {
        setState(() {
          _statusMessage = !allowCloud
              ? 'On-device zone detection unavailable and cloud frames are off (${out.error}). Draw zones manually or allow cloud frames in Settings.'
              : 'Auto-detect error: ${out.error}';
        });
        return;
      }
      if (out.zones.isEmpty) {
        setState(() {
          _statusMessage =
              'No clear bed, sofa, TV, or doorway zones found. Drag on the image to draw them manually.';
        });
        return;
      }
      final scoped = out.zones
          .map(
            (z) => HomeZone(
              id: z.id,
              name: z.name,
              type: z.type,
              points: z.points,
              cameraId: _selectedCameraId,
              overlapGroup: z.overlapGroup,
            ),
          )
          .toList();
      setState(() {
        _replaceVisibleZones(scoped);
        _activeZoneId = scoped.first.id;
        final via = out.source == 'on_device'
            ? 'on-device AI'
            : 'Gemini (Firebase AI Logic)';
        _statusMessage =
            'Detected ${scoped.length} zones via $via (${out.latencyMs} ms). Review and tap Save.';
      });
    } finally {
      if (mounted) setState(() => _detecting = false);
    }
  }

  void _finishDragBox() {
    final start = _dragStart;
    final end = _dragCurrent;
    setState(() {
      _dragStart = null;
      _dragCurrent = null;
    });
    if (start == null || end == null) return;
    final x1 =
        (math.min(start.dx, end.dx).clamp(0.0, 1.0) * 1000).round() / 1000;
    final y1 =
        (math.min(start.dy, end.dy).clamp(0.0, 1.0) * 1000).round() / 1000;
    final x2 =
        (math.max(start.dx, end.dx).clamp(0.0, 1.0) * 1000).round() / 1000;
    final y2 =
        (math.max(start.dy, end.dy).clamp(0.0, 1.0) * 1000).round() / 1000;
    if (x2 - x1 < 0.04 || y2 - y1 < 0.04) return;

    final typedName = _nameController.text.trim();
    final defaultLabel = _zoneTypes
        .firstWhere((e) => e.$1 == _selectedType, orElse: () => _zoneTypes.last)
        .$2;
    final zone = HomeZone(
      id: 'zone-${DateTime.now().millisecondsSinceEpoch}',
      name: typedName.isNotEmpty ? typedName : defaultLabel,
      type: _selectedType,
      cameraId: _selectedCameraId,
      points: [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ],
    );
    setState(() {
      _allZones = [..._allZones, zone];
      _activeZoneId = zone.id;
      _nameController.clear();
      _statusMessage = 'Added "${zone.name}" zone. Tap Save to sync with Hub.';
    });
  }

  Future<void> _save() async {
    final zonesToSave = _visibleZones;
    final camera = _selectedCamera;
    setState(() {
      _saving = true;
      _statusMessage = null;
    });
    try {
      await widget.onSaveZones(zonesToSave, _selectedCameraId);
      if (!mounted) return;
      final scopeLabel = camera != null
          ? '${camera.name} in ${widget.homeName}'
          : widget.homeName;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Saved ${zonesToSave.length} room zone${zonesToSave.length == 1 ? '' : 's'} for $scopeLabel.',
          ),
        ),
      );
      Navigator.of(context).pop();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _statusMessage =
            'Could not save zones ($e). Only the home owner can update room zones.';
      });
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final visibleZones = _visibleZones;
    final selectedCamera = _selectedCamera;

    return LookoutPageScaffold(
      title: 'Room Zones',
      homeName: widget.homeName,
      actions: [
        Padding(
          padding: const EdgeInsets.only(right: 12),
          child: FilledButton(
            onPressed: _saving ? null : _save,
            child: Text(_saving ? 'Saving…' : 'Save'),
          ),
        ),
      ],
      body: ListView(
        padding: EdgeInsets.fromLTRB(
          16,
          8 + LookoutPageScaffold.topInset(context),
          16,
          24 + MediaQuery.paddingOf(context).bottom,
        ),
        children: [
          if (_statusMessage != null) ...[
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: LookoutTheme.okBg,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: LookoutTheme.primary.withValues(alpha: 0.25),
                ),
              ),
              child: Text(
                _statusMessage!,
                style: const TextStyle(
                  fontSize: 13,
                  color: LookoutTheme.primaryDark,
                  fontWeight: FontWeight.w500,
                ),
              ),
            ),
            const SizedBox(height: 12),
          ],

          // Camera selector (when synced from Hub) or manual snapshot URL fallback
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: LookoutTheme.cardBg,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: LookoutTheme.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _cameras.isNotEmpty
                      ? 'Camera Room (Wi-Fi Snapshot)'
                      : 'Local Camera Snapshot (Optional · Wi-Fi Only)',
                  style: const TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: LookoutTheme.ink,
                  ),
                ),
                const SizedBox(height: 8),
                if (_cameras.isNotEmpty) ...[
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: _cameras.map((camera) {
                      final selected = camera.id == _selectedCameraId;
                      return ChoiceChip(
                        label: Text(camera.name),
                        selected: selected,
                        onSelected: (_) => _selectCamera(camera),
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 6),
                  const Text(
                    'Snapshots stay on your home Wi-Fi. Use the camera icon on the home bar for live video.',
                    style: TextStyle(fontSize: 11, color: LookoutTheme.muted),
                  ),
                ] else ...[
                  TextField(
                    controller: _snapshotUrlController,
                    decoration: const InputDecoration(
                      hintText:
                          'http://<HUB_IP>:1984/api/frame.jpeg?src=living_room',
                      isDense: true,
                      border: OutlineInputBorder(),
                    ),
                    style: const TextStyle(fontSize: 12),
                  ),
                ],
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: _loadingSnapshot
                            ? null
                            : () => _fetchLocalSnapshot(),
                        icon: _loadingSnapshot
                            ? const SizedBox(
                                width: 14,
                                height: 14,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : const Icon(Icons.refresh_rounded, size: 17),
                        label: Text(
                          _cameras.isNotEmpty
                              ? 'Refresh snapshot'
                              : 'Load snapshot',
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed:
                            (_detecting ||
                                _snapshotBytes == null ||
                                _isPrivacyActive)
                            ? null
                            : _autoDetectZones,
                        icon: _detecting
                            ? const SizedBox(
                                width: 14,
                                height: 14,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.auto_awesome, size: 17),
                        label: Text(
                          _detecting ? 'Detecting…' : 'Auto-detect AI',
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),

          const SizedBox(height: 14),

          // Interactive 16:9 canvas
          ClipRRect(
            borderRadius: BorderRadius.circular(18),
            child: AspectRatio(
              aspectRatio: 16 / 9,
              child: LayoutBuilder(
                builder: (context, constraints) {
                  final size = Size(
                    constraints.maxWidth,
                    constraints.maxHeight,
                  );
                  Offset toNorm(Offset local) => Offset(
                    (local.dx / size.width).clamp(0.0, 1.0),
                    (local.dy / size.height).clamp(0.0, 1.0),
                  );
                  return GestureDetector(
                    onPanStart: (d) => setState(() {
                      _dragStart = toNorm(d.localPosition);
                      _dragCurrent = _dragStart;
                    }),
                    onPanUpdate: (d) => setState(() {
                      _dragCurrent = toNorm(d.localPosition);
                    }),
                    onPanEnd: (_) => _finishDragBox(),
                    child: Stack(
                      fit: StackFit.expand,
                      children: [
                        Container(color: const Color(0xFF0B111B)),
                        if (_snapshotBytes != null)
                          Image.memory(
                            _snapshotBytes!,
                            fit: BoxFit.fill,
                            gaplessPlayback: true,
                          )
                        else
                          Center(
                            child: Padding(
                              padding: const EdgeInsets.all(20),
                              child: Text(
                                _loadingSnapshot
                                    ? 'Loading room snapshot…'
                                    : selectedCamera != null
                                    ? 'Drag anywhere to draw a zone box for ${selectedCamera.name}\n(tap Refresh snapshot on home Wi-Fi to load the room image)'
                                    : 'Drag anywhere to draw a zone box\n(or load a local go2rtc snapshot above)',
                                textAlign: TextAlign.center,
                                style: const TextStyle(
                                  color: Colors.white60,
                                  fontSize: 12,
                                ),
                              ),
                            ),
                          ),
                        CustomPaint(
                          painter: _ZonesPainter(
                            zones: visibleZones,
                            activeZoneId: _activeZoneId,
                            dragStart: _dragStart,
                            dragCurrent: _dragCurrent,
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
          ),

          const SizedBox(height: 14),

          // Draw zone type selector + name
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: LookoutTheme.cardBg,
              borderRadius: BorderRadius.circular(18),
              border: Border.all(color: LookoutTheme.border),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Draw a zone',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: LookoutTheme.ink,
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: _zoneTypes.map((t) {
                    final selected = _selectedType == t.$1;
                    return ChoiceChip(
                      label: Text(t.$2),
                      selected: selected,
                      onSelected: (_) => setState(() => _selectedType = t.$1),
                    );
                  }).toList(),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: _nameController,
                  decoration: const InputDecoration(
                    hintText: 'Optional name (e.g. Bed, TV, Doorway)',
                    isDense: true,
                    border: OutlineInputBorder(),
                  ),
                  style: const TextStyle(fontSize: 13),
                ),
              ],
            ),
          ),

          const SizedBox(height: 16),

          // Configured zones list
          Row(
            children: [
              Text(
                selectedCamera != null
                    ? '${selectedCamera.name} Zones (${visibleZones.length})'
                    : 'Configured Zones (${visibleZones.length})',
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w700,
                  color: LookoutTheme.ink,
                ),
              ),
              const Spacer(),
              if (visibleZones.isNotEmpty)
                TextButton(
                  onPressed: () => setState(() {
                    _replaceVisibleZones(const []);
                    _activeZoneId = null;
                  }),
                  child: const Text(
                    'Clear all',
                    style: TextStyle(color: LookoutTheme.urgent),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 6),
          if (visibleZones.isEmpty)
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: LookoutTheme.cardBg,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: LookoutTheme.border),
              ),
              child: const Text(
                'No zones configured yet. Drag on the room canvas or tap Auto-detect AI.',
                style: TextStyle(fontSize: 13, color: LookoutTheme.muted),
              ),
            )
          else
            ...visibleZones.map(
              (z) => Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Material(
                  color: LookoutTheme.cardBg,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                    side: BorderSide(
                      color: _activeZoneId == z.id
                          ? LookoutTheme.primary
                          : LookoutTheme.border,
                    ),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: ListTile(
                    dense: true,
                    onTap: () => setState(() => _activeZoneId = z.id),
                    title: Text(
                      z.name,
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    subtitle: Text(
                      '${z.type} · ${z.points.length} corners',
                      style: const TextStyle(fontSize: 12),
                    ),
                    trailing: IconButton(
                      icon: const Icon(
                        Icons.delete_outline,
                        color: LookoutTheme.urgent,
                        size: 20,
                      ),
                      onPressed: () => setState(() {
                        _allZones = _allZones
                            .where((e) => e.id != z.id)
                            .toList();
                        if (_activeZoneId == z.id) _activeZoneId = null;
                      }),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ZonesPainter extends CustomPainter {
  _ZonesPainter({
    required this.zones,
    required this.activeZoneId,
    required this.dragStart,
    required this.dragCurrent,
  });

  final List<HomeZone> zones;
  final String? activeZoneId;
  final Offset? dragStart;
  final Offset? dragCurrent;

  Color _colorForType(String type) {
    switch (type) {
      case 'bed':
      case 'sofa':
        return const Color(0xFF818CF8);
      case 'ignore':
        return const Color(0xFF94A3B8);
      case 'exit':
        return const Color(0xFFF59E0B);
      default:
        return const Color(0xFF2DD4BF);
    }
  }

  @override
  void paint(Canvas canvas, Size size) {
    for (final z in zones) {
      if (z.points.length < 3) continue;
      final base = _colorForType(z.type);
      final isActive = z.id == activeZoneId;

      final path = Path();
      double cx = 0;
      double cy = 0;
      for (var i = 0; i < z.points.length; i++) {
        final px = z.points[i][0] * size.width;
        final py = z.points[i][1] * size.height;
        cx += px;
        cy += py;
        if (i == 0) {
          path.moveTo(px, py);
        } else {
          path.lineTo(px, py);
        }
      }
      path.close();

      canvas.drawPath(
        path,
        Paint()
          ..color = base.withValues(alpha: isActive ? 0.32 : 0.18)
          ..style = PaintingStyle.fill,
      );
      canvas.drawPath(
        path,
        Paint()
          ..color = base
          ..style = PaintingStyle.stroke
          ..strokeWidth = isActive ? 2.5 : 1.5,
      );

      final tp = TextPainter(
        text: TextSpan(
          text: ' ${z.name} ',
          style: const TextStyle(
            color: Colors.white,
            fontSize: 11,
            fontWeight: FontWeight.w700,
            backgroundColor: Color(0xCC0B111B),
          ),
        ),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(
        canvas,
        Offset(
          (cx / z.points.length - tp.width / 2).clamp(
            4.0,
            math.max(4.0, size.width - tp.width - 4),
          ),
          (cy / z.points.length - tp.height / 2).clamp(
            4.0,
            math.max(4.0, size.height - tp.height - 4),
          ),
        ),
      );
    }

    if (dragStart != null && dragCurrent != null) {
      final rect = Rect.fromPoints(
        Offset(dragStart!.dx * size.width, dragStart!.dy * size.height),
        Offset(dragCurrent!.dx * size.width, dragCurrent!.dy * size.height),
      );
      canvas.drawRect(
        rect,
        Paint()
          ..color = const Color(0xFF2DD4BF).withValues(alpha: 0.25)
          ..style = PaintingStyle.fill,
      );
      canvas.drawRect(
        rect,
        Paint()
          ..color = const Color(0xFF2DD4BF)
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2,
      );
    }
  }

  @override
  bool shouldRepaint(covariant _ZonesPainter oldDelegate) =>
      oldDelegate.zones != zones ||
      oldDelegate.activeZoneId != activeZoneId ||
      oldDelegate.dragStart != dragStart ||
      oldDelegate.dragCurrent != dragCurrent;
}

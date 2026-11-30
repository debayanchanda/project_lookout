import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../../ai/zone_detector.dart';
import '../../models/home.dart';
import '../../services/hybrid_ai_bridge.dart';
import '../theme.dart';

/// Interactive Room Zone Editor shared across iOS and Android.
///
/// Supports:
/// - Viewing, drawing (drag-to-box), deleting, and saving normalized `0..1` zones
///   directly to Firestore `homes/{homeId}.zones` (live-synced to Web Hub).
/// - Optional LAN-only single snapshot fetch from local `go2rtc`
///   (`http://<HUB_LAN_IP>:1984/api/frame.jpeg?src=living_room`).
/// - One-tap "Auto-detect with AI" via Firebase AI Logic (on-device when available,
///   cloud Gemini fallback).
class ZoneEditorScreen extends StatefulWidget {
  const ZoneEditorScreen({
    super.key,
    required this.homeName,
    required this.initialZones,
    required this.bridge,
    required this.cloudModel,
    required this.onSaveZones,
    this.canSaveToHome = true,
  });

  final String homeName;
  final List<HomeZone> initialZones;
  final HybridAiPort bridge;
  final String cloudModel;
  final Future<void> Function(List<HomeZone> zones) onSaveZones;
  final bool canSaveToHome;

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

  late List<HomeZone> _zones;
  final _nameController = TextEditingController();
  final _snapshotUrlController = TextEditingController();
  String _selectedType = 'bed';
  String? _activeZoneId;
  Uint8List? _snapshotBytes;
  bool _loadingSnapshot = false;
  bool _livePreview = false;
  bool _liveFrameInFlight = false;
  Timer? _liveTimer;
  bool _detecting = false;
  bool _saving = false;
  String? _statusMessage;

  // Drag-to-draw normalized rectangle state (0..1)
  Offset? _dragStart;
  Offset? _dragCurrent;

  @override
  void initState() {
    super.initState();
    _zones = List<HomeZone>.from(widget.initialZones);
    _loadSavedSnapshotUrl();
  }

  @override
  void dispose() {
    _stopLivePreview();
    _nameController.dispose();
    _snapshotUrlController.dispose();
    super.dispose();
  }

  void _stopLivePreview() {
    _liveTimer?.cancel();
    _liveTimer = null;
    _livePreview = false;
  }

  Future<void> _toggleLivePreview() async {
    if (_livePreview) {
      setState(() {
        _stopLivePreview();
        _statusMessage = 'Live camera preview paused.';
      });
      return;
    }
    final ok = await _fetchLocalSnapshot(silentSuccess: true);
    if (!ok || !mounted) return;
    setState(() {
      _livePreview = true;
      _statusMessage =
          'Live Wi-Fi camera view active (~2 fps, 0 B uploaded). Zones shown live on top.';
    });
    _liveTimer?.cancel();
    _liveTimer = Timer.periodic(const Duration(milliseconds: 450), (_) {
      if (!mounted || !_livePreview || _liveFrameInFlight) return;
      _pollLiveFrame();
    });
  }

  Future<void> _pollLiveFrame() async {
    final rawUrl = _snapshotUrlController.text.trim();
    final uri = Uri.tryParse(rawUrl);
    if (uri == null || !uri.hasScheme || !uri.hasAuthority) return;
    _liveFrameInFlight = true;
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 3);
    try {
      final req = await client.getUrl(uri);
      final resp = await req.close().timeout(const Duration(seconds: 4));
      if (resp.statusCode == 200) {
        final chunks = <int>[];
        await for (final chunk in resp) {
          chunks.addAll(chunk);
        }
        if (mounted && chunks.isNotEmpty) {
          setState(() => _snapshotBytes = Uint8List.fromList(chunks));
        }
      }
    } catch (_) {
      // Keep last good frame on transient Wi-Fi drop.
    } finally {
      client.close(force: true);
      _liveFrameInFlight = false;
    }
  }

  Future<void> _loadSavedSnapshotUrl() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString(_snapshotPrefKey);
    if (saved != null && saved.isNotEmpty && mounted) {
      _snapshotUrlController.text = saved;
    }
  }

  Future<bool> _fetchLocalSnapshot({bool silentSuccess = false}) async {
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

    setState(() {
      _loadingSnapshot = true;
      _statusMessage = null;
    });

    final client = HttpClient()..connectionTimeout = const Duration(seconds: 5);
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(_snapshotPrefKey, rawUrl);

      final req = await client.getUrl(uri);
      final resp = await req.close().timeout(const Duration(seconds: 8));
      if (resp.statusCode != 200) {
        throw HttpException('HTTP ${resp.statusCode}');
      }
      final chunks = <int>[];
      await for (final chunk in resp) {
        chunks.addAll(chunk);
      }
      if (!mounted) return false;
      setState(() {
        _snapshotBytes = Uint8List.fromList(chunks);
        if (!silentSuccess) {
          _statusMessage =
              'Loaded local room snapshot. Tap Live View, Auto-detect AI, or drag to draw zones.';
        }
      });
      return true;
    } catch (e) {
      if (!mounted) return false;
      setState(() {
        _statusMessage =
            'Could not reach local go2rtc snapshot ($e). Make sure your phone and Hub are on the same Wi-Fi.';
      });
      return false;
    } finally {
      client.close(force: true);
      if (mounted) setState(() => _loadingSnapshot = false);
    }
  }

  Future<void> _autoDetectZones() async {
    final bytes = _snapshotBytes;
    if (bytes == null || bytes.isEmpty) {
      setState(() {
        _statusMessage =
            'Load a local room snapshot from go2rtc first so AI can see your room.';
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
      );
      if (!mounted) return;
      if (out.error != null) {
        setState(() => _statusMessage = 'Auto-detect error: ${out.error}');
        return;
      }
      if (out.zones.isEmpty) {
        setState(() {
          _statusMessage =
              'No clear bed, sofa, TV, or doorway zones found. Drag on the image to draw them manually.';
        });
        return;
      }
      setState(() {
        _zones = out.zones;
        _activeZoneId = out.zones.first.id;
        final via = out.source == 'on_device'
            ? 'on-device AI'
            : 'Gemini (Firebase AI Logic)';
        _statusMessage =
            'Detected ${out.zones.length} zones via $via (${out.latencyMs} ms). Review and tap Save.';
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
    final x1 = (math.min(start.dx, end.dx).clamp(0.0, 1.0) * 1000).round() / 1000;
    final y1 = (math.min(start.dy, end.dy).clamp(0.0, 1.0) * 1000).round() / 1000;
    final x2 = (math.max(start.dx, end.dx).clamp(0.0, 1.0) * 1000).round() / 1000;
    final y2 = (math.max(start.dy, end.dy).clamp(0.0, 1.0) * 1000).round() / 1000;
    if (x2 - x1 < 0.04 || y2 - y1 < 0.04) return;

    final typedName = _nameController.text.trim();
    final defaultLabel = _zoneTypes
        .firstWhere((e) => e.$1 == _selectedType, orElse: () => _zoneTypes.last)
        .$2;
    final zone = HomeZone(
      id: 'zone-${DateTime.now().millisecondsSinceEpoch}',
      name: typedName.isNotEmpty ? typedName : defaultLabel,
      type: _selectedType,
      points: [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
      ],
    );
    setState(() {
      _zones = [..._zones, zone];
      _activeZoneId = zone.id;
      _nameController.clear();
      _statusMessage = 'Added "${zone.name}" zone. Tap Save to sync with Hub.';
    });
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _statusMessage = null;
    });
    try {
      await widget.onSaveZones(_zones);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Saved ${_zones.length} room zone${_zones.length == 1 ? '' : 's'} to ${widget.homeName}.',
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
    return Scaffold(
      backgroundColor: LookoutTheme.surfaceBg,
      appBar: AppBar(
        backgroundColor: LookoutTheme.surfaceBg,
        title: const Text('Room Zones'),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 12),
            child: FilledButton(
              onPressed: _saving ? null : _save,
              child: Text(_saving ? 'Saving…' : 'Save'),
            ),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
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

          // Local Wi-Fi go2rtc snapshot + Auto-detect card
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
                  'Local Camera Snapshot (Optional · Wi-Fi Only)',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: LookoutTheme.ink,
                  ),
                ),
                const SizedBox(height: 6),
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
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed:
                            _loadingSnapshot ? null : _toggleLivePreview,
                        icon: _loadingSnapshot
                            ? const SizedBox(
                                width: 14,
                                height: 14,
                                child:
                                    CircularProgressIndicator(strokeWidth: 2),
                              )
                            : Icon(
                                _livePreview
                                    ? Icons.pause_circle_outline
                                    : Icons.videocam_outlined,
                                size: 17,
                              ),
                        label: Text(_livePreview ? 'Pause Live' : 'Live View'),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: (_detecting || _snapshotBytes == null)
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
                            _detecting ? 'Detecting…' : 'Auto-detect AI'),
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
                  final size =
                      Size(constraints.maxWidth, constraints.maxHeight);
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
                          const Center(
                            child: Padding(
                              padding: EdgeInsets.all(20),
                              child: Text(
                                'Drag anywhere to draw a zone box\n(or load a local go2rtc snapshot above)',
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  color: Colors.white60,
                                  fontSize: 12,
                                ),
                              ),
                            ),
                          ),
                        CustomPaint(
                          painter: _ZonesPainter(
                            zones: _zones,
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
                  'Draw New Zone (Drag on Canvas)',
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
                'Configured Zones (${_zones.length})',
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w700,
                  color: LookoutTheme.ink,
                ),
              ),
              const Spacer(),
              if (_zones.isNotEmpty)
                TextButton(
                  onPressed: () => setState(() {
                    _zones = [];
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
          if (_zones.isEmpty)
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
            ..._zones.map(
              (z) => Container(
                margin: const EdgeInsets.only(bottom: 8),
                decoration: BoxDecoration(
                  color: LookoutTheme.cardBg,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(
                    color: _activeZoneId == z.id
                        ? LookoutTheme.primary
                        : LookoutTheme.border,
                  ),
                ),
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
                    icon: const Icon(Icons.delete_outline,
                        color: LookoutTheme.urgent, size: 20),
                    onPressed: () => setState(() {
                      _zones = _zones.where((e) => e.id != z.id).toList();
                      if (_activeZoneId == z.id) _activeZoneId = null;
                    }),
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
          (cx / z.points.length - tp.width / 2)
              .clamp(4.0, math.max(4.0, size.width - tp.width - 4)),
          (cy / z.points.length - tp.height / 2)
              .clamp(4.0, math.max(4.0, size.height - tp.height - 4)),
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

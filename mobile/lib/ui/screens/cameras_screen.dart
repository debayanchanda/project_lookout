import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

import '../../models/home.dart';
import '../../models/home_camera.dart';
import '../../services/go2rtc_session.dart';
import '../../services/remote_camera_view.dart';
import '../theme.dart';
import '../widgets/lookout_header.dart';

class CamerasScreen extends StatefulWidget {
  const CamerasScreen({
    super.key,
    required this.home,
    required this.cameras,
    required this.cameraHealth,
    required this.remoteAccess,
    required this.openRemote,
  });

  final Stream<HomeDoc?> home;
  final Stream<List<HomeCamera>> cameras;
  final Stream<Map<String, CameraHealth>> cameraHealth;
  final Stream<bool?> remoteAccess;
  final Future<RemoteCameraView> Function(String cameraId) openRemote;

  @override
  State<CamerasScreen> createState() => _CamerasScreenState();
}

class _CamerasScreenState extends State<CamerasScreen> {
  late final StreamSubscription<HomeDoc?> _homeSubscription;
  late final StreamSubscription<bool?> _remoteSubscription;
  late final StreamSubscription<Map<String, CameraHealth>> _healthSubscription;
  late final Timer _healthTimer;
  Map<String, CameraHealth> _health = {};
  HomeDoc? _home;
  bool _loading = true;
  bool? _remoteAllowed;
  _CameraConnection? _connection;
  Timer? _privacyTimer;
  String? _selectedId;

  @override
  void initState() {
    super.initState();
    _homeSubscription = widget.home.listen(
      _setHome,
      onError: (Object _) => _setHome(null),
    );
    _remoteSubscription = widget.remoteAccess.listen(
      _setRemoteAccess,
      onError: (Object _) => _setRemoteAccess(null),
    );
    _healthSubscription = widget.cameraHealth.listen(
      _setHealth,
      onError: (Object _) => _setHealth({}),
    );
    _healthTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (mounted) setState(() {});
    });
  }

  void _setRemoteAccess(bool? enabled) {
    if (!mounted) return;
    setState(() {
      _remoteAllowed = enabled;
      if (enabled != true && _connection == _CameraConnection.remote) {
        _connection = null;
      }
    });
  }

  void _setHealth(Map<String, CameraHealth> health) {
    if (mounted) setState(() => _health = health);
  }

  void _setHome(HomeDoc? home) {
    if (!mounted) return;
    _privacyTimer?.cancel();
    final until = home?.privacyUntil;
    if (until != null) {
      final remaining = until.difference(DateTime.now());
      if (remaining > Duration.zero) {
        _privacyTimer = Timer(remaining, () {
          if (mounted) setState(() {});
        });
      }
    }
    setState(() {
      _home = home;
      _loading = false;
      if (home == null || home.settings.strictLocal || home.isPrivacyActive()) {
        _connection = null;
      }
    });
  }

  @override
  void dispose() {
    unawaited(_homeSubscription.cancel());
    unawaited(_remoteSubscription.cancel());
    unawaited(_healthSubscription.cancel());
    _healthTimer.cancel();
    _privacyTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final home = _home;
    return LookoutPageScaffold(
      title: 'Cameras',
      homeName: home?.name,
      body: SafeArea(
        top: !LookoutPageScaffold.usesGlass(context),
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : home == null
            ? const _CameraMessage(
                icon: Icons.lock_outline,
                text: 'This home is unavailable.',
              )
            : home.isPrivacyActive()
            ? const _CameraMessage(
                icon: Icons.videocam_off_outlined,
                text: 'Live video is paused while Privacy Mode is on.',
              )
            : _buildCatalog(allowRemote: !home.settings.strictLocal),
      ),
    );
  }

  Widget _buildCatalog({required bool allowRemote}) {
    return StreamBuilder<List<HomeCamera>>(
      stream: widget.cameras,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const _CameraMessage(
            icon: Icons.lock_outline,
            text: 'The camera list is unavailable.',
          );
        }
        final cameras = snapshot.data;
        if (cameras == null) {
          return const Center(child: CircularProgressIndicator());
        }
        if (cameras.isEmpty) {
          return const _CameraMessage(
            icon: Icons.videocam_outlined,
            text: 'Add a camera in Lookout on the Hub to watch it here.',
          );
        }
        final selected =
            cameras.where((camera) => camera.id == _selectedId).firstOrNull ??
            cameras.first;
        final canWatchRemotely = allowRemote && _remoteAllowed == true;
        // A cached setting cannot identify the current network. Ask before
        // contacting a private address when the viewer may be away from home.
        final chooseConnection = _connection == null && _remoteAllowed != false;
        final remote =
            canWatchRemotely && _connection == _CameraConnection.remote;

        return Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: ListView.builder(
              padding: EdgeInsets.fromLTRB(
                16,
                8 + LookoutPageScaffold.topInset(context),
                16,
                24,
              ),
              itemCount: cameras.length + 1,
              itemBuilder: (context, index) {
                if (index == 0) {
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (chooseConnection) ...[
                          const Text(
                            'Choose a connection',
                            style: LookoutTheme.sectionTitle,
                          ),
                          const SizedBox(height: 10),
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              OutlinedButton.icon(
                                onPressed: () => setState(() {
                                  _connection = _CameraConnection.local;
                                }),
                                icon: const Icon(Icons.wifi_rounded),
                                label: const Text('Home Wi-Fi'),
                              ),
                              if (canWatchRemotely)
                                FilledButton.icon(
                                  onPressed: () => setState(() {
                                    _connection = _CameraConnection.remote;
                                  }),
                                  icon: const Icon(Icons.public),
                                  label: const Text('Watch remotely'),
                                ),
                            ],
                          ),
                        ] else ...[
                          _CameraPlayer(
                            key: ValueKey((
                              selected.id,
                              selected.signalUrl,
                              remote,
                            )),
                            camera: selected,
                            openRemote: remote
                                ? () => widget.openRemote(selected.id)
                                : null,
                          ),
                          if (canWatchRemotely)
                            TextButton.icon(
                              onPressed: () => setState(() {
                                _connection = remote
                                    ? _CameraConnection.local
                                    : _CameraConnection.remote;
                              }),
                              icon: Icon(
                                remote ? Icons.wifi_rounded : Icons.public,
                              ),
                              label: Text(
                                remote
                                    ? 'Watch on home Wi-Fi'
                                    : 'Watch remotely',
                              ),
                            ),
                        ],
                      ],
                    ),
                  );
                }
                final camera = cameras[index - 1];
                final active = camera.id == selected.id;
                final status = _health[camera.id]?.statusAt(DateTime.now());
                return Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Card(
                    clipBehavior: Clip.antiAlias,
                    child: ListTile(
                      selected: active,
                      leading: const Icon(Icons.videocam_outlined),
                      title: Text(camera.name),
                      subtitle: status == null ? null : Text(status),
                      trailing: Icon(
                        active ? Icons.check_rounded : Icons.chevron_right,
                      ),
                      onTap: active
                          ? null
                          : () => setState(() => _selectedId = camera.id),
                    ),
                  ),
                );
              },
            ),
          ),
        );
      },
    );
  }
}

class _CameraMessage extends StatelessWidget {
  const _CameraMessage({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, color: LookoutTheme.muted, size: 30),
            const SizedBox(height: 12),
            Text(text, textAlign: TextAlign.center),
          ],
        ),
      ),
    );
  }
}

enum _Playback { connecting, live, unavailable, paused }

enum _CameraConnection { local, remote }

class _CameraPlayer extends StatefulWidget {
  const _CameraPlayer({super.key, required this.camera, this.openRemote});

  final HomeCamera camera;
  final Future<RemoteCameraView> Function()? openRemote;

  @override
  State<_CameraPlayer> createState() => _CameraPlayerState();
}

class _CameraPlayerState extends State<_CameraPlayer>
    with WidgetsBindingObserver, AutomaticKeepAliveClientMixin {
  Go2rtcSession? _session;
  Timer? _firstFrameTimer;
  Timer? _retryTimer;
  int _retryCount = 0;
  _Playback _playback = _Playback.connecting;

  // Keep a selected feed alive as the user scrolls the camera list.
  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle == null || lifecycle == AppLifecycleState.resumed) {
      _connect();
    } else {
      _playback = _Playback.paused;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _retryCount = 0;
      if (widget.openRemote == null) _connect();
    } else {
      _stop();
      setState(() => _playback = _Playback.paused);
    }
  }

  void _connect() {
    _stop();
    final session = Go2rtcSession();
    setState(() {
      _session = session;
      _playback = _Playback.connecting;
    });
    _firstFrameTimer = Timer(
      Duration(seconds: widget.openRemote == null ? 13 : 42),
      () => _retry(session),
    );
    unawaited(
      session
          .connect(
            widget.camera,
            onFrame: () {
              if (!mounted || _session != session) return;
              _firstFrameTimer?.cancel();
              _retryCount = 0;
              setState(() => _playback = _Playback.live);
            },
            onLost: () => _retry(session),
            openRemote: widget.openRemote,
          )
          .catchError((Object error) => _retry(session)),
    );
  }

  void _retry(Go2rtcSession session) {
    if (!mounted || _session != session) return;
    _stop();
    setState(() => _playback = _Playback.unavailable);
    if (widget.openRemote != null) return;
    // Keep reconnecting after a network change without polling an offline Hub.
    final delay = const [2, 4, 8, 16, 20][_retryCount.clamp(0, 4).toInt()];
    _retryCount++;
    _retryTimer = Timer(Duration(seconds: delay), _connect);
  }

  void _stop() {
    _firstFrameTimer?.cancel();
    _retryTimer?.cancel();
    final session = _session;
    _session = null;
    if (session != null) {
      unawaited(session.dispose().catchError((Object _) {}));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stop();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final session = _session;
    final remote = widget.openRemote != null;
    final status = switch (_playback) {
      _Playback.live => remote ? 'Live · Remote' : 'Live',
      _Playback.connecting => 'Connecting…',
      _Playback.unavailable =>
        remote
            ? 'Remote viewing is unavailable. Check the Hub and try again.'
            : 'Camera unavailable. Check your home Wi-Fi.',
      _Playback.paused => 'Playback paused',
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ClipRRect(
          borderRadius: BorderRadius.circular(16),
          child: AspectRatio(
            aspectRatio: 16 / 9,
            child: ColoredBox(
              color: LookoutTheme.primaryDark,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (session != null) RTCVideoView(session.renderer),
                  if (_playback != _Playback.live)
                    Center(
                      child: _playback == _Playback.connecting
                          ? const CircularProgressIndicator(color: Colors.white)
                          : const Icon(
                              Icons.videocam_off_outlined,
                              color: Colors.white,
                              size: 30,
                            ),
                    ),
                ],
              ),
            ),
          ),
        ),
        const SizedBox(height: 12),
        Text(widget.camera.name, style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 2),
        Semantics(
          liveRegion: true,
          child: Text(
            status,
            style: const TextStyle(color: LookoutTheme.muted),
          ),
        ),
        if (_playback == _Playback.unavailable)
          TextButton(onPressed: _connect, child: const Text('Retry')),
        if (remote && _playback == _Playback.paused)
          TextButton(onPressed: _connect, child: const Text('Resume')),
      ],
    );
  }
}

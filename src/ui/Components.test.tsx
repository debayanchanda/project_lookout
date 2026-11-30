import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AlertDoc, EscalationReason, NoteDoc, Zone } from '@contract/types';
import {
  DECISION_LABELS,
  DEMO_PREVIEW_BANNER,
  DISCLAIMER_TEXT,
  REASON_TOOLTIPS,
  ROUTE_LABELS,
} from '@/alerts/copy';
import {
  AlertCard,
  AnswerBubble,
  AskBar,
  AskChips,
  ChatPreview,
  ConfirmDialog,
  DEFAULT_ASK_CHIPS,
  Disclaimer,
  EmailPreview,
  EmptyState,
  EscalationTimeline,
  NoteRow,
  PairingCodeDisplay,
  ReasonChip,
  RouteBadge,
  StatusPill,
  StickFigureCanvas,
  TelemetryBar,
  Toast,
  ZoneOverlay,
} from './index';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const EPOCH = Date.UTC(2026, 10, 29, 14, 2, 0);

describe('Shared UI component library', () => {
  it('StatusPill displays HubState labels, privacyUntilLabel, and FPS badge', () => {
    const { rerender } = render(<StatusPill state="monitoring" fps={14.6} />);
    expect(screen.getByText('Monitoring')).toBeInTheDocument();
    expect(screen.getByText('15 fps')).toBeInTheDocument();

    rerender(<StatusPill state="privacy" privacyUntilLabel="08:00" />);
    expect(screen.getByText('Privacy until 08:00')).toBeInTheDocument();

    rerender(<StatusPill state="offline" fps={12} />);
    expect(screen.getByText('Offline')).toBeInTheDocument();
    expect(screen.queryByText(/fps/)).not.toBeInTheDocument();

    rerender(<StatusPill state="limited" />);
    expect(screen.getByText('Coverage limited')).toBeInTheDocument();
  });

  it('RouteBadge and ReasonChip render exact spec labels and tooltips for all variants', () => {
    const { unmount } = render(
      <div>
        <RouteBadge route="on_device" />
        <RouteBadge route="in_cloud" />
        <RouteBadge route="pose_only" />
        <RouteBadge route="blocked" />
      </div>,
    );
    expect(screen.getByText(ROUTE_LABELS.on_device)).toBeInTheDocument();
    expect(screen.getByText(ROUTE_LABELS.in_cloud)).toBeInTheDocument();
    expect(screen.getByText(ROUTE_LABELS.pose_only)).toBeInTheDocument();
    expect(screen.getByText(ROUTE_LABELS.blocked)).toBeInTheDocument();
    unmount();

    const reasons = Object.keys(REASON_TOOLTIPS) as EscalationReason[];
    render(
      <div>
        {reasons.map((r) => (
          <ReasonChip key={r} reason={r} />
        ))}
      </div>,
    );
    for (const r of reasons) {
      expect(screen.getByTitle(REASON_TOOLTIPS[r])).toBeInTheDocument();
    }
  });

  it('TelemetryBar keeps attempt totals without byte counters and toggles AI mode', () => {
    const onToggle = vi.fn();
    render(
      <TelemetryBar
        counters={{
          onDevice: 4,
          cloud: 1,
          poseOnly: 2,
          blocked: 0,
          imageBytes: 15360,
          videoBytes: 0,
        }}
        entries={[
          {
            id: 'e1',
            task: 'fall_check',
            route: 'on_device',
            at: EPOCH,
            ok: true,
          },
        ]}
        strictLocal={false}
        onToggleStrictLocal={onToggle}
        aiAvailability={{ text: 'ready', image: 'ready' }}
      />,
    );

    expect(screen.queryByText(/bytes to cloud/i)).not.toBeInTheDocument();
    expect(screen.getByText('On-device attempts')).toBeInTheDocument();
    expect(screen.getByText('Cloud attempts')).toBeInTheDocument();
    expect(screen.queryByText('15 KB')).not.toBeInTheDocument();
    expect(screen.getByText('On-device · Gemini Nano')).toBeInTheDocument();

    const strictBtn = screen.getByRole('radio', { name: /strict local ai/i });
    fireEvent.click(strictBtn);
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('AlertCard renders urgent assertive alert, Sent late pill, decision label, and actions', () => {
    const onAck = vi.fn();
    const onDetails = vi.fn();
    const alert: AlertDoc = {
      type: 'fall',
      severity: 'urgent',
      status: 'open',
      title: 'Possible fall in the kitchen',
      contextLine: 'On the floor beside the table, not moving',
      zone: 'kitchen',
      detectedAt: EPOCH,
      serverAt: { seconds: Math.floor(EPOCH / 1000), nanoseconds: 0 },
      decision: 'confirmed_in_cloud',
      route: { steps: [] },
      hasImage: false,
      escalationLevel: 0,
      sentLate: true,
    };

    const { container } = render(
      <AlertCard alert={alert} tz="UTC" onAcknowledge={onAck} onDetails={onDetails} />,
    );

    expect(container.querySelector('[aria-live="assertive"]')).not.toBeNull();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByText('Sent late')).toBeInTheDocument();
    expect(screen.getByText(DECISION_LABELS.confirmed_in_cloud)).toBeInTheDocument();
    expect(screen.getByText('14:02')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /acknowledge/i }));
    fireEvent.click(screen.getByRole('button', { name: /details/i }));
    expect(onAck).toHaveBeenCalledTimes(1);
    expect(onDetails).toHaveBeenCalledTimes(1);
  });

  it('NoteRow displays HH:MM–HH:MM range, concern text, and expands summary & simulated badge', () => {
    const note: NoteDoc = {
      detectedAt: Date.UTC(2026, 10, 29, 12, 35, 0),
      untilAt: Date.UTC(2026, 10, 29, 12, 58, 0),
      serverAt: { seconds: Math.floor(EPOCH / 1000), nanoseconds: 0 },
      activity: 'eating at the table',
      posture: 'sitting',
      zone: 'kitchen',
      concern: 'low',
      summary: 'Having lunch quietly at the kitchen table.',
      source: 'on_device',
      latencyMs: 280,
      simulated: true,
    };

    render(<NoteRow note={note} tz="UTC" />);
    expect(screen.getByText('12:35–12:58')).toBeInTheDocument();
    expect(screen.getByText('Low concern')).toBeInTheDocument();
    expect(screen.getByText('eating at the table')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('Having lunch quietly at the kitchen table.')).toBeInTheDocument();
    expect(screen.getByText('Simulated demo note')).toBeInTheDocument();
  });

  it('AskChips, AskBar, and AnswerBubble handle questions, pending caption, and time citations', () => {
    const onSubmit = vi.fn();
    render(<AskBar onSubmit={onSubmit} pending={false} />);

    // Default chips rendered
    for (const chip of DEFAULT_ASK_CHIPS) {
      expect(screen.getByRole('button', { name: chip })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: DEFAULT_ASK_CHIPS[0] }));
    expect(onSubmit).toHaveBeenCalledWith(DEFAULT_ASK_CHIPS[0]);

    const input = screen.getByPlaceholderText('Ask about her day…');
    fireEvent.change(input, { target: { value: 'Did she take a nap?' } });
    fireEvent.click(screen.getByRole('button', { name: /^ask$/i }));
    expect(onSubmit).toHaveBeenCalledWith('Did she take a nap?');

    const onTimeClick = vi.fn();
    render(
      <div>
        <AnswerBubble
          question="When did she last eat?"
          answer={{
            answer: 'She was eating at the kitchen table between 12:35 and 12:58.',
            noteTimes: ['12:35', '12:58'],
            confidence: 'found',
            source: 'on_device',
            latencyMs: 900,
          }}
          onTimeClick={onTimeClick}
        />
        <AnswerBubble
          answer={{
            answer: 'Cloud summary answer.',
            noteTimes: [],
            confidence: 'partial',
            source: 'in_cloud',
            latencyMs: 1400,
          }}
        />
        <AnswerBubble
          answer={{
            answer: 'Home computer answer.',
            noteTimes: [],
            confidence: 'found',
            source: 'on_device',
            latencyMs: 1100,
            viaHub: true,
          }}
        />
      </div>,
    );

    expect(screen.getByText('On this device · 0.9 s')).toBeInTheDocument();
    expect(screen.getByText('Cloud · 1.4 s')).toBeInTheDocument();
    expect(screen.getByText('Home computer · 1.1 s')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '12:35' }));
    expect(onTimeClick).toHaveBeenCalledWith('12:35');

    // AskChips standalone smoke
    const onSelect = vi.fn();
    render(<AskChips chips={['Quick check']} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Quick check' }));
    expect(onSelect).toHaveBeenCalledWith('Quick check');
  });

  it('EmailPreview and ChatPreview show DEMO_PREVIEW_BANNER with zero third-party logos', () => {
    const onAck = vi.fn();
    const { container } = render(
      <div>
        <EmailPreview
          title="Possible fall in the kitchen"
          contextLine="Confirmed by on-device AI"
          detectedAt={EPOCH}
          decision="confirmed_on_device"
          tz="UTC"
          onAcknowledgeClick={onAck}
        />
        <ChatPreview
          homeName="Mum's flat"
          title="Possible fall in the kitchen"
          contextLine="Confirmed by on-device AI"
          detectedAt={EPOCH}
          decision="confirmed_on_device"
          tz="UTC"
          thumbnailUrl="data:image/jpeg;base64,abc"
          allowThumbnail={false}
        />
      </div>,
    );

    expect(screen.getAllByText(DEMO_PREVIEW_BANNER)).toHaveLength(2);
    expect(screen.getByText(/alerts@lookout\.local/i)).toBeInTheDocument();
    expect(screen.getByText('you@example.com')).toBeInTheDocument();
    // Thumbnail must NOT render when allowThumbnail=false
    expect(container.querySelector('img')).toBeNull();
    // Zero third-party brand mentions
    expect(container.textContent).not.toMatch(/telegram|whatsapp|tapo/i);

    fireEvent.click(screen.getByRole('button', { name: /open & acknowledge/i }));
    expect(onAck).toHaveBeenCalledTimes(1);
  });

  it('EscalationTimeline shows 0/2/5 min progression and stops on acknowledge', () => {
    const onAck = vi.fn();
    const { rerender } = render(
      <EscalationTimeline level={1} onAcknowledge={onAck} />,
    );
    expect(screen.getByText('Main caregiver')).toBeInTheDocument();
    expect(screen.getByText('Re-send notice')).toBeInTheDocument();
    expect(screen.getByText('Backup contacts')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /acknowledge/i }));
    expect(onAck).toHaveBeenCalledTimes(1);

    rerender(<EscalationTimeline level={1} acknowledged acknowledgedBy="Priya" />);
    expect(screen.getByText(/Escalation stopped · Acknowledged by Priya/i)).toBeInTheDocument();

    // Respects prefers-reduced-motion in autoDemo mode
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    rerender(<EscalationTimeline autoDemo level={0} />);
    expect(screen.getByText(/Reduced motion active/i)).toBeInTheDocument();
  });

  it('StickFigureCanvas draws skeleton strokes & ZoneOverlay renders polygons and labels', () => {
    const strokeSpy = vi.fn();
    const fillRectSpy = vi.fn();
    const fakeCtx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      clearRect: vi.fn(),
      fillRect: fillRectSpy,
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      stroke: strokeSpy,
      fill: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 32 })),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      shadowColor: '',
      shadowBlur: 0,
      font: '',
      textBaseline: 'middle',
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      fakeCtx as unknown as CanvasRenderingContext2D,
    );
    const landmarks = Array.from({ length: 33 }, (_, i) => ({
      x: 0.4 + (i % 3) * 0.05,
      y: 0.2 + (i / 33) * 0.6,
      visibility: 0.95,
    }));
    const zones: Zone[] = [
      {
        id: 'z1',
        name: 'kitchen',
        type: 'normal',
        points: [
          [0.1, 0.1],
          [0.4, 0.1],
          [0.4, 0.5],
          [0.1, 0.5],
        ],
      },
      {
        id: 'z2',
        name: 'sofa',
        type: 'sofa',
        points: [
          [0.5, 0.5],
          [0.9, 0.5],
          [0.9, 0.9],
          [0.5, 0.9],
        ],
      },
    ];

    const { container } = render(
      <div className="relative h-64 w-96">
        <StickFigureCanvas
          privacyOnly
          tracks={[
            { id: 'P1', landmarks, fallen: false },
            { id: 'P2', landmarks, fallen: true },
          ]}
        />
        <ZoneOverlay zones={zones} />
      </div>,
    );

    expect(fillRectSpy).toHaveBeenCalled();
    expect(strokeSpy).toHaveBeenCalled();
    expect(screen.getByText(/Stick-figure view · video hidden/i)).toBeInTheDocument();
    expect(screen.getByText('kitchen')).toBeInTheDocument();
    expect(screen.getByText('sofa')).toBeInTheDocument();
    expect(container.querySelectorAll('polygon')).toHaveLength(2);
  });

  it('PairingCodeDisplay renders 6 spaced digits, countdown, and New code action', () => {
    const onRegenerate = vi.fn();
    render(
      <PairingCodeDisplay
        code="482917"
        qr="fsm://pair?code=482917"
        expiresAt={Date.now() + 15 * 60_000}
        onRegenerate={onRegenerate}
      />,
    );

    expect(screen.getByLabelText('Pairing code 4 8 2 9 1 7')).toBeInTheDocument();
    expect(screen.getByRole('timer')).toHaveTextContent(/Expires in 1[45]:/);

    fireEvent.click(screen.getByRole('button', { name: /new code/i }));
    expect(onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('Toast, ConfirmDialog (type-to-confirm), EmptyState, and Disclaimer work cleanly', () => {
    const onDismiss = vi.fn();
    const onConfirm = vi.fn();
    const onAction = vi.fn();

    render(
      <div>
        <Toast open variant="warning" message="Camera offline, reconnecting (8 s)" onDismiss={onDismiss} />
        <ConfirmDialog
          open
          destructive
          title="Delete this home"
          description="This permanently removes all alerts and notes."
          confirmLabel="Delete home"
          confirmMatchText="Mum's flat"
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
        <EmptyState
          title="No alerts today"
          description="Last seen 14:02 in the sofa."
          actionLabel="Ask about today"
          onAction={onAction}
        />
        <Disclaimer />
      </div>,
    );

    expect(screen.getByText('Camera offline, reconnecting (8 s)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /dismiss notification/i }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Confirm button disabled until exact text typed
    const deleteBtn = screen.getByRole('button', { name: 'Delete home' });
    expect(deleteBtn).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText("Mum's flat"), {
      target: { value: "Mum's flat" },
    });
    expect(deleteBtn).not.toBeDisabled();
    fireEvent.click(deleteBtn);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Ask about today' }));
    expect(onAction).toHaveBeenCalledTimes(1);

    expect(screen.getByText(DISCLAIMER_TEXT)).toBeInTheDocument();
  });
});

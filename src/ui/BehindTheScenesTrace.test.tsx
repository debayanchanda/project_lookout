import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AiLogEntry } from '@/types/app';
import { REASON_SHORT_LABELS, REASON_TOOLTIPS, ROUTE_LABELS } from '@/alerts/copy';
import { BehindTheScenesTrace } from './BehindTheScenesTrace';

afterEach(cleanup);

const BASE_TIME = Date.UTC(2026, 10, 29, 14, 2, 0); // 14:02 UTC

describe('BehindTheScenesTrace', () => {
  it('renders route badges, reason chip tooltip from §18.14, counters, and Video bytes 0 B', () => {
    const entries: AiLogEntry[] = [
      {
        id: 'step-1',
        task: 'fall_check',
        route: 'on_device',
        result: 'unclear',
        latencyMs: 320,
        at: BASE_TIME,
        ok: true,
        rawJson: JSON.stringify({ scene: 'unclear', reason: 'low contrast near chair' }),
      },
      {
        id: 'step-2',
        task: 'fall_check',
        route: 'in_cloud',
        reason: 'unclear',
        result: 'fallen',
        latencyMs: 910,
        imageBytes: 18432, // 18 KB
        at: BASE_TIME + 1_000,
        ok: true,
        rawJson: JSON.stringify({ scene: 'fallen', reason: 'person lying on floor' }),
      },
    ];

    render(
      <BehindTheScenesTrace
        entries={entries}
        counters={{
          onDevice: 1,
          cloud: 1,
          poseOnly: 0,
          blocked: 0,
          imageBytes: 18432,
          videoBytes: 0,
        }}
        tz="UTC"
      />,
    );

    // Exact route labels
    expect(screen.getByText(ROUTE_LABELS.on_device)).toBeInTheDocument();
    expect(screen.getByText('On-device · Gemini Nano')).toBeInTheDocument();
    expect(screen.getByText('Cloud · Gemini')).toBeInTheDocument();

    // Exact Video bytes 0 B guarantee & image bytes counter
    expect(screen.getAllByText(/Video bytes/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/0 B/).length).toBeGreaterThan(0);
    expect(screen.getByText(/18 KB/)).toBeInTheDocument();

    // Reason chip shows exact §18.14 short label & tooltip
    const reasonBtn = screen.getByRole('button', {
      name: new RegExp(REASON_SHORT_LABELS.unclear, 'i'),
    });
    expect(reasonBtn).toHaveAttribute('title', REASON_TOOLTIPS.unclear);
    expect(reasonBtn).toHaveAttribute('title', "The on-device AI wasn't sure.");

    // Focus reveals accessible tooltip popover
    fireEvent.focus(reasonBtn);
    expect(screen.getByRole('tooltip')).toHaveTextContent("The on-device AI wasn't sure.");

    // Live region is aria-live="polite"
    const liveContainer = document.querySelector('[aria-live="polite"]');
    expect(liveContainer).not.toBeNull();
  });

  it('orders entries reverse-chronologically and expands a row to reveal structured JSON', () => {
    const entries: AiLogEntry[] = [
      {
        id: 'older',
        task: 'note',
        route: 'on_device',
        result: 'sitting, reading',
        latencyMs: 240,
        at: BASE_TIME,
        ok: true,
        rawJson: JSON.stringify({ activity: 'reading', concern: 'none' }),
      },
      {
        id: 'newer',
        task: 'fall_check',
        route: 'in_cloud',
        reason: 'disagrees_with_pose',
        result: 'fallen',
        latencyMs: 850,
        imageBytes: 12288,
        at: BASE_TIME + 60_000, // 14:03
        ok: true,
        rawJson: JSON.stringify({ scene: 'fallen', reason: 'lying beside table' }),
      },
    ];

    render(<BehindTheScenesTrace entries={entries} tz="UTC" />);

    const expandButtons = screen.getAllByRole('button', { expanded: false });
    // First row button should be the newer entry (14:03 Fall check)
    expect(expandButtons[0]).toHaveTextContent('14:03');
    expect(expandButtons[0]).toHaveTextContent('Fall check');

    // Expand the first row
    fireEvent.click(expandButtons[0]);
    expect(expandButtons[0]).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/lying beside table/)).toBeInTheDocument();
    expect(screen.getByText(/"scene": "fallen"/)).toBeInTheDocument();
  });

  it('renders empty message when no trace entries exist and derives counters automatically', () => {
    render(
      <BehindTheScenesTrace
        entries={[]}
        emptyMessage="Waiting for first AI step…"
      />,
    );

    expect(screen.getByText('Waiting for first AI step…')).toBeInTheDocument();
    expect(screen.getByText(/0 KB/)).toBeInTheDocument();
  });
});

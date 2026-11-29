import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { AlertDoc } from '@contract/types';
import { TelemetryStore } from '@/ai/telemetry';
import { DEMO_PREVIEW_BANNER } from '@/alerts/copy';
import { createMemoryRepos, msToTimestamp, type WithId } from '@/data/repos';
import { DEMO_ASK_CHIPS } from '@/demo/demoMachine';
import { DemoPage, type DemoPageDeps } from './DemoPage';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_EPOCH = Date.UTC(2026, 10, 29, 8, 32, 0);

const SAMPLE_ALERT: WithId<AlertDoc> = {
  id: 'alert-test-1',
  type: 'fall',
  severity: 'urgent',
  status: 'open',
  title: 'Possible fall in the kitchen',
  contextLine: 'On the floor beside the table · Confirmed by cloud AI (second opinion)',
  zone: 'kitchen',
  detectedAt: SAMPLE_EPOCH,
  serverAt: msToTimestamp(SAMPLE_EPOCH),
  decision: 'confirmed_in_cloud',
  route: {
    steps: [
      {
        task: 'fall_check',
        route: 'on_device',
        reason: 'unclear',
        result: 'unclear',
        latencyMs: 820,
        at: SAMPLE_EPOCH + 1200,
      },
      {
        task: 'fall_check',
        route: 'in_cloud',
        reason: 'unclear',
        result: 'fallen',
        latencyMs: 1120,
        imageBytes: 40_960,
        at: SAMPLE_EPOCH + 2400,
      },
    ],
  },
  hasImage: false,
  escalationLevel: 0,
};

function renderDemo(initialDeps?: DemoPageDeps) {
  return render(
    <MemoryRouter initialEntries={['/demo']}>
      <Routes>
        <Route path="/demo" element={<DemoPage initialDeps={initialDeps} />} />
        <Route path="/" element={<div>Landing Home</div>} />
        <Route path="/try" element={<div>Try Sandbox</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('DemoPage', () => {
  it('preloads vision model with honest progress bar and enables Start only when ready', async () => {
    let resolvePreload: () => void = () => {};
    const preloadPromise = new Promise<void>((res) => {
      resolvePreload = res;
    });

    const store = new TelemetryStore();
    const memRepos = createMemoryRepos();

    renderDemo({
      telemetryStore: store,
      preloadPoseModel: async (onProgress) => {
        onProgress?.(40);
        await preloadPromise;
        onProgress?.(100);
      },
      ensureDemoHome: async () => ({
        homeId: 'demo-test-home',
        uid: 'demo-uid',
        repos: memRepos,
        offlineFallback: true,
      }),
      getAvailability: async () => ({ text: 'unavailable', image: 'unavailable' }),
    });

    const startBtn = screen.getByRole('button', { name: /^Start$/i });
    expect(startBtn).toBeDisabled();
    expect(screen.getByText(/Loading vision model \(8 MB\)/i)).toBeInTheDocument();

    // Non-Nano browser honesty notice appears
    await waitFor(() => {
      expect(
        screen.getByText(/No on-device model in this browser → cloud/i),
      ).toBeInTheDocument();
    });

    resolvePreload();

    await waitFor(() => {
      expect(startBtn).not.toBeDisabled();
    });
  });

  it('renders DEMO_PREVIEW_BANNER in alert step, acknowledges, advances to Ask, and renders AnswerBubble with route badge on chip click', async () => {
    const store = new TelemetryStore();
    store.record({
      task: 'fall_check',
      route: 'in_cloud',
      reason: 'no_on_device',
      result: 'fallen',
      latencyMs: 1120,
      imageBytes: 40_960,
      at: SAMPLE_EPOCH,
    });

    const fakeAskQuestion = vi.fn().mockResolvedValue({
      answer: 'She ate lunch at the kitchen table between 12:35 and 12:58.',
      noteTimes: ['12:35'],
      confidence: 'found' as const,
      source: 'on_device' as const,
      latencyMs: 900,
      at: SAMPLE_EPOCH + 5000,
      steps: [],
      rangeLabel: 'today',
      defaultedRange: true,
    });

    const fakeSummarizeDay = vi.fn().mockResolvedValue({
      value: {
        headline: 'A steady day with lunch at 12:35 and an afternoon nap.',
        bullets: ['Morning tea at 07:44', 'Ate lunch at 12:35'],
        concerns: [],
      },
      route: 'in_cloud' as const,
      latencyMs: 1400,
      steps: [],
    });

    renderDemo({
      telemetryStore: store,
      getAvailability: async () => ({ text: 'ready', image: 'ready' }),
      askQuestion: fakeAskQuestion,
      summarizeDay: fakeSummarizeDay,
      initialAlert: SAMPLE_ALERT,
      initialState: {
        step: 'alert',
        ready: true,
        preloadProgress: 100,
        alertId: SAMPLE_ALERT.id,
        episodeId: 'ep-1',
        episodeZone: 'kitchen',
        acknowledged: false,
      },
    });

    // Exact preview banner shown (at least once in banner + previews)
    expect(screen.getAllByText(DEMO_PREVIEW_BANNER).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Possible fall in the kitchen').length).toBeGreaterThanOrEqual(1);

    // Continue button requires Acknowledge first
    const continueBtn = screen.getByRole('button', { name: /Continue to Ask/i });
    expect(continueBtn).toBeDisabled();

    // Acknowledge stops escalation
    const ackButtons = screen.getAllByRole('button', { name: /^Acknowledge$/i });
    fireEvent.click(ackButtons[0]!);

    await waitFor(() => {
      expect(continueBtn).not.toBeDisabled();
    });
    expect(screen.getByText(/Escalation stopped/i)).toBeInTheDocument();

    // Advance to Ask step
    fireEvent.click(continueBtn);
    expect(screen.getByRole('heading', { name: /Ask about her day/i })).toBeInTheDocument();

    // All 4 exact DEMO_ASK_CHIPS appear
    for (const chip of DEMO_ASK_CHIPS) {
      expect(screen.getByRole('button', { name: chip })).toBeInTheDocument();
    }

    // Click first chip -> calls fakeAskQuestion -> renders AnswerBubble with route badge
    fireEvent.click(screen.getByRole('button', { name: 'When did she last eat?' }));

    await waitFor(() => {
      expect(fakeAskQuestion).toHaveBeenCalledTimes(1);
      expect(
        screen.getByText(/She ate lunch at the kitchen table between 12:35 and 12:58\./i),
      ).toBeInTheDocument();
    });

    expect(screen.getByText('On this device · 0.9 s')).toBeInTheDocument();

    // Clicking the HH:MM citation chip highlights the matching seeded timeline note
    fireEvent.click(screen.getByRole('button', { name: '12:35' }));
    expect(screen.getByText(/Timeline moment near 12:35/i)).toBeInTheDocument();
    expect(screen.getByText(/eating at the table/i)).toBeInTheDocument();

    // Clicking "Summarise her day" calls summarizeDay and renders Cloud route badge
    fireEvent.click(screen.getByRole('button', { name: 'Summarise her day' }));
    await waitFor(() => {
      expect(fakeSummarizeDay).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Cloud · 1.4 s')).toBeInTheDocument();
    });

    // Advance to Done summary
    fireEvent.click(screen.getByRole('button', { name: /Finish demo/i }));
    expect(
      screen.getByRole('heading', { name: /Here's what just ran on your machine/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByText('0 B').length).toBeGreaterThanOrEqual(1);
  });

  it('renders honest no_trigger screen without fabricating an alert', () => {
    const store = new TelemetryStore();
    renderDemo({
      telemetryStore: store,
      getAvailability: async () => ({ text: 'unavailable', image: 'unavailable' }),
      initialState: {
        step: 'no_trigger',
        ready: true,
        preloadProgress: 100,
      },
    });

    expect(
      screen.getByRole('heading', { name: /Detection didn't trigger\. Replay/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Replay$/i })).toBeInTheDocument();
  });
});

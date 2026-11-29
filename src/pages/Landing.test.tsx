import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import * as availabilityModule from '@/ai/availability';
import { COPY } from '@/alerts/copy';
import { Landing } from './Landing';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderLanding() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/demo" element={<div>Demo Route Reached</div>} />
        <Route path="/signin" element={<div>Sign In Route</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Landing page', () => {
  it('renders Run demo button, medical disclaimer, and unavailable strip when on-device AI is unavailable', async () => {
    vi.spyOn(availabilityModule, 'getAvailability').mockResolvedValue({
      text: 'unavailable',
      image: 'unavailable',
    });

    renderLanding();

    expect(
      screen.getByRole('heading', { name: /Know she's okay, without watching her\./i }),
    ).toBeInTheDocument();

    const runDemoButtons = screen.getAllByRole('button', { name: /Run demo/i });
    expect(runDemoButtons.length).toBeGreaterThanOrEqual(1);

    expect(screen.getByText(/Not a medical device/i)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(COPY.landingUnavailableStrip)).toBeInTheDocument();
    });

    expect(screen.getByText('AGPL-3.0')).toBeInTheDocument();

    // Primary Run demo button navigates to /demo
    fireEvent.click(runDemoButtons[0]!);
    expect(screen.getByText('Demo Route Reached')).toBeInTheDocument();
  });

  it('shows exact available strip when on-device AI is ready', async () => {
    vi.spyOn(availabilityModule, 'getAvailability').mockResolvedValue({
      text: 'ready',
      image: 'ready',
    });

    renderLanding();

    await waitFor(() => {
      expect(screen.getByText(COPY.landingAvailableStrip)).toBeInTheDocument();
    });
  });

  it('shows downloading strip when Chrome on-device model is downloadable', async () => {
    vi.spyOn(availabilityModule, 'getAvailability').mockResolvedValue({
      text: 'downloading',
      image: 'unavailable',
    });

    renderLanding();

    await waitFor(() => {
      expect(
        screen.getByText(/On-device AI: ready to download in Chrome/i),
      ).toBeInTheDocument();
    });
  });
});

import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/ai/availability', () => ({
  getGlobalLanguageModel: vi.fn(()=>undefined),
  getAvailability: vi.fn(async () => ({ text: 'unavailable', image: 'unavailable' })),
  getDetailedAvailability: vi.fn(async () => ({ text: 'unavailable', image: 'unavailable' })),
  watchAvailability: vi.fn(() => () => {}),
  prepareOnDeviceModel: vi.fn(async () => ({ text: 'unavailable', image: 'unavailable' })),
}));

import { App } from './App';

describe('App routing', () => {
  it('renders landing with the guided demo button and disclaimer', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    const buttons = await screen.findAllByRole('button', { name: /Watch the guided demo/i });
    expect(buttons.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Not a medical device/)).toBeInTheDocument();
  });

  it('routes unknown paths cleanly back to landing', async () => {
    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <App />
      </MemoryRouter>,
    );
    const buttons = await screen.findAllByRole('button', { name: /Watch the guided demo/i });
    expect(buttons.length).toBeGreaterThanOrEqual(1);
  });
});

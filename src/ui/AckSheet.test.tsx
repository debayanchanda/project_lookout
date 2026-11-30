import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AlertDoc } from '@contract/types';
import { AckSheet } from './AckSheet';

afterEach(cleanup);

const BASE_EPOCH = Date.UTC(2026, 10, 29, 14, 2, 0); // 14:02 UTC

function makeAlert(overrides: Partial<AlertDoc> = {}): AlertDoc & { id: string } {
  return {
    id: 'alert-1',
    type: 'fall',
    severity: 'urgent',
    status: 'open',
    title: 'Possible fall in the kitchen',
    contextLine: 'Confirmed by on-device AI',
    zone: 'kitchen',
    detectedAt: BASE_EPOCH,
    serverAt: { seconds: Math.floor(BASE_EPOCH / 1000), nanoseconds: 0 },
    decision: 'confirmed_on_device',
    route: { steps: [] },
    hasImage: false,
    escalationLevel: 0,
    ...overrides,
  };
}

describe('AckSheet', () => {
  it('saves outcome false_alarm with caregiver note', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <AckSheet
        open
        alert={makeAlert()}
        currentUid="uid-me"
        tz="UTC"
        onSave={onSave}
        onClose={onClose}
      />,
    );

    // Select False alarm radio
    const falseAlarmRadio = screen.getByRole('radio', { name: /false alarm/i });
    fireEvent.click(falseAlarmRadio);
    expect(falseAlarmRadio).toBeChecked();

    // Enter note
    const noteInput = screen.getByLabelText(/note/i);
    fireEvent.change(noteInput, {
      target: { value: 'She bent down to pick up her glasses.' },
    });
    expect(screen.getByText('37 / 280')).toBeInTheDocument();

    // Save
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      outcome: 'false_alarm',
      note: 'She bent down to pick up her glasses.',
    });
  });

  it('shows "Already handled by {name} at {time}" when acknowledged by someone else', () => {
    const ackEpoch = Date.UTC(2026, 10, 29, 14, 3, 0); // 14:03 UTC
    const onSave = vi.fn();
    const onAlsoSeen = vi.fn();
    const onClose = vi.fn();

    render(
      <AckSheet
        open
        alert={makeAlert({
          status: 'acknowledged',
          ackBy: 'uid-priya',
          ackByName: 'Priya',
          ackAt: { seconds: Math.floor(ackEpoch / 1000), nanoseconds: 0 },
          ackOutcome: 'real',
          ackNote: 'Called mum, she is fine now.',
        })}
        currentUid="uid-other"
        tz="UTC"
        onSave={onSave}
        onAlsoSeen={onAlsoSeen}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('Already handled by Priya at 14:03')).toBeInTheDocument();
    expect(screen.getByText('Called mum, she is fine now.')).toBeInTheDocument();
    // Should not render Save button for another caregiver's ack
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();

    // Clicking "Also seen" invokes onAlsoSeen
    fireEvent.click(screen.getByRole('button', { name: /also seen/i }));
    expect(onAlsoSeen).toHaveBeenCalledTimes(1);
  });

  it('lets the acknowledging caregiver edit outcome and note when ackBy === currentUid', () => {
    const ackEpoch = Date.UTC(2026, 10, 29, 14, 3, 0);
    const onSave = vi.fn();

    render(
      <AckSheet
        open
        alert={makeAlert({
          status: 'acknowledged',
          ackBy: 'uid-priya',
          ackByName: 'Priya',
          ackAt: { seconds: Math.floor(ackEpoch / 1000), nanoseconds: 0 },
          ackOutcome: 'real',
          ackNote: 'Initial note',
        })}
        currentUid="uid-priya"
        tz="UTC"
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/You acknowledged this alert at 14:03/i)).toBeInTheDocument();
    const otherRadio = screen.getByRole('radio', { name: /other/i });
    fireEvent.click(otherRadio);

    const noteInput = screen.getByLabelText(/note/i);
    fireEvent.change(noteInput, { target: { value: 'Updated note' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    expect(onSave).toHaveBeenCalledWith({
      outcome: 'other',
      note: 'Updated note',
    });
  });

  it('closes on Escape key and renders nothing when open is false', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <AckSheet
        open
        alert={makeAlert()}
        currentUid="uid-me"
        onSave={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <AckSheet
        open={false}
        alert={makeAlert()}
        currentUid="uid-me"
        onSave={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Keep unit tests hermetic: never hit live Google Auth / reCAPTCHA in jsdom.
vi.mock('@/data/auth', () => ({
  LOCAL_DEMO_UID: 'local-demo-visitor',
  signInDemo: vi.fn(async () => 'local-demo-visitor'),
  signInWithGoogle: vi.fn(async () => {
    throw new Error('Firebase Auth is not configured in this test.');
  }),
  completeGoogleRedirectSignIn: vi.fn(async () => null),
  signOutUser: vi.fn(async () => {}),
  watchAuth: vi.fn((cb: (user: null) => void) => {
    cb(null);
    return () => {};
  }),
}));

vi.mock('@/data/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/data/config')>();
  return {
    ...actual,
    loadConfig: vi.fn(async () => actual.cloneDefaults()),
  };
});

import {createMemoryRepos} from '@/data/repos';
import {createDemoSeedData} from '@/demo/seed';
import type { HybridRouter } from '@/ai/router';
import { SignIn } from '@/pages/SignIn';
import { SetupWizard } from '@/pages/SetupWizard';
import { PortalLayout } from './PortalLayout';
import { Dashboard } from './Dashboard';
import { AlertDetail } from './AlertDetail';
import { TimelinePage } from './TimelinePage';
import { RulesListPage } from './rules/RulesListPage';
import { RuleEditorPage } from './rules/RuleEditorPage';
import { ContactsPage } from './ContactsPage';
import { SettingsPage } from './SettingsPage';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

function createMockRouter(
  askTextImpl: HybridRouter['askText'],
): HybridRouter {
  return {
    checkFall: vi.fn(),
    checkVisualRule: vi.fn(),
    askText: askTextImpl,
    writeNote: vi.fn(),
  };
}

function renderPortalApp(initialEntry: string, router?: HybridRouter, seeded = true) {
  // Fixtures belong to tests; runtime homes always start empty.
  const repos = seeded ? createMemoryRepos() : undefined;
  if (repos) {
    const data = createDemoSeedData({ownerUid:'local-demo-visitor',tz:'Asia/Kolkata'});
    repos.seedRaw({homes:{demo:data.home},notes:{demo:Object.fromEntries(data.notes.map((n,i)=>['note-'+i,n]))},
      alerts:{demo:Object.fromEntries(data.alerts.map(a=>[a.id,a.doc]))},rules:{demo:Object.fromEntries(data.rules.map(r=>[r.id,r]))},
      rollups:{demo:Object.fromEntries(data.rollups.map(r=>[r.key,r.doc]))},hubStatus:{demo:{...data.hubStatus,lastBeatAt:{seconds:Math.floor(Date.now()/1000),nanoseconds:0}}},
      members:{demo:{'local-demo-visitor':{role:'owner',displayName:'Demo visitor',fcmTokens:[],joinedAt:data.home.createdAt}}},
      contacts:{demo:{main:{name:'Priya',role:'main',channels:{pushUid:'local-demo-visitor'},verified:{email:false,telegram:false}},backup:{name:'Arjun',role:'backup',channels:{email:'arjun@example.com'},verified:{email:true,telegram:false}}}}});
  }
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/setup" element={<SetupWizard />} />
        <Route
          path="/home/:homeId"
          element={<PortalLayout router={router} repos={repos} />}
        >
          <Route index element={<Dashboard />} />
          <Route path="alerts/:alertId" element={<AlertDetail />} />
          <Route path="timeline" element={<TimelinePage />} />
          <Route path="rules" element={<RulesListPage />} />
          <Route path="rules/new" element={<RuleEditorPage />} />
          <Route path="rules/:ruleId" element={<RuleEditorPage />} />
          <Route path="contacts" element={<ContactsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('Caregiver Portal, SignIn & SetupWizard', () => {
  it('opens a fresh observation home without fabricated notes, contacts or alerts',async()=>{
    renderPortalApp('/home/demo',undefined,false);
    await screen.findByRole('heading',{name:'Dashboard'});
    expect(screen.queryByText('Not seen for 30 min')).not.toBeInTheDocument();
    expect(screen.queryByText('15 fps')).not.toBeInTheDocument();
    expect(screen.queryByText('Priya')).not.toBeInTheDocument();
    expect(screen.getByRole('heading',{name:'Saved people (0)'})).toBeInTheDocument();
  });
  it('renders /home/demo Dashboard with open alerts, status card, quick actions, and Privacy mode controls', async () => {
    renderPortalApp('/home/demo');

    // Wait for seeded demo home and open alert to load
    expect(await screen.findByText('Not seen for 30 min')).toBeInTheDocument();

    // Status card details
    const statusCard = screen.getByLabelText('Home computer status');
    expect(within(statusCard).getByText('Home computer')).toBeInTheDocument();
    expect(within(statusCard).getByText('Monitoring')).toBeInTheDocument();
    expect(within(statusCard).getAllByText('15 fps').length).toBeGreaterThanOrEqual(1);

    // Quick actions present
    const privacyBtn = screen.getByRole('button', { name: /privacy mode/i });
    expect(privacyBtn).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /summarise today/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^ask$/i })).toBeInTheDocument();

    // Open Privacy mode dropdown and choose 15 min
    fireEvent.click(privacyBtn);
    const option15 = screen.getByRole('menuitem', { name: /15 min/i });
    fireEvent.click(option15);

    // Demo home applies privacyUntil immediately so status reflects Privacy until HH:MM
    expect(
      await screen.findByText(/Privacy mode until \d{2}:\d{2}: video hidden, safety alerts still on\./i),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /end now/i })).toBeInTheDocument();
  });

  it('opens AckSheet from Dashboard, saves false_alarm with note, and transitions alert to acknowledged', async () => {
    renderPortalApp('/home/demo');

    // Open alert should appear first in Open alerts section
    const openAlertsSection = await screen.findByLabelText('Open alerts');
    expect(
      within(openAlertsSection).getByText('Not seen for 30 min'),
    ).toBeInTheDocument();

    // Click Acknowledge on the open alert card
    fireEvent.click(
      within(openAlertsSection).getByRole('button', { name: /acknowledge/i }),
    );

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Acknowledge alert')).toBeInTheDocument();

    // Select False alarm outcome and type a note
    const falseAlarmRadio = within(dialog).getByRole('radio', {
      name: /false alarm/i,
    });
    fireEvent.click(falseAlarmRadio);
    expect(falseAlarmRadio).toBeChecked();

    const noteField = within(dialog).getByLabelText(/note/i);
    fireEvent.change(noteField, {
      target: { value: 'She stepped onto the balcony to water plants.' },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: /^save$/i }));

    // Dialog closes and Open alerts section now shows the calm empty state
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    expect(
      await within(openAlertsSection).findByText(/No alerts today\. Last seen/i),
    ).toBeInTheDocument();

    // The alert now appears in Recent handled alerts as Acknowledged
    const handledSection = screen.getByLabelText('Recent handled alerts');
    expect(
      within(handledSection).getByText('Not seen for 30 min'),
    ).toBeInTheDocument();
  });

  it('renders RuleEditorPage with an ambiguous compiled rule showing yellow ambiguities box and disabled Activate button', async () => {
    const ambiguousRouter = createMockRouter(
      vi.fn(async () => ({
        value: {
          clauses: [
            {
              event_type: 'zone_entry',
              zone_name: 'doorway',
              schedule: {
                all_day: false,
                start_hhmm: null,
                end_hhmm: null,
                days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
              },
              duration_min: null,
              visual_question: null,
            },
          ],
          ambiguities: ['What hours should count as "late at night"?'],
          unsupported: [],
          human_summary: 'Alert when someone enters the doorway (hours needed).',
        },
        route: 'in_cloud',
        steps: [],
        latencyMs: 420,
      })) as unknown as HybridRouter['askText'],
    );

    renderPortalApp('/home/demo/rules/new', ambiguousRouter);

    const textarea = await screen.findByLabelText(/describe when to alert you/i);
    fireEvent.change(textarea, {
      target: { value: 'Alert me if someone goes to the doorway late at night' },
    });

    fireEvent.click(screen.getByRole('button', { name: /check rule/i }));

    const ambiguitiesBox = await screen.findByRole('region', {
      name: /rule ambiguities/i,
    });
    expect(
      within(ambiguitiesBox).getByText(
        'What hours should count as "late at night"?',
      ),
    ).toBeInTheDocument();
    expect(
      within(ambiguitiesBox).getByRole('button', { name: /^update$/i }),
    ).toBeInTheDocument();

    // Activate button MUST stay disabled while ambiguities exist
    expect(screen.getByRole('button', { name: /^activate$/i })).toBeDisabled();
  });

  it('renders RuleEditorPage with a valid compiled rule enabling Activate and saving it', async () => {
    const validRouter = createMockRouter(
      vi.fn(async () => ({
        value: {
          clauses: [
            {
              event_type: 'zone_entry',
              zone_name: 'doorway',
              schedule: {
                all_day: false,
                start_hhmm: '22:00',
                end_hhmm: '06:00',
                days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
              },
              duration_min: null,
              visual_question: null,
            },
          ],
          ambiguities: [],
          unsupported: [],
          human_summary:
            'Alert when someone enters the doorway between 22:00 and 06:00.',
        },
        route: 'on_device',
        steps: [],
        latencyMs: 310,
      })) as unknown as HybridRouter['askText'],
    );

    renderPortalApp('/home/demo/rules/new', validRouter);

    const textarea = await screen.findByLabelText(/describe when to alert you/i);
    fireEvent.change(textarea, {
      target: {
        value: 'Alert me when someone enters the doorway between 10 pm and 6 am',
      },
    });

    fireEvent.click(screen.getByRole('button', { name: /check rule/i }));

    const preview = await screen.findByRole('region', { name: /rule preview/i });
    expect(
      within(preview).getByText(
        'Alert when someone enters the doorway between 22:00 and 06:00.',
      ),
    ).toBeInTheDocument();
    expect(within(preview).getByText('Compiled on this device')).toBeInTheDocument();

    const activateBtn = screen.getByRole('button', { name: /^activate$/i });
    expect(activateBtn).toBeEnabled();

    fireEvent.click(activateBtn);

    // Navigates back to Rules list after saving active rule
    expect(
      await screen.findByRole('heading', { level: 1, name: /^safety rules$/i }),
    ).toBeInTheDocument();
  });

  it('renders SignIn with "Continue with Google" and "Not a medical device" disclaimer', () => {
    renderPortalApp('/signin');

    expect(
      screen.getByRole('button', { name: /continue with google/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not a medical device/i)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: /open caregiver portal preview/i }),
    ).toHaveAttribute('href', '/home/demo');
    expect(
      screen.getByRole('link', { name: /run guided demo/i }),
    ).toHaveAttribute('href', '/demo');
  });

  it('requires explicit consent checkbox on SetupWizard Step 2 before proceeding', () => {
    renderPortalApp('/setup');

    // Step 1 -> Step 2
    expect(screen.getByLabelText(/home nickname/i)).toHaveValue("Mum's flat");
    fireEvent.click(screen.getByRole('button', { name: /^next$/i }));

    // Step 2: consent required
    const nextBtn = screen.getByRole('button', { name: /^next$/i });
    expect(nextBtn).toBeDisabled();

    const consentBox = screen.getByLabelText(
      /the person being monitored knows about and agrees to this camera/i,
    );
    fireEvent.click(consentBox);
    expect(nextBtn).toBeEnabled();

    // Advance to Step 3 privacy choices
    fireEvent.click(nextBtn);
    expect(
      screen.getByText(/allow one photo to the cloud when the on-device ai is unsure/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/send alert photos to family phones/i),
    ).toBeInTheDocument();
  });

  it('renders AlertDetail with decision trace, no-image notice, and camera SD review hint', async () => {
    renderPortalApp('/home/demo/alerts/alert-demo-acknowledged');

    expect(
      await screen.findByRole('heading', {
        name: /possible fall in the kitchen/i,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('No image (photos to phones are off)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Acknowledged by Priya at 14:03/i),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText('Behind the scenes AI routing trace'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/open your camera's app at/i),
    ).toBeInTheDocument();
  });

  it('protects Danger Zone home deletion in SettingsPage behind confirmMatchText', async () => {
    renderPortalApp('/home/demo/settings');

    const deleteTrigger = await screen.findByRole('button', {
      name: /delete this home/i,
    });
    fireEvent.click(deleteTrigger);

    const dialog = await screen.findByRole('dialog');
    const confirmBtn = within(dialog).getByRole('button', {
      name: /delete this home/i,
    });
    expect(confirmBtn).toBeDisabled();

    const matchInput = within(dialog).getByRole('textbox');
    fireEvent.change(matchInput, { target: { value: "Mum's flat (Demo)" } });
    expect(confirmBtn).toBeEnabled();
  });

  it('renders TimelinePage with seeded notes and answers Ask questions with clickable time chips', async () => {
    const askRouter = createMockRouter(
      vi.fn(async () => ({
        value: {
          answer: 'She ate lunch at the kitchen table around 12:35.',
          noteTimes: ['12:35'],
          confidence: 'found',
        },
        route: 'in_cloud',
        steps: [],
        latencyMs: 510,
      })) as unknown as HybridRouter['askText'],
    );

    renderPortalApp('/home/demo/timeline', askRouter);

    // Wait for seeded note to render with its note-HHMM anchor
    expect(await screen.findByText('eating at the table')).toBeInTheDocument();
    expect(document.getElementById('note-1235')).not.toBeNull();

    // Click suggested chip
    fireEvent.click(
      screen.getByRole('button', { name: /when did they last eat\?/i }),
    );

    expect(
      await screen.findByText('She ate lunch at the kitchen table around 12:35.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '12:35' })).toBeInTheDocument();
  });

  it('renders ContactsPage with demo contacts and triggers test alert preview', async () => {
    renderPortalApp('/home/demo/contacts');

    expect(await screen.findByText('Priya')).toBeInTheDocument();
    expect(screen.getByText('Arjun')).toBeInTheDocument();

    const testBtns = screen.getAllByRole('button', { name: /send test alert/i });
    fireEvent.click(testBtns[0]!);

    expect(
      await screen.findByText(/test alert previewed for priya/i),
    ).toBeInTheDocument();
  });
});

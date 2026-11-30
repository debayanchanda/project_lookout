import {BackgroundModelPreparation} from '@/ai/useModelPreparation';
import { Component, Suspense, lazy, type ErrorInfo, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Landing } from '@/pages/Landing';
import { Disclaimer } from '@/ui/Disclaimer';
import { LookoutMark } from '@/ui/LookoutBrand';

const DemoPage = lazy(() => import('@/demo/DemoPage'));
const TryPage = lazy(() => import('@/pages/TryPage'));
const SignIn = lazy(() => import('@/pages/SignIn'));
const SetupWizard = lazy(() => import('@/pages/SetupWizard'));
const PortalLayout = lazy(() => import('@/portal/PortalLayout'));
const Dashboard = lazy(() => import('@/portal/Dashboard'));
const AlertDetail = lazy(() => import('@/portal/AlertDetail'));
const TimelinePage = lazy(() => import('@/portal/TimelinePage'));
const RulesListPage = lazy(() => import('@/portal/rules/RulesListPage'));
const RuleEditorPage = lazy(() => import('@/portal/rules/RuleEditorPage'));
const ContactsPage = lazy(() => import('@/portal/ContactsPage'));
const SettingsPage = lazy(() => import('@/portal/SettingsPage'));
const HubPage = lazy(() => import('@/hub/HubPage'));
const PairPage = lazy(() => import('@/hub/PairPage'));
const ZoneEditor = lazy(() => import('@/hub/ZoneEditor'));
const VisionReviewPage = import.meta.env.DEV ? lazy(() => import('@/dev/VisionReviewPage')) : () => null;
const SmokePage = lazy(() => import('@/dev/SmokePage'));

function RouteLoading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#F8F7F4] px-4 text-[#171C26]"
    >
      <div className="relative grid size-12 place-items-center">
        <div className="absolute inset-0 rounded-full border-2 border-[#E5E1D8] border-t-[#103B29] motion-safe:animate-spin" />
        <LookoutMark size={24} />
      </div>
      <p className="text-sm font-medium text-[#525D70]">Loading Lookout…</p>
    </div>
  );
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'Something unexpected happened.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (import.meta.env.DEV) {
      console.error('Lookout route error:', error, info.componentStack);
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F8F7F4] px-4 py-10 text-[#171C26]">
        <div className="w-full max-w-lg rounded-2xl border border-[#E5E1D8] bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold text-[#171C26]">Something went wrong</h1>
          <p className="mt-2 text-sm text-[#525D70]">{this.state.message}</p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] rounded-xl bg-[#0F766E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#0D5F59]"
            >
              Reload page
            </button>
            <a
              href="/"
              className="inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] px-4 py-2 text-sm font-semibold text-[#171C26] hover:bg-[#F1EFE9]"
            >
              Back to home
            </a>
          </div>
          <Disclaimer compact className="mt-5" />
        </div>
      </div>
    );
  }
}

export function App() {
  return (
    <AppErrorBoundary>
      <BackgroundModelPreparation/>
      <Suspense fallback={<RouteLoading />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/demo" element={<DemoPage />} />
          <Route path="/try" element={<TryPage />} />
          <Route path="/signin" element={<SignIn />} />
          <Route path="/setup" element={<SetupWizard />} />

          <Route path="/home/:homeId" element={<PortalLayout />}>
            <Route index element={<Dashboard />} />
            <Route path="alerts/:alertId" element={<AlertDetail />} />
            <Route path="timeline" element={<TimelinePage />} />
            <Route path="rules" element={<RulesListPage />} />
            <Route path="rules/new" element={<RuleEditorPage />} />
            <Route path="rules/:ruleId" element={<RuleEditorPage />} />
            <Route path="contacts" element={<ContactsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>

          <Route path="/hub" element={<HubPage />} />
          <Route path="/hub/pair" element={<PairPage />} />
          <Route path="/hub/zones" element={<ZoneEditor />} />

          {import.meta.env.DEV && <Route path="/dev/vision-review" element={<VisionReviewPage />} />}
          {import.meta.env.DEV && <Route path="/dev/smoke" element={<SmokePage />} />}

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </AppErrorBoundary>
  );
}

export default App;

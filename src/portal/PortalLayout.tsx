import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IncidentNotice } from '@/ui/IncidentNotice';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  AlertOctagon,
  ArrowRight,
  Clock,
  FlaskConical,
  LayoutDashboard,
  ListChecks,
  Monitor,
  Play,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { HybridRouter } from '@/ai/router';
import type { LookoutRepos } from '@/data/repos';
import { formatHomeTime } from '@/timeline/timeParse';
import { Disclaimer, StatusPill } from '@/ui';
import { PortalSessionProvider, usePortalSession } from './usePortalSession';

export interface PortalLayoutProps {
  homeId?: string;
  repos?: LookoutRepos;
  router?: HybridRouter;
  children?: ReactNode;
}

function PortalShell({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const seen = useRef<Set<string>|null>(null);
  const [incident, setIncident] = useState<{id:string;title:string;detail:string}|null>(null);
  const {
    routeHomeId,
    home,
    hubStatus,
    hubOffline,
    effectiveHubState,
    privacyUntilMs,
    urgentOpenAlerts,
    openAlerts,
    isDemo,
    isOwner,
    displayName,
    tz,
    loading,
    error,
  } = usePortalSession();

  useEffect(()=>{seen.current=null;setIncident(null);},[routeHomeId]);
  useEffect(()=>{
    if(loading)return;
    if(!seen.current){seen.current=new Set(openAlerts.map(a=>a.id));return;}
    const incoming=openAlerts.filter(a=>!seen.current!.has(a.id));
    openAlerts.forEach(a=>seen.current!.add(a.id));
    const latest=incoming[0];if(latest)setIncident({id:latest.id,title:latest.title,detail:latest.contextLine});
  },[openAlerts,loading]);
  const base = `/home/${routeHomeId}`;
  const privacyUntilLabel =
    privacyUntilMs !== null ? formatHomeTime(privacyUntilMs, tz) : undefined;
  const topUrgent = urgentOpenAlerts[0] ?? null;

  const desktopNavItems = [
    { to: base, label: 'Dashboard', Icon: LayoutDashboard, end: true, badge: openAlerts.length },
    { to: `${base}/timeline`, label: 'Timeline & Ask', Icon: Clock, end: false },
    { to: `${base}/rules`, label: 'Rules', Icon: ListChecks, end: false },
    { to: `${base}/contacts`, label: 'Contacts', Icon: Users, end: false },
    { to: `${base}/settings`, label: 'Settings', Icon: Settings, end: false },
  ];

  const mobileTabItems = [
    { to: base, label: 'Dashboard', Icon: LayoutDashboard, end: true, badge: openAlerts.length },
    { to: `${base}/timeline`, label: 'Timeline', Icon: Clock, end: false },
    { to: `${base}/rules`, label: 'Rules', Icon: ListChecks, end: false },
    { to: `${base}/settings`, label: 'Settings', Icon: Settings, end: false },
  ];

  return (
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26] lg:flex">
      {incident && <IncidentNotice key={incident.id} title={incident.title} detail={incident.detail} onDismiss={()=>setIncident(null)} onOpen={()=>{navigate(base+"/alerts/"+incident.id);setIncident(null);}}/>}
      {/* Desktop Left Sidebar (>=1024px) */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[#E5E1D8] lg:bg-white">
        <div className="flex h-16 items-center gap-2.5 border-b border-[#E5E1D8] px-5">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 text-[#171C26] hover:opacity-90"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </span>
            <span className="font-bold tracking-tight text-base">Lookout</span>
          </Link>
        </div>

        <div className="border-b border-[#E5E1D8] px-5 py-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#525D70]">
            Home
          </p>
          <p className="mt-0.5 truncate text-sm font-semibold text-[#171C26]">
            {home?.name ?? (loading ? 'Loading home…' : 'Caregiver Portal')}
          </p>
          <p className="mt-0.5 text-xs text-[#525D70]">{tz}</p>
        </div>

        <nav
          aria-label="Caregiver portal navigation"
          className="flex-1 space-y-1 px-3 py-4"
        >
          {desktopNavItems.map(({ to, label, Icon, end, badge }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex min-h-[44px] items-center justify-between gap-2 rounded-xl px-3.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-[#E6F4F1] font-semibold text-[#0D5F59]'
                    : 'text-[#525D70] hover:bg-[#F8F7F4] hover:text-[#171C26]'
                }`
              }
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </span>
              {typeof badge === 'number' && badge > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[11px] font-semibold text-white">
                  {badge}
                </span>
              )}
            </NavLink>
          ))}

          <div className="my-4 border-t border-[#E5E1D8]" role="separator" />

          <Link
            to="/hub"
            className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-3.5 text-sm font-medium text-[#525D70] transition-colors hover:bg-[#F8F7F4] hover:text-[#171C26]"
          >
            <Monitor className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>Open Home Hub</span>
          </Link>
          <Link
            to="/demo"
            className="flex min-h-[44px] items-center gap-2.5 rounded-xl px-3.5 text-sm font-medium text-[#525D70] transition-colors hover:bg-[#F8F7F4] hover:text-[#171C26]"
          >
            <Play className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>Run Guided Demo</span>
          </Link>
        </nav>

        <div className="border-t border-[#E5E1D8] p-4">
          <div className="flex items-center justify-between gap-2 rounded-xl bg-[#F8F7F4] px-3 py-2.5">
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[#171C26]">{displayName}</p>
              <p className="text-[11px] text-[#525D70]">
                {isDemo ? 'Demo preview' : isOwner ? 'Owner' : 'Caregiver'}
              </p>
            </div>
            <Link
              to="/signin"
              className="text-xs font-semibold text-[#0F766E] hover:underline"
            >
              Switch
            </Link>
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-h-screen flex-1 flex-col min-w-0">
        {/* Top Persistent Header Bar */}
        <header className="sticky top-0 z-30 border-b border-[#E5E1D8] bg-white/95 backdrop-blur-xs">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                to={base}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E] lg:hidden"
                aria-label="Lookout dashboard"
              >
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </Link>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-base font-bold tracking-tight text-[#171C26]">
                    {home?.name ?? (loading ? 'Loading home…' : 'Caregiver Portal')}
                  </span>
                  {isDemo && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-900">
                      <FlaskConical className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>Demo Preview</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <StatusPill
                state={effectiveHubState}
                privacyUntilLabel={privacyUntilLabel}
                fps={hubOffline ? undefined : hubStatus?.fps}
                size="sm"
              />
              <Link
                to={`${base}/contacts`}
                aria-label="Contacts"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] px-3 text-xs font-semibold text-[#171C26] transition-colors hover:bg-[#E6F4F1] lg:hidden"
              >
                <Users className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                <span className="hidden sm:inline">Contacts</span>
              </Link>
            </div>
          </div>

          {/* Persistent global red urgent-alert banner on EVERY portal page */}
          {topUrgent && (
            <div
              role="alert"
              aria-live="assertive"
              className="border-t border-rose-700 bg-rose-700 text-white"
            >
              <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AlertOctagon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold leading-snug">
                      Urgent alert: {topUrgent.title}
                    </p>
                    <p className="text-xs text-rose-100">
                      Detected at {formatHomeTime(topUrgent.detectedAt, tz)} home time
                      {urgentOpenAlerts.length > 1
                        ? ` · +${urgentOpenAlerts.length - 1} more urgent alert`
                        : ''}
                    </p>
                  </div>
                </div>

                <Link
                  to={`${base}/alerts/${topUrgent.id}`}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-rose-800 shadow-xs transition-colors hover:bg-rose-50"
                >
                  <span>Open alert</span>
                  <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}
        </header>

        {/* Page Content */}
        <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5 pb-24 sm:px-6 sm:py-6 lg:pb-10">
          {error && (
            <div
              role="alert"
              className="mb-5 rounded-2xl border border-rose-300 bg-rose-50 p-4 text-sm text-rose-900"
            >
              {error}
            </div>
          )}

          {children ?? <Outlet />}

          <footer className="mt-10 pt-6 border-t border-[#E5E1D8]">
            <Disclaimer compact />
          </footer>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (<1024px) */}
      <nav
        aria-label="Portal tabs"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E1D8] bg-white/95 backdrop-blur-xs lg:hidden"
      >
        <div className="mx-auto grid max-w-lg grid-cols-4">
          {mobileTabItems.map(({ to, label, Icon, end, badge }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `relative flex min-h-[56px] flex-col items-center justify-center gap-1 px-1 text-[11px] font-medium transition-colors ${
                  isActive
                    ? 'font-semibold text-[#0F766E]'
                    : 'text-[#525D70] hover:text-[#171C26]'
                }`
              }
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <span
                      className="absolute inset-x-4 top-0 h-0.5 rounded-b-full bg-[#0F766E]"
                      aria-hidden="true"
                    />
                  )}
                  <span className="relative">
                    <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                    {typeof badge === 'number' && badge > 0 && (
                      <span className="absolute -right-2.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
                        {badge}
                      </span>
                    )}
                  </span>
                  <span>{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}

export function PortalLayout({ homeId, repos, router, children }: PortalLayoutProps) {
  return (
    <PortalSessionProvider homeId={homeId} repos={repos} router={router}>
      <PortalShell>{children}</PortalShell>
    </PortalSessionProvider>
  );
}

export default PortalLayout;

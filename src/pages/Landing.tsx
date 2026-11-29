import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Activity,
  ArrowDown,
  ArrowRight,
  BellRing,
  CheckCircle2,
  Cloud,
  Cpu,
  ExternalLink,
  EyeOff,
  GitBranch,
  Info,
  Loader2,
  Menu,
  Play,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { Availability } from '@/types/app';
import { getAvailability } from '@/ai/availability';
import { COPY } from '@/alerts/copy';
import { Disclaimer, RouteBadge, StatusPill } from '@/ui';

const GITHUB_URL = 'https://github.com/debayanchanda/project_lookout';

function LookoutLogo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="#0F766E" />
      <path
        d="M18 6.5L28 10.75V17.4C28 23.45 23.75 28.45 18 30C12.25 28.45 8 23.45 8 17.4V10.75L18 6.5Z"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinejoin="round"
        fill="rgba(255,255,255,0.12)"
      />
      <path
        d="M12.2 18.2C13.7 15.7 15.7 14.5 18 14.5C20.3 14.5 22.3 15.7 23.8 18.2C22.3 20.7 20.3 21.9 18 21.9C15.7 21.9 13.7 20.7 12.2 18.2Z"
        stroke="#CCFBF1"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <circle cx="18" cy="18.2" r="2.3" fill="#FFFFFF" />
    </svg>
  );
}

function HeroStageIllustration() {
  return (
    <div
      aria-label="Preview of Lookout stick-figure privacy stage"
      className="relative overflow-hidden rounded-3xl border border-slate-800 bg-[#0B111B] p-4 text-slate-100 shadow-xl sm:p-5"
    >
      {/* Top stage status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusPill state="monitoring" fps={15} dark size="sm" />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-950/70 px-2.5 py-1 font-mono text-[11px] font-medium text-emerald-200">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Video bytes to cloud: 0 B</span>
        </span>
      </div>

      {/* Stylized stick-figure stage */}
      <div className="relative mt-4 aspect-[16/10] w-full overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0F1726]">
        {/* Subtle privacy grid */}
        <svg
          viewBox="0 0 480 300"
          className="h-full w-full"
          role="img"
          aria-label="Abstract stick-figure pose tracking inside a living room zone"
        >
          <defs>
            <pattern id="lookout-grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path
                d="M 32 0 L 0 0 0 32"
                fill="none"
                stroke="rgba(148,163,184,0.08)"
                strokeWidth="1"
              />
            </pattern>
            <filter id="teal-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <rect width="480" height="300" fill="url(#lookout-grid)" />

          {/* Room zones */}
          <polygon
            points="24,36 184,36 184,210 24,210"
            fill="rgba(15, 118, 110, 0.14)"
            stroke="#14B8A6"
            strokeWidth="1.5"
          />
          <polygon
            points="250,145 452,145 452,268 250,268"
            fill="rgba(99, 102, 241, 0.16)"
            stroke="#818CF8"
            strokeWidth="1.5"
            strokeDasharray="5 4"
          />

          {/* Friendly calm stick figure (standing near kitchen) */}
          <g stroke="#2DD4BF" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" filter="url(#teal-glow)">
            <circle cx="118" cy="86" r="14" fill="none" />
            <line x1="118" y1="100" x2="118" y2="162" />
            <line x1="94" y1="114" x2="142" y2="114" />
            <line x1="94" y1="114" x2="86" y2="152" />
            <line x1="142" y1="114" x2="156" y2="146" />
            <line x1="118" y1="162" x2="103" y2="216" />
            <line x1="118" y1="162" x2="134" y2="216" />
          </g>
          <g fill="#CCFBF1">
            <circle cx="94" cy="114" r="3.5" />
            <circle cx="142" cy="114" r="3.5" />
            <circle cx="118" cy="162" r="3.5" />
            <circle cx="103" cy="216" r="3.5" />
            <circle cx="134" cy="216" r="3.5" />
          </g>
        </svg>

        {/* Zone pills */}
        <span className="pointer-events-none absolute top-3 left-3 rounded-full border border-teal-400/60 bg-[#0B111B]/85 px-2.5 py-0.5 text-[11px] font-semibold text-teal-200">
          Kitchen
        </span>
        <span className="pointer-events-none absolute right-3 bottom-12 rounded-full border border-indigo-400/60 bg-[#0B111B]/85 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-200">
          Sofa · Safe rest
        </span>
        <span className="pointer-events-none absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-[#0B111B]/90 px-2.5 py-1 font-mono text-[11px] text-slate-300">
          <EyeOff className="h-3.5 w-3.5 text-teal-300" aria-hidden="true" />
          <span>Stick-figure view · video hidden</span>
        </span>
      </div>

      {/* Mini live note & route preview */}
      <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
        <div className="rounded-2xl border border-slate-800 bg-[#121A28] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-400">12:35–12:58</span>
            <RouteBadge route="on_device" compact dark />
          </div>
          <p className="mt-1.5 text-xs font-medium text-slate-100">
            Eating lunch calmly at the kitchen table.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-[#121A28] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-slate-400">Caregiver asks</span>
            <RouteBadge route="in_cloud" compact dark />
          </div>
          <p className="mt-1.5 text-xs font-medium text-slate-100">
            &ldquo;When did she last eat?&rdquo; → <span className="text-teal-300">12:35</span>
          </p>
        </div>
      </div>
    </div>
  );
}

const MODEL_LADDER = [
  {
    tier: 'Tier 1',
    title: 'Always-on local vision',
    subtitle: 'MediaPipe Pose · 15 fps',
    description:
      'Runs continuously inside the home browser via local WASM. Spots sudden drops, floor stillness, help gestures, and room zones with zero video uploads.',
    route: 'pose_only' as const,
    Icon: Activity,
  },
  {
    tier: 'Tier 2',
    title: 'On-device AI',
    subtitle: 'Gemini Nano 4 · Firebase AI Logic',
    description:
      'Verifies possible falls across 3 local frames, writes calm factual timeline notes, and answers family questions directly on the home computer.',
    route: 'on_device' as const,
    Icon: Cpu,
  },
  {
    tier: 'Tier 3',
    title: 'Cloud second opinion & reach',
    subtitle: 'Cloud Gemini · Firebase AI Logic',
    description:
      'Escalates only when on-device is unsure, disagrees with pose, flips, is busy, or unavailable — sending at most 1 snapshot if allowed by your family.',
    route: 'in_cloud' as const,
    Icon: Cloud,
  },
  {
    tier: 'Tier 4',
    title: 'Family caregivers',
    subtitle: 'Web portal & mobile apps',
    description:
      'Receive urgent alerts with escalation backups, acknowledge in one tap, toggle privacy mode, and ask plain-English questions about the day.',
    route: null,
    Icon: BellRing,
  },
];

const PILLARS = [
  {
    title: 'Video never leaves the house',
    body: 'Continuous pose tracking stays in memory on the home computer. Only calm text notes — and, if your family allows it, a single uncertain snapshot — ever leave the room.',
    Icon: EyeOff,
  },
  {
    title: 'AI never blocks a safety alert — Rule A',
    body: 'Strong falls, 60-second floor stillness, 2-minute backstops, help gestures, and absence checks fire deterministically from movement even offline or if AI disagrees.',
    Icon: ShieldCheck,
  },
  {
    title: '8 transparent escalation reasons',
    body: 'Every AI step is traced live with route, latency, image bytes, and exact reason: unclear, disagrees with pose, flips, no on-device, busy, too long, caregiver device, or policy blocked.',
    Icon: GitBranch,
  },
];

export function Landing() {
  const navigate = useNavigate();
  const [availability, setAvailability] = useState<Availability | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void getAvailability().then((avail) => {
      if (active) {
        setAvailability(avail);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const scrollToHowItWorks = () => {
    const el = document.getElementById('how-hybrid-works');
    el?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-[#F8F7F4] text-[#171C26]">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#E5E1D8] bg-[#F8F7F4]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center gap-2.5 rounded-xl pr-2 text-lg font-bold tracking-tight text-[#171C26]"
          >
            <LookoutLogo className="h-9 w-9 shrink-0" />
            <span>Lookout</span>
          </Link>

          {/* Desktop nav */}
          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            <Link
              to="/demo"
              className="inline-flex min-h-[44px] items-center rounded-xl px-3.5 text-sm font-medium text-[#171C26] transition-colors hover:bg-[#E6F4F1] hover:text-[#0D5F59]"
            >
              Run demo
            </Link>
            <Link
              to="/try"
              className="inline-flex min-h-[44px] items-center rounded-xl px-3.5 text-sm font-medium text-[#525D70] transition-colors hover:bg-[#F1EFE9] hover:text-[#171C26]"
            >
              Try sandbox
            </Link>
            <Link
              to="/hub"
              className="inline-flex min-h-[44px] items-center rounded-xl px-3.5 text-sm font-medium text-[#525D70] transition-colors hover:bg-[#F1EFE9] hover:text-[#171C26]"
            >
              Home Hub
            </Link>
            <Link
              to="/signin"
              className="ml-2 inline-flex min-h-[44px] items-center rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F1EFE9]"
            >
              Sign in
            </Link>
          </nav>

          {/* Mobile menu button */}
          <button
            type="button"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-[#E5E1D8] bg-white text-[#171C26] md:hidden"
          >
            {mobileMenuOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>

        {/* Mobile nav drawer */}
        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="border-t border-[#E5E1D8] bg-white px-4 py-3 md:hidden"
          >
            <div className="flex flex-col gap-1">
              <Link
                to="/demo"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-semibold text-[#0F766E] hover:bg-[#E6F4F1]"
              >
                Run demo
              </Link>
              <Link
                to="/try"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-medium text-[#171C26] hover:bg-[#F1EFE9]"
              >
                Try sandbox
              </Link>
              <Link
                to="/hub"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-medium text-[#171C26] hover:bg-[#F1EFE9]"
              >
                Home Hub
              </Link>
              <Link
                to="/signin"
                onClick={() => setMobileMenuOpen(false)}
                className="flex min-h-[44px] items-center rounded-xl px-3 text-sm font-medium text-[#171C26] hover:bg-[#F1EFE9]"
              >
                Sign in
              </Link>
            </div>
          </nav>
        )}
      </header>

      <main>
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-[#E5E1D8]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 right-0 h-96 w-96 rounded-full bg-[#0F766E]/8 blur-3xl"
          />

          <div className="mx-auto max-w-6xl px-4 pt-10 pb-14 sm:px-6 sm:pt-14 sm:pb-16 lg:px-8 lg:pt-16 lg:pb-20">
            <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
              <div className="lg:col-span-6">
                <div className="inline-flex items-center gap-2 rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-3.5 py-1 text-xs font-semibold text-[#0D5F59]">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Hybrid on-device + cloud family safety</span>
                </div>

                <h1 className="mt-5 text-4xl font-extrabold tracking-tight text-[#171C26] sm:text-5xl lg:leading-[1.08]">
                  Know she&apos;s okay, without watching her.
                </h1>

                <p className="mt-5 max-w-xl text-base leading-relaxed text-[#525D70] sm:text-lg">
                  A home camera assistant that spots falls and answers questions about the day.
                  Video never leaves the house.
                </p>

                {/* Primary & secondary CTAs */}
                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => navigate('/demo')}
                    className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-[#0F766E] px-7 text-base font-semibold text-white shadow-sm transition-colors hover:bg-[#0D5F59]"
                  >
                    <Play className="h-4 w-4 fill-current shrink-0" aria-hidden="true" />
                    <span>Run demo</span>
                  </button>

                  <Link
                    to="/signin"
                    className="inline-flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-[#E5E1D8] bg-white px-6 text-base font-semibold text-[#171C26] shadow-xs transition-colors hover:bg-[#F1EFE9]"
                  >
                    <span>Set up a real home</span>
                    <ArrowRight className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                  </Link>
                </div>

                {/* Subtle secondary links + How hybrid AI works */}
                <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
                  <Link
                    to="/try"
                    className="inline-flex min-h-[44px] items-center font-medium text-[#0F766E] underline-offset-4 hover:underline"
                  >
                    Try it yourself
                  </Link>
                  <Link
                    to="/home/demo"
                    className="inline-flex min-h-[44px] items-center font-medium text-[#525D70] underline-offset-4 hover:text-[#171C26] hover:underline"
                  >
                    Open Portal preview
                  </Link>
                  <button
                    type="button"
                    onClick={scrollToHowItWorks}
                    className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-[#525D70] transition-colors hover:text-[#171C26]"
                  >
                    <span>How hybrid AI works</span>
                    <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </button>
                </div>

                {/* Browser check strip */}
                <div
                  role="status"
                  aria-live="polite"
                  className={`mt-6 flex items-start gap-2.5 rounded-2xl border px-4 py-3 text-sm ${
                    availability === null
                      ? 'border-[#E5E1D8] bg-white text-[#525D70]'
                      : availability.text === 'ready'
                        ? 'border-[#99D5C9] bg-[#E6F4F1] text-[#0D5F59]'
                        : availability.text === 'downloading'
                          ? 'border-amber-300 bg-amber-50 text-amber-950'
                          : 'border-[#E5E1D8] bg-white text-[#525D70]'
                  }`}
                >
                  {availability === null ? (
                    <>
                      <Loader2
                        className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E] motion-safe:animate-spin"
                        aria-hidden="true"
                      />
                      <span>Checking on-device AI availability in this browser…</span>
                    </>
                  ) : availability.text === 'ready' ? (
                    <>
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-[#0F766E]"
                        aria-hidden="true"
                      />
                      <span className="font-medium">{COPY.landingAvailableStrip}</span>
                    </>
                  ) : availability.text === 'downloading' ? (
                    <>
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                        aria-hidden="true"
                      />
                      <span className="font-medium">
                        On-device AI: ready to download in Chrome (cloud fallback available until
                        ready).
                      </span>
                    </>
                  ) : (
                    <>
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-[#525D70]"
                        aria-hidden="true"
                      />
                      <span>{COPY.landingUnavailableStrip}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Right hero visual */}
              <div className="lg:col-span-6">
                <HeroStageIllustration />
              </div>
            </div>
          </div>
        </section>

        {/* #how-hybrid-works Section */}
        <section
          id="how-hybrid-works"
          aria-labelledby="how-hybrid-heading"
          className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8"
        >
          <div className="max-w-2xl">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-3 py-1 text-xs font-semibold text-[#0F766E]">
              Model Ladder Architecture
            </span>
            <h2
              id="how-hybrid-heading"
              className="mt-3 text-2xl font-bold tracking-tight text-[#171C26] sm:text-3xl"
            >
              How hybrid AI works
            </h2>
            <p className="mt-2.5 text-sm leading-relaxed text-[#525D70] sm:text-base">
              Lookout stays local first and escalates to the cloud only when there is a clear,
              labeled reason — powered by Firebase AI Logic.
            </p>
          </div>

          {/* 4-Tier Model Ladder Diagram */}
          <ol className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {MODEL_LADDER.map((item, idx) => {
              const Icon = item.Icon;
              return (
                <li
                  key={item.tier}
                  className="relative flex flex-col rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#99D5C9] bg-[#E6F4F1] text-[#0F766E]">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <span className="font-mono text-xs font-semibold text-[#525D70]">
                      {item.tier}
                    </span>
                  </div>

                  <h3 className="mt-4 text-base font-semibold tracking-tight text-[#171C26]">
                    {item.title}
                  </h3>
                  <p className="mt-0.5 text-xs font-medium text-[#0F766E]">{item.subtitle}</p>
                  <p className="mt-2.5 flex-1 text-sm leading-relaxed text-[#525D70]">
                    {item.description}
                  </p>

                  <div className="mt-4 pt-3 border-t border-[#E5E1D8]/80 flex items-center justify-between">
                    {item.route ? (
                      <RouteBadge route={item.route} compact />
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-900">
                        <BellRing className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Calm alerts &amp; Q&amp;A</span>
                      </span>
                    )}
                    {idx < MODEL_LADDER.length - 1 && (
                      <ArrowRight
                        className="hidden h-4 w-4 text-[#525D70] lg:inline-block"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          {/* 3 Privacy & Hybrid Pillars */}
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {PILLARS.map((pillar) => {
              const Icon = pillar.Icon;
              return (
                <article
                  key={pillar.title}
                  className="rounded-2xl border border-[#E5E1D8] bg-white p-6 shadow-xs"
                >
                  <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#F1EFE9] text-[#0F766E]">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold tracking-tight text-[#171C26]">
                    {pillar.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#525D70]">{pillar.body}</p>
                </article>
              );
            })}
          </div>

          {/* Bottom CTA Banner */}
          <div className="mt-10 flex flex-col items-start justify-between gap-4 rounded-3xl border border-[#99D5C9] bg-[#E6F4F1]/70 p-6 sm:flex-row sm:items-center sm:p-8">
            <div>
              <h3 className="text-lg font-bold tracking-tight text-[#171C26]">
                See real pose detection and hybrid routing in 90 seconds
              </h3>
              <p className="mt-1 text-sm text-[#525D70]">
                No account or camera required. Runs on a bundled clip with a live Behind-the-Scenes
                trace.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/demo')}
              className="inline-flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-2xl bg-[#0F766E] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59]"
            >
              <Play className="h-4 w-4 fill-current shrink-0" aria-hidden="true" />
              <span>Run demo</span>
            </button>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-[#E5E1D8] bg-white">
        <div className="mx-auto max-w-6xl space-y-5 px-4 py-8 sm:px-6 lg:px-8">
          <Disclaimer />

          <div className="flex flex-wrap items-center justify-between gap-4 text-sm text-[#525D70]">
            <div className="flex items-center gap-2.5">
              <LookoutLogo className="h-6 w-6 shrink-0" />
              <span className="font-semibold text-[#171C26]">Lookout</span>
              <span
                className="inline-flex items-center rounded-full border border-[#E5E1D8] bg-[#F8F7F4] px-2.5 py-0.5 font-mono text-xs font-semibold text-[#171C26]"
                aria-label="License: AGPL-3.0"
              >
                AGPL-3.0
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <Link to="/demo" className="hover:text-[#171C26] hover:underline">
                Guided demo
              </Link>
              <Link to="/try" className="hover:text-[#171C26] hover:underline">
                Sandbox
              </Link>
              <Link to="/hub" className="hover:text-[#171C26] hover:underline">
                Home Hub
              </Link>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-medium text-[#0F766E] hover:underline"
              >
                <span>GitHub</span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default Landing;

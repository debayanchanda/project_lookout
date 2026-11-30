import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Menu, Play, X } from 'lucide-react';
import { Disclaimer } from '@/ui';
import { LookoutMark, LookoutWordmark } from '@/ui/LookoutBrand';

const capabilities = [
  [
    '01',
    'Automatic fall & help alerts',
    'Spots possible falls and calls for help right away, alerting family so someone can check in and acknowledge.',
  ],
  [
    '02',
    'Custom alerts, in your own words',
    'Describe what matters for your home in a sentence: late-night doorway exits, long stillness, or daily activity counts. No complex setup.',
  ],
  [
    '03',
    'Private by design',
    'Posture tracking and on-device AI run on your home computer. Continuous video never leaves the house; optional cloud checks use only brief still frames when uncertain.',
  ],
] as const;

const ruleExamples = [
  'Alert me if someone nears the doorway between 10 pm and 6 am',
  'Check in if nobody is seen for 2 hours during the day',
  'Count how many times someone visits the kitchen today',
] as const;

export function Landing() {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const links = (
    <>
      <Link to="/demo">Guided demo</Link>
      <a href="#how-it-works" onClick={() => setMenu(false)}>How it works</a>
      <a href="#about" onClick={() => setMenu(false)}>About</a>
      <Link
        to="/signin"
        className="inline-flex min-h-[40px] items-center rounded-full border border-[#E5E1D8] bg-white px-4 font-semibold text-[#0F766E] hover:bg-[#E6F4F1] hover:no-underline"
      >
        Sign in
      </Link>
    </>
  );

  return (
    <div className="min-h-dvh bg-[#faf7f1] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-[#E5E1D8]/90 bg-[#faf7f1]/92 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3.5 sm:px-8">
          <Link to="/" className="flex min-h-11 items-center gap-2.5">
            <LookoutMark />
            <LookoutWordmark width={106} />
          </Link>
          <nav aria-label="Primary navigation" className="hidden items-center gap-7 text-sm font-medium text-slate-600 md:flex [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a:hover]:text-slate-900">
            {links}
          </nav>
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full text-slate-700 hover:bg-[#F1EFE9] md:hidden"
            aria-label={menu ? 'Close navigation menu' : 'Open navigation menu'}
            aria-controls="landing-menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
        <nav id="landing-menu" aria-label="Primary navigation" hidden={!menu} className="space-y-1 border-t border-[#E5E1D8] bg-[#faf7f1] px-5 py-3 md:hidden [&_a]:flex [&_a]:min-h-11 [&_a]:items-center">
          {links}
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-7xl items-center gap-10 px-5 py-14 sm:px-8 sm:py-20 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-16 lg:py-28">
          <div>
            <h1 className="max-w-[13ch] text-[clamp(2.65rem,5vw,4.55rem)] font-bold leading-[1.03] tracking-[-0.055em] text-slate-900">
              Home safety alerts, without watching.
            </h1>
            <p className="mt-6 max-w-[40ch] text-base leading-relaxed text-slate-600 sm:text-lg">
              Turn any home camera into a private safety assistant. Catch falls automatically, describe custom alerts in your own words, and ask about the day. Every second of video stays local.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => navigate('/demo')}
                className="inline-flex min-h-[52px] items-center justify-center gap-2.5 rounded-full bg-teal-800 px-6 text-sm font-semibold text-white shadow-[0_10px_24px_-8px_rgba(17,94,89,0.5)] hover:bg-teal-900 sm:text-base"
              >
                <Play size={17} className="fill-current" aria-hidden="true" />
                <span>Watch the guided demo</span>
              </button>
              <span className="text-sm text-slate-500">Runs in your browser · No account needed</span>
            </div>
          </div>

          <figure className="min-w-0 overflow-hidden rounded-2xl border border-[#54435d] bg-[#302544] shadow-[0_24px_60px_-24px_rgba(48,37,68,0.45)]">
            <video controls muted playsInline preload="metadata" poster="/demos/real/poster.jpg" className="aspect-video w-full object-contain" src="/demos/real/fall.mp4" aria-label="Real staged fall research footage" />
            <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3.5 text-xs sm:px-5 sm:text-sm">
              <span className="font-medium text-white">Staged fall detection preview</span>
              <a href="/demos/real/credits.txt" className="text-slate-300 underline underline-offset-4 hover:text-white">GMDCSA24 credits and license</a>
            </figcaption>
          </figure>
        </section>

        <section id="how-it-works" className="border-y border-[#E5E1D8] bg-[#e5eee7]">
          <div className="mx-auto grid max-w-7xl gap-10 px-5 py-16 sm:px-8 lg:grid-cols-[0.86fr_1.14fr] lg:gap-16 lg:py-24">
            <div className="space-y-6">
              <h2 className="max-w-[14ch] text-3xl font-bold leading-[1.1] tracking-[-0.04em] text-slate-900 sm:text-4xl">
                Built for real life at home
              </h2>
              <div className="space-y-2.5 pt-1">
                <p className="text-xs font-semibold uppercase tracking-wider text-teal-900">
                  Just describe what to watch for
                </p>
                <ul className="space-y-2">
                  {ruleExamples.map((example) => (
                    <li
                      key={example}
                      className="rounded-xl border border-teal-900/12 bg-white/75 px-3.5 py-2.5 text-sm font-medium text-slate-800"
                    >
                      &ldquo;{example}&rdquo;
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            <ol className="divide-y divide-slate-900/10">
              {capabilities.map(([num, title, body]) => (
                <li key={title} className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-baseline gap-4 py-6 first:pt-0 last:pb-0">
                  <span className="font-mono text-xs font-semibold tracking-wider text-teal-800">{num}</span>
                  <div>
                    <h3 className="text-lg font-semibold tracking-tight text-slate-900">{title}</h3>
                    <p className="mt-1.5 max-w-[52ch] text-sm leading-relaxed text-slate-600 sm:text-base">{body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="about" className="mx-auto grid max-w-7xl gap-12 px-5 py-16 sm:px-8 md:grid-cols-2 lg:gap-20 lg:py-24">
          <div className="space-y-3">
            <h2 className="text-2xl font-bold tracking-[-0.03em] text-slate-900">Set up your home</h2>
            <p className="max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
              Use an existing Tapo, RTSP, or USB webcam with a computer at home, then manage alerts from any browser or phone.
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2">
              <Link
                to="/signin"
                className="inline-flex min-h-[46px] items-center gap-2 rounded-full border border-slate-900/20 bg-white px-5 text-sm font-semibold text-slate-900 hover:bg-[#F1EFE9]"
              >
                <span>Set up a real home</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
              <Link
                to="/home/demo"
                className="inline-flex min-h-11 items-center text-sm font-medium text-teal-800 underline underline-offset-4 hover:text-teal-900"
              >
                Preview the caregiver portal
              </Link>
            </div>
          </div>

          <div className="space-y-3 md:border-l md:border-[#E5E1D8] md:pl-12 lg:pl-16">
            <h2 className="text-2xl font-bold tracking-[-0.03em] text-slate-900">Open source &amp; verifiable</h2>
            <p className="max-w-md text-sm leading-relaxed text-slate-600 sm:text-base">
              Built in the open so families can inspect exactly what runs locally and what syncs.
            </p>
            <div className="pt-2">
              <a
                href="https://github.com/debayanchanda/project_lookout"
                className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-teal-800 underline underline-offset-4 hover:text-teal-900"
              >
                View the source and contributors
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-[#E5E1D8] px-5 py-8 sm:px-8">
        <div className="mx-auto max-w-7xl space-y-5">
          <Disclaimer compact />
          <div className="flex items-center justify-between text-xs text-slate-500">
            <div className="flex items-center gap-2"><LookoutMark size={20} /><LookoutWordmark width={72} /></div>
            <span className="font-mono">AGPL-3.0</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

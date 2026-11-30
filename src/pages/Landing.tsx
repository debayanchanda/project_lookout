import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Menu, Play, X } from 'lucide-react';
import { Disclaimer } from '@/ui';
import { LookoutMark, LookoutWordmark } from '@/ui/LookoutBrand';

const steps = [
  ['Movement stays local', 'The home computer tracks posture and movement. If it loses sight of someone in the room, Lookout asks for a review.'],
  ['AI checks uncertain events', 'On-device AI checks first. With cloud review enabled, up to six images sampled from the last two minutes can help clarify what happened. Continuous video stays local.'],
  ['Family can respond', 'A possible fall or help gesture sends an alert the family can acknowledge. Strong movement-based alerts go out immediately.'],
] as const;

export function Landing() {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const links = (
    <>
      <Link to="/demo">Guided demo</Link>
      <a href="#how-it-works" onClick={() => setMenu(false)}>How it works</a>
      <a href="#about" onClick={() => setMenu(false)}>About</a>
      <Link to="/signin" className="font-semibold text-teal-800">Sign in</Link>
    </>
  );

  return (
    <div className="min-h-dvh bg-[#faf7f1] text-slate-900">
      <header className="border-b border-slate-200">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-3 sm:px-8">
          <Link to="/" className="flex min-h-11 items-center gap-2.5">
            <LookoutMark />
            <LookoutWordmark width={106} />
          </Link>
          <nav aria-label="Primary navigation" className="hidden items-center gap-7 text-sm text-slate-600 md:flex [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_a:hover]:underline [&_a]:underline-offset-4">
            {links}
          </nav>
          <button
            type="button"
            className="grid size-11 place-items-center rounded-full md:hidden"
            aria-label={menu ? 'Close navigation menu' : 'Open navigation menu'}
            aria-controls="landing-menu"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X size={21} /> : <Menu size={21} />}
          </button>
        </div>
        <nav id="landing-menu" aria-label="Primary navigation" hidden={!menu} className="border-t border-slate-200 px-5 py-2 md:hidden [&_a]:flex [&_a]:min-h-11 [&_a]:items-center">
          {links}
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-7xl items-center gap-9 px-5 py-12 sm:px-8 sm:py-16 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-14 lg:py-24">
          <div>
            <h1 className="max-w-[12ch] text-[clamp(2.625rem,5vw,4.625rem)] font-semibold leading-[1.04] tracking-[-.06em]">
              Know she's okay, without watching her.
            </h1>
            <p className="mt-5 max-w-[36ch] text-base leading-relaxed text-slate-600 sm:text-lg">
              Lookout notices possible falls and calls for help from a home camera and alerts your family.
            </p>
            <button onClick={() => navigate('/demo')} className="mt-7 inline-flex min-h-12 items-center justify-center gap-2.5 rounded-full bg-teal-800 px-5 font-semibold text-white hover:bg-teal-900">
              <Play size={17} aria-hidden="true" />
              Watch the guided demo
            </button>
            <p className="mt-3 text-sm text-slate-500">No account needed.</p>
          </div>

          <figure className="min-w-0 overflow-hidden rounded-2xl border border-[#54435d] bg-[#302544]">
            <video controls muted playsInline preload="metadata" poster="/demos/real/poster.jpg" className="aspect-video w-full object-contain" src="/demos/real/fall.mp4" aria-label="Real staged fall research footage" />
            <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3.5 text-sm sm:px-5">
              <span className="font-medium text-white">Staged fall footage</span>
              <a href="/demos/real/credits.txt" className="text-slate-300 underline underline-offset-4">GMDCSA24 credits and license</a>
            </figcaption>
          </figure>
        </section>

        <section id="how-it-works" className="border-y border-slate-200 bg-[#e5eee7]">
          <div className="mx-auto grid max-w-7xl gap-7 px-5 py-12 sm:px-8 lg:grid-cols-[0.85fr_1.15fr] lg:gap-14 lg:py-16">
            <h2 className="max-w-[14ch] text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">From movement to a family check-in</h2>
            <div className="divide-y divide-slate-200">
              {steps.map(([title, body]) => (
                <article key={title} className="py-5 first:pt-0 last:pb-0">
                  <h3 className="text-lg font-semibold">{title}</h3>
                  <p className="mt-1.5 max-w-[60ch] leading-relaxed text-slate-600">{body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="about" className="mx-auto grid max-w-7xl gap-9 px-5 py-12 sm:px-8 md:grid-cols-[0.85fr_1.15fr] lg:gap-14 lg:py-16">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">About Lookout</h2>
            <p className="mt-2 max-w-sm leading-relaxed text-slate-600">An open-source project for families caring for someone at home.</p>
            <a href="https://github.com/debayanchanda/project_lookout" className="mt-3 inline-flex min-h-11 items-center font-medium text-teal-800 underline underline-offset-4">
              View the source and contributors
            </a>
          </div>
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">Set up your home</h2>
            <p className="mt-2 leading-relaxed text-slate-600">Create a home, then pair the browser that runs your camera.</p>
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link to="/signin" className="inline-flex min-h-11 items-center gap-2 rounded-full border border-slate-300 px-4 text-sm font-semibold">
                Set up a real home <ArrowRight size={16} aria-hidden="true" />
              </Link>
              <Link to="/home/demo" className="inline-flex min-h-11 items-center text-sm text-slate-600 underline underline-offset-4">Preview the caregiver portal</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 px-5 py-6 sm:px-8">
        <div className="mx-auto max-w-7xl">
          <Disclaimer />
          <div className="mt-5 flex items-center justify-between text-sm text-slate-500">
            <div className="flex items-center gap-2"><LookoutMark size={22} /><LookoutWordmark width={75} /></div>
            <span>AGPL-3.0</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

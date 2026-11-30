import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Play, Menu, X } from 'lucide-react';
import { Disclaimer } from '@/ui';
import { LookoutMark, LookoutWordmark } from '@/ui/LookoutBrand';

export function Landing() {
  const navigate = useNavigate();
  const [menu, setMenu] = useState(false);
  const links = <><Link to="/demo">Guided demo</Link><a href="#how-it-works">How it works</a><a href="#about">About</a><Link to="/signin" className="font-semibold text-teal-800">Sign in</Link></>;
  return <div className="min-h-screen bg-[#faf7f1] text-slate-900">
    <header className="border-b border-slate-200"><div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-5">
      <Link to="/" className="flex min-h-11 items-center gap-2.5">
        <LookoutMark />
        <LookoutWordmark width={106} />
      </Link>
      <nav aria-label="Primary navigation" className="hidden items-center gap-8 text-sm text-slate-600 md:flex">{links}</nav>
      <button className="p-2 md:hidden" aria-label={menu?'Close navigation menu':'Open navigation menu'} aria-expanded={menu} onClick={()=>setMenu(!menu)}>{menu?<X/>:<Menu/>}</button>
    </div>{menu&&<nav className="flex flex-col gap-5 border-t border-slate-200 px-6 py-5 md:hidden">{links}</nav>}</header>
    <main>
      <section className="mx-auto grid max-w-7xl items-center gap-12 px-6 py-16 lg:grid-cols-[.9fr_1.1fr] lg:py-24">
        <div><p className="mb-6 text-sm font-medium tracking-wide text-teal-800">A little more peace of mind.</p>
          <h1 className="max-w-xl text-[clamp(2.5rem,4.3vw,4.6rem)] font-semibold leading-[1.08] tracking-[-.045em]">Know she's okay, without watching her.</h1>
          <p className="mt-7 max-w-lg text-lg leading-relaxed text-slate-600">Lookout follows movement on a home camera, notices when something may need attention, and helps family understand what happened.</p>
          <div className="mt-9 flex flex-wrap gap-3"><button onClick={()=>navigate('/demo')} className="flex min-h-12 items-center gap-2 rounded-lg bg-teal-800 px-6 font-semibold text-white hover:bg-teal-900"><Play size={17}/>Watch the guided demo</button></div>
          <p className="mt-5 max-w-lg text-sm leading-relaxed text-slate-500">Watch the full story, then try the controls yourself. No account needed.</p>
        </div>
        <figure className="overflow-hidden rounded-xl border border-[#54435d] bg-[#302544] shadow-xl">
          <div className="flex justify-between border-b border-white/10 px-5 py-4 text-sm text-white"><span>Start with a real scene</span><span className="text-slate-400">Real staged footage</span></div>
          <video controls muted playsInline preload="metadata" poster="/demos/real/poster.jpg" className="aspect-video w-full object-contain" src="/demos/real/fall.mp4" aria-label="Real staged fall research footage"/>
          <figcaption className="space-y-3 px-5 py-5 text-sm leading-relaxed text-slate-300"><p>The interactive sandbox draws body landmarks over this video so you can see what movement is being tracked. Marked areas are chosen by you, such as a doorway or a sofa.</p><a href="/demos/real/credits.txt" className="text-slate-400 underline underline-offset-4">Research footage: GMDCSA24 · credits and license</a></figcaption>
        </figure>
      </section>
      <section id="how-it-works" className="border-y border-slate-200 bg-[#e5eee7]"><div className="mx-auto grid max-w-7xl gap-12 px-6 py-16 md:grid-cols-[.8fr_1.2fr]">
        <div><h2 className="text-3xl font-semibold tracking-tight">From movement<br/>to a useful check-in.</h2><p className="mt-5 max-w-sm leading-relaxed text-slate-600">You should be able to tell what Lookout saw, what it checked, and why it raised an alert.</p></div>
        <div className="divide-y divide-slate-200">{[
          ['Movement stays local','Body tracking follows posture and movement on the home computer. If tracking disappears inside the scene, Lookout requests a review instead of assuming someone left.'],
          ['AI reviews uncertainty','On-device AI checks first. With cloud review enabled, up to six sampled images from the available recent two-minute window provide context. Continuous video is not uploaded.'],
          ['Family sees what matters','A possible fall or help gesture becomes an alert with a clear explanation. Strong movement-based alerts do not wait for AI. Family can acknowledge and follow up.'],
        ].map(([title,body])=><article key={title} className="py-6 first:pt-0 last:pb-0"><h3 className="text-xl font-semibold">{title}</h3><p className="mt-3 leading-relaxed text-slate-600">{body}</p></article>)}</div>
      </div></section>
      <section id="about" className="mx-auto grid max-w-7xl gap-8 px-6 py-16 md:grid-cols-2"><div><h2 className="text-2xl font-semibold">Built to be understood.</h2><p className="mt-4 max-w-lg leading-relaxed text-slate-600">Lookout is an open-source family safety project. Explore the demo, inspect the decisions, and help us test where it succeeds and where it needs work.</p><a href="https://github.com/debayanchanda/project_lookout" className="mt-5 inline-block font-medium text-teal-800 underline underline-offset-4">Meet the contributors and explore the source</a></div><div className="md:pl-12"><h3 className="font-semibold">Ready to try it at home?</h3><p className="mt-3 leading-relaxed text-slate-600">Sign in, create a home, then pair the browser that will run your camera.</p><Link to="/signin" className="mt-5 inline-flex rounded-lg border border-slate-300 px-5 py-3 font-semibold">Set up a real home</Link><Link to="/home/demo" className="ml-5 inline-block text-sm text-slate-600 underline">Preview the caregiver portal</Link></div></section>
    </main>
    <footer className="border-t border-slate-200 px-6 py-7"><div className="mx-auto max-w-7xl"><Disclaimer/><div className="mt-5 flex items-center justify-between text-sm text-slate-500">
      <div className="flex items-center gap-2"><LookoutMark size={22} /><LookoutWordmark width={75} /></div>
      <span>AGPL-3.0</span>
    </div></div></footer>
  </div>;
}

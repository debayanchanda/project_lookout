import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MousePointer2, Pause, Play, RotateCcw, LockKeyhole, Eye, Sparkles } from 'lucide-react';
import { LookoutMark, LookoutWordmark } from '@/ui/LookoutBrand';
import { useModelPreparation } from '@/ai/useModelPreparation';
import './walkthrough.css';
import { DEMO_BED_POINTS } from '@/vision/source';

export const TOUR_STEPS = [
  { id:'intro', title:'Start with a demo clip', text:'Start with a provided demo clip. Mark the bed so resting there is expected.', target:'[data-guide="mark-area"]', ms:2200 },
  { id:'draw', title:'Mark a resting area', text:'Open the area tool, give it a name, and choose what it represents.', target:'[data-guide="area-name"]', ms:1300 },
  { id:'name', title:'Name it “Bed”', text:'These are the same controls you will use yourself.', target:'[data-guide="area-name"]', ms:1300 },
  { id:'purpose', title:'Choose Bed', text:'A low posture inside this area is treated as resting.', target:'[data-guide="area-purpose"]', ms:1500 },
  { id:'corner1', title:'Outline the furniture', text:'Include space above the bed for a resting body, leaving the floor outside.', target:'[aria-label="Draw area on video"]', x:DEMO_BED_POINTS[0][0],y:DEMO_BED_POINTS[0][1],ms:850 },
  { id:'corner2', title:'Outline the furniture', text:'Keep the area close to the furniture.', target:'[aria-label="Draw area on video"]', x:DEMO_BED_POINTS[1][0],y:DEMO_BED_POINTS[1][1],ms:850 },
  { id:'corner3', title:'Outline the furniture', text:'The area belongs only to this camera view.', target:'[aria-label="Draw area on video"]', x:DEMO_BED_POINTS[2][0],y:DEMO_BED_POINTS[2][1],ms:850 },
  { id:'corner4', title:'Outline the furniture', text:'Four corners are marked. Now save the area.', target:'[aria-label="Draw area on video"]', x:DEMO_BED_POINTS[3][0],y:DEMO_BED_POINTS[3][1],ms:1000 },
  { id:'save', title:'Save the area', text:'The bed is now part of this scene’s configuration.', target:'[aria-label="Areas in this scene"]',ms:1800 },
  { id:'watch', title:'Watch actual detection', text:'The real vision model is running on this clip. We wait for its alert before continuing.', target:'[aria-label="Sandbox vision stage"]',ms:0,waitForAlert:true },
  { id:'notification', title:'A real incident was created', text:'This notification came from the detector. Open it to see the caregiver view.', target:'[data-guide="open-incident"]',ms:3300 },
  { id:'review', title:'Compare then and now', text:'Replay the incident window beside the latest source frame. These are separate views.', target:'[data-guide="incident-review"]',ms:7500 },
  { id:'acknowledge', title:'Tell the family you’re checking', text:'Open the acknowledgement form and record what happened.', target:'[data-guide="ack-form"]',ms:3000 },
  { id:'save-ack', title:'Save the acknowledgement', text:'This updates the actual local alert. It does not claim the person has recovered.', target:'[data-guide="incident-review"]',ms:3500 },
  { id:'ask', title:'Continue from the incident', text:'The alert stays in the history. Now ask about what was observed.', target:'[aria-label="Ask the sandbox timeline"]',ms:2000 },
  { id:'question1', title:'What happened before the alert?', text:'The answer comes from observations recorded during this run.', target:'[aria-label="Ask the sandbox timeline"]',ms:4500 },
  { id:'question2', title:'Has the person got back up?', text:'The answer checks this person’s recovery history. No later evidence means no recovery claim.', target:'[aria-label="Ask the sandbox timeline"]',ms:5500 },
] as const;
export type TourAction = typeof TOUR_STEPS[number]['id'];
export interface GuidedTourProps {
  active?: boolean; autoStart?: boolean; children?: ReactNode;
  strictLocal?: boolean;
  ready:boolean; error:string|null; hasAlert:boolean; clipEnded:boolean;
  run:(action:TourAction)=>void|Promise<void>;
  onPlayback:(playing:boolean, action:TourAction|undefined)=>void;
  onStartGesture?:()=>void;
  onRestart:()=>void; onTakeControl:()=>void;
}

/** Automates real component actions; never creates sample detections or alert records. */
export function GuidedTour(props: GuidedTourProps) {
  const { active = true, autoStart = false } = props;
  const { state: model, prepare } = useModelPreparation();
  const [index, setIndex] = useState(0);
  const [started, setStarted] = useState(autoStart);
  const [playing, setPlaying] = useState(autoStart);
  const [failure, setFailure] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const elapsed = useRef(0), entered = useRef(-1), pending = useRef(false);
  const latest = useRef(props), mounted = useRef(true);
  latest.current = props;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const step = TOUR_STEPS[index], complete = !step;
  useEffect(() => { elapsed.current = 0; }, [index]);
  useEffect(() => {
    if (!active) return;
    const sync = () => latest.current.onPlayback(playing && props.ready && !failure && !props.error && !complete && !document.hidden, step?.id);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, [active, playing, props.ready, props.error, failure, complete, step?.id]);
  useEffect(() => {
    if (!active || !playing || !props.ready || complete || failure || props.error) return;
    let advanced = false, last = performance.now();
    const tick = window.setInterval(() => {
      const now = performance.now(), delta = Math.min(250, now - last); last = now;
      if (document.hidden || advanced) return;
      if (entered.current !== index) {
        entered.current = index; pending.current = true;
        Promise.resolve().then(() => { if (mounted.current) return latest.current.run(step.id); })
          .catch(e => { if (mounted.current) setFailure(e instanceof Error ? e.message : 'This step could not finish.'); })
          .finally(() => { pending.current = false; });
        return;
      }
      if (pending.current) return;
      elapsed.current += delta;
      if ('waitForAlert' in step) {
        if (latest.current.hasAlert) { advanced = true; setIndex(index + 1); }
        else if ((latest.current.clipEnded && elapsed.current > 18000) || elapsed.current > 35000)
          setFailure('The clip finished without an alert. Restart to retry detection, or choose Try it yourself to inspect the activity.');
      } else if (elapsed.current >= step.ms) { advanced = true; setIndex(index + 1); }
    }, 100);
    return () => clearInterval(tick);
  }, [active, index, playing, props.ready, props.error, complete, failure, step]);
  useEffect(() => {
    if (!active || !step || !playing || !props.ready) { setCursor(null); return; }
    let scrolled = false;
    const locate = () => {
      const target = viewport.current?.querySelector<HTMLElement>(step.target);
      if (!target || !screen.current || !viewport.current) { setCursor(null); return; }
      const bounds = screen.current.getBoundingClientRect();
      const targetBounds = target.getBoundingClientRect();
      // Scroll only the app inside the frame, leaving the demo controls in place.
      // Fixed incident previews are already contained by .demo-screen.
      if (!scrolled) {
        const fixed = getComputedStyle(target).position === 'fixed';
        if (!fixed) viewport.current.scrollTo({
          top: viewport.current.scrollTop + targetBounds.top - bounds.top - Math.max(80, (bounds.height - targetBounds.height) / 2),
          behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
        scrolled = true;
      }
      const r = target.getBoundingClientRect();
      const x = r.left - bounds.left + r.width * ('x' in step ? step.x : .6);
      const y = r.top - bounds.top + r.height * ('y' in step ? step.y : .55);
      setCursor(x >= 0 && y >= 0 && x <= bounds.width && y <= bounds.height ? { x, y } : null);
    };
    const timer = window.setInterval(locate, 150); locate();
    return () => clearInterval(timer);
  }, [active, index, step, playing, props.ready]);
  const problem = failure || props.error;
  const prepareFromGesture = () => {
    if (['checking', 'downloadable', 'error'].includes(model.status)) void prepare();
    props.onStartGesture?.();
  };
  const modelMessage = model.status === 'ready' ? (model.detail ? 'Gemini Nano available' : 'Gemini Nano ready')
    : model.status === 'downloadable' ? 'Start the demo to download Gemini Nano'
    : model.status === 'unavailable' ? 'Gemini Nano unavailable in this browser'
    : model.status === 'error' ? 'Gemini Nano could not prepare'
    : model.status === 'checking' ? 'Checking Gemini Nano…'
    : model.status === 'warming' ? 'Warming up Gemini Nano…'
    : `Preparing Gemini Nano${model.progress === undefined ? '…' : ` · ${model.progress}%`}`;

  return <div className={active ? 'demo-page' : undefined}>
    {active && <header data-guide-control className="demo-intro">
      <div className="demo-intro-copy">
        <Link to="/" aria-label="Lookout home" className="demo-brand"><LookoutMark size={23} /><LookoutWordmark width={82} /><span>DEMO</span></Link>
        <h1>See Lookout in action.</h1>
        <p>From setting up a room to checking on a loved one. Watch the walkthrough, then try it yourself.</p>
      </div>
      <div className="demo-actions">
        <div className="demo-buttons">
          <button className="demo-primary" onClick={() => {
            prepareFromGesture();
            if (started || problem) props.onRestart();
            else { setStarted(true); setPlaying(true); }
          }}>
            {started ? <RotateCcw size={17} /> : <Play size={17} />}
            {started ? 'Restart demo' : 'Start demo'}
          </button>
          <button className="demo-secondary" onClick={() => { prepareFromGesture(); props.onTakeControl(); }}>Try it yourself</button>
        </div>
        <p className="demo-model-status" role="status"><Sparkles size={14} aria-hidden="true" />{modelMessage}</p>
      </div>
    </header>}
    <section className={active ? 'demo-browser' : undefined} aria-label={active ? 'Lookout demo browser' : undefined}>
      {active && <div className="demo-browser-toolbar" data-guide-control>
        <div className="demo-window-dots" aria-hidden="true"><i /><i /><i /></div>
        <div className="demo-address"><LockKeyhole size={13} aria-hidden="true" /><span>Lookout / Sandbox</span></div>
        <span className="demo-view-only"><Eye size={14} aria-hidden="true" />Watch mode</span>
      </div>}
      <div ref={screen} className={active ? 'demo-screen' : undefined}>
        <div ref={viewport} className={active ? 'demo-viewport' : undefined}>
          <div className={active ? 'guided-app' : undefined} {...(active ? { inert: '' } : {})}>
            {props.children}
          </div>
        </div>
        {active && playing && props.ready && cursor && !complete && !problem && <div aria-hidden="true" className="guide-pointer" style={{ left: cursor.x, top: cursor.y }}><MousePointer2 className="h-7 w-7 fill-white text-slate-950 drop-shadow-lg" /><span className="guide-click" /></div>}
      </div>
      {active && <aside data-guide-control aria-label="Walkthrough narration" className="demo-narration">
        <div className="demo-narration-main">
          <div className="demo-step-label">{complete ? 'Walkthrough complete' : !started ? 'Your walkthrough starts here' : !props.ready ? 'Getting ready' : `Step ${index + 1} of ${TOUR_STEPS.length}`}</div>
          <h2 aria-live="polite">{problem ? 'This run needs attention' : complete ? 'Ready to try it yourself?' : !started ? 'A closer look at everyday care.' : !props.ready ? 'Preparing the demo clip…' : step.title}</h2>
          <p>{problem || (complete ? 'Explore the controls and see what Lookout can do with a demo clip of your choice.' : !started ? 'Press Start demo. We’ll walk through the controls, detect an incident, and show how a caregiver can respond.' : !props.ready ? 'The clip and movement model are loading. The walkthrough will begin automatically.' : !playing ? 'Paused. ' + step.text : step.text)}</p>
        </div>
        {started && !complete && !problem && <button className="demo-pause" onClick={() => { if (!playing) prepareFromGesture(); setPlaying(!playing); }} aria-label={playing ? 'Pause demo' : 'Resume demo'}>{playing ? <Pause size={18} /> : <Play size={18} />}{playing ? 'Pause' : 'Resume'}</button>}
        <div className="demo-watch-note"><span><Eye size={14} aria-hidden="true" />Watch-only preview. Controls inside the frame are disabled. Choose Try it yourself to explore.</span><span>{props.strictLocal ? 'Local AI' : 'Hybrid AI'} · Provided demo clip</span></div>
      </aside>}
    </section>
  </div>;
}

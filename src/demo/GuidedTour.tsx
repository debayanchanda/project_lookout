import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { MousePointer2, Pause, Play, RotateCcw, ArrowRight } from 'lucide-react';
import { LookoutMark, LookoutWordmark } from '@/ui/LookoutBrand';
import './walkthrough.css';
import { DEMO_BED_POINTS } from '@/vision/source';

export const TOUR_STEPS = [
  { id:'intro', title:'Start with your camera', text:'This is the actual sandbox. First, mark the bed so resting there is expected.', target:'[data-guide="mark-area"]', ms:2200 },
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
  strictLocal?: boolean;
  ready:boolean; error:string|null; hasAlert:boolean; clipEnded:boolean;
  run:(action:TourAction)=>void|Promise<void>;
  onPlayback:(playing:boolean, action:TourAction|undefined)=>void;
  onStartGesture?:()=>void;
  onRestart:()=>void; onTakeControl:()=>void;
}

/** Automates real component actions; never creates sample detections or alert records. */
export function GuidedTour(props:GuidedTourProps) {
  const [index,setIndex]=useState(0),[playing,setPlaying]=useState(false),[failure,setFailure]=useState<string|null>(null);
  const [cursor,setCursor]=useState<{x:number;y:number}|null>(null);
  const elapsed=useRef(0),entered=useRef(-1),pending=useRef(false),latest=useRef(props),mounted=useRef(true);
  latest.current=props;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const step=TOUR_STEPS[index],complete=!step;
  useEffect(()=>{elapsed.current=0;},[index]);
  useEffect(()=>{
    const sync=()=>latest.current.onPlayback(playing && props.ready && !failure && !props.error && !complete && !document.hidden,step?.id);
    sync();document.addEventListener("visibilitychange",sync);
    return()=>document.removeEventListener("visibilitychange",sync);
  },[playing,props.ready,props.error,failure,complete,step?.id]);
  useEffect(()=>{
    if(!playing || !props.ready || complete || failure || props.error)return;
    let advanced=false,last=performance.now();
    const tick=window.setInterval(()=>{
      const now=performance.now(),delta=Math.min(250,now-last);last=now;
      if(document.hidden || advanced)return;
      if(entered.current!==index){
        entered.current=index;pending.current=true;
        Promise.resolve().then(()=>latest.current.run(step.id)).catch(e=>{if(mounted.current)setFailure(e instanceof Error?e.message:'This step could not finish.');}).finally(()=>{pending.current=false;});
        return;
      }
      if(pending.current)return;
      elapsed.current+=delta;
      if('waitForAlert' in step){
        if(latest.current.hasAlert){advanced=true;setIndex(index+1);}
        else if((latest.current.clipEnded && elapsed.current>18000)||elapsed.current>35000)setFailure('The clip finished without an alert. Nothing has been fabricated. Restart to retry detection, or take control to inspect the activity.');
      } else if(elapsed.current>=step.ms){advanced=true;setIndex(index+1);}
    },100);
    return()=>clearInterval(tick);
  },[index,playing,props.ready,props.error,complete,failure,step]);
  useEffect(()=>{
    if(!step || !playing || !props.ready){setCursor(null);return;}
    let scrolled=false;
    const locate=()=>{
      const target=document.querySelector<HTMLElement>(step.target);
      if(!target){setCursor(null);return;}
      if(!scrolled){target.scrollIntoView({behavior:'smooth',block:'center'});scrolled=true;}
      const r=target.getBoundingClientRect();
      setCursor({x:r.left+r.width*('x' in step?step.x:.6),y:r.top+r.height*('y' in step?step.y:.55)});
    };
    const timer=window.setInterval(locate,150);locate();
    return()=>clearInterval(timer);
  },[index,step,playing,props.ready]);
  const problem=failure||props.error;
  return <>
    <header data-guide-control className="sticky top-0 z-[90] border-b border-[#E5E1D8] bg-white shadow-sm">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2 px-4 py-3">
        <Link to="/" className="flex items-center gap-2 font-bold text-slate-900">
          <LookoutMark size={24} />
          <LookoutWordmark width={72} />
          <span className="ml-2 border-l border-stone-300 pl-3 text-sm font-normal text-slate-500">Guided demo</span>
        </Link>
        <div className="flex items-center gap-2">
          {!complete && (
            <button
              data-guide-control
              onClick={() => {
                if (!playing) props.onStartGesture?.();
                setPlaying(!playing);
              }}
              disabled={!!problem}
              className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-sm font-semibold disabled:opacity-40 ${
                playing
                  ? 'border-stone-300 text-slate-900 hover:bg-stone-50'
                  : 'border-teal-700 bg-teal-700 text-white hover:bg-teal-800'
              }`}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
              <span>{playing ? 'Pause' : 'Play demo'}</span>
            </button>
          )}
          <button data-guide-control onClick={props.onRestart} className="flex items-center gap-2 px-3 py-2 text-sm font-semibold"><RotateCcw size={16}/><span className="hidden sm:inline">Restart</span></button>
          <button data-guide-control onClick={props.onTakeControl} className="flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2.5 text-sm font-semibold text-white">Try it yourself<ArrowRight size={16}/></button>
        </div>
      </div>
    </header>
    {playing && props.ready && cursor && !complete && !problem && <div aria-hidden="true" className="guide-pointer pointer-events-none fixed z-[85]" style={{left:cursor.x,top:cursor.y}}><MousePointer2 className="h-7 w-7 fill-white text-slate-950 drop-shadow-lg"/><span className="guide-click"/></div>}
    <aside aria-label="Walkthrough narration" className="fixed inset-x-3 bottom-3 z-[90] mx-auto max-w-3xl rounded-xl border border-teal-800 bg-[#123d36] px-5 py-4 text-white shadow-2xl sm:inset-x-6">
      <div className="flex items-center justify-between gap-3 text-[11px] font-semibold uppercase tracking-wider text-teal-200"><span>{complete?'You’re ready to take over':!props.ready?'Preparing the actual app':('Step '+(index+1)+' / '+TOUR_STEPS.length)}</span><span>Live walkthrough · {props.strictLocal ? 'local only' : 'hybrid AI'}</span></div>
      <h1 className="mt-1.5 text-base font-semibold" aria-live="polite">{problem?'This run needs attention':complete?'Continue on this same screen':!props.ready?'Loading camera and vision model…':step.title}</h1>
      <p className="mt-1 text-sm leading-relaxed text-teal-50">{problem || (complete?'Your area, incident, acknowledgement, and answers are still here. Choose Try it yourself to use the controls.':!playing?(index===0?'Press Play demo. The cursor will use the real controls while you watch.':'Paused. '+step.text):step.text)}</p>
    </aside>
  </>;
}

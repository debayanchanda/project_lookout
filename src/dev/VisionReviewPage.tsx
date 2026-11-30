import {FaceReview} from './FaceReview';
import {useEffect,useRef,useState} from 'react';
import {FilesetResolver,PoseLandmarker} from '@mediapipe/tasks-vision';
import {StickFigureCanvas} from '@/ui/StickFigureCanvas';
import {createPoseRunner} from '@/vision/pose';
import type {PoseFrame} from '@/types/app';

export default function VisionReviewPage(){
 const video=useRef<HTMLVideoElement>(null), source=useRef('');
 const [delegate,setDelegate]=useState<'CPU'|'GPU'>('CPU');
 const [model,setModel]=useState('lite');
 const [status,setStatus]=useState('Choose a local clip. Nothing is uploaded.');
 const [rows,setRows]=useState<PoseFrame[]>([]),[pose,setPose]=useState<PoseFrame|null>(null);
 const [report,setReport]=useState(''),[busy,setBusy]=useState(false);
 const [fps,setFps]=useState(10);
 const [inspectAt,setInspectAt]=useState(15);
 const [reportName,setReportName]=useState('vision-report.json');
 const cancelled=useRef(false), liveCleanup=useRef<(()=>void)|null>(null);
 useEffect(()=>{cancelled.current=false;return()=>{cancelled.current=true;liveCleanup.current?.();if(source.current)URL.revokeObjectURL(source.current);};},[]);
 useEffect(()=>()=>{if(report)URL.revokeObjectURL(report);},[report]);
 const run=async()=>{
  const v=video.current!;if(!v.src)return;setBusy(true);setRows([]);setReport('');
  let detector:PoseLandmarker|undefined;
  const result:PoseFrame[]=[];
  try{
   setStatus('Loading '+model+' / '+delegate);
   const files=await FilesetResolver.forVisionTasks('/mediapipe/wasm');
   detector=await PoseLandmarker.createFromOptions(files,{baseOptions:{modelAssetPath:'/mediapipe/pose_landmarker_'+model+'.task',delegate},runningMode:'VIDEO',numPoses:4,minPoseDetectionConfidence:.5,minPosePresenceConfidence:.5,minTrackingConfidence:.5});
   v.pause();
   for(let t=.001;t<v.duration&&!cancelled.current;t+=1/Math.max(1,Math.min(30,Number.isFinite(fps)?fps:10))){
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Seek timed out')),5000);v.addEventListener('seeked',()=>{clearTimeout(timer);resolve();},{once:true});v.currentTime=t;});
    const detected=detector.detectForVideo(v,Math.round(t*1000));
    const row:PoseFrame={t:Math.round(t*1000),poses:detected.landmarks.map(p=>p.map(l=>({x:l.x,y:l.y,z:l.z,visibility:l.visibility??0})))};
    result.push(row);setPose(row);setStatus('Analysing '+t.toFixed(1)+' / '+v.duration.toFixed(1)+' seconds');
    if(result.length%10===0)setRows([...result]);
    await new Promise(resolve=>setTimeout(resolve,0));
   }
   setRows(result);setStatus('Complete: '+model+' / '+delegate+' / '+fps+' fps');
   const data={model,delegate,fps,width:v.videoWidth,height:v.videoHeight,rows:result};
   setReportName('vision-'+model+'-'+delegate+'.json');
   setReport(URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'})));
  }catch(e){setStatus(String(e));}finally{detector?.close();setBusy(false);}
 };
 const runLive=async()=>{
  const v=video.current!;if(!v.src)return;setBusy(true);setRows([]);setReport('');v.pause();v.currentTime=0;
  const result:PoseFrame[]=[];
  try {
   const runner=await createPoseRunner(v,{targetFps:15,numPoses:4,minConfidence:.5},frame=>{const row={...frame,t:Math.round(v.currentTime*1000)};result.push(row);setPose(row);setRows([...result]);setStatus('Live playback '+v.currentTime.toFixed(1)+' s');});
   const ended = new Promise<void>(resolve=>{
    const finish=()=>{runner.stop();v.removeEventListener('ended',finish);resolve();};
    liveCleanup.current=finish;v.addEventListener('ended',finish,{once:true});
   });
   await v.play();await ended;runner.stop();liveCleanup.current=null;
   if(cancelled.current)return;
   setReportName('vision-app-live-CPU.json');
   setStatus('Complete: current app runner / live playback');
   setReport(URL.createObjectURL(new Blob([JSON.stringify({model:'app-live',delegate:'CPU',fps:15,width:v.videoWidth,height:v.videoHeight,rows:result})],{type:'application/json'})));
  }catch(e){setStatus(String(e));}finally{liveCleanup.current?.();liveCleanup.current=null;setBusy(false);}
 };
 const summary=[['Empty scene',0,6.5],['Entry and fall',6.5,11],['Down',11,20],['Getting up',20,27]].map(([phase,start,end])=>{
  const selected=rows.filter(r=>r.t>=Number(start)*1000&&r.t<Number(end)*1000);
  return {phase,frames:selected.length,withPose:selected.filter(r=>r.poses.length).length,withTorso:selected.filter(r=>r.poses.some(p=>[11,12,23,24].filter(i=>(p[i]?.visibility??0)>=.3).length>=3)).length};
 });
 return <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-8 sm:py-10"><h1 className="page-title">Local vision benchmark</h1><p>Video and landmarks stay on this computer.</p>
 <label>Local video <input className="max-w-full" type="file" accept="video/*" disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(!f)return;if(source.current)URL.revokeObjectURL(source.current);source.current=URL.createObjectURL(f);video.current!.src=source.current;setRows([]);}}/></label>
 <div className="flex flex-wrap items-center gap-3"><label>Delegate <select disabled={busy} value={delegate} onChange={e=>setDelegate(e.target.value as 'CPU'|'GPU')}><option>GPU</option><option>CPU</option></select></label><label>Model <select value={model} disabled={busy} onChange={e=>setModel(e.target.value)}><option>lite</option><option>full</option></select></label><label>Sample FPS <input className="w-16 border" type="number" value={fps} min={1} max={30} disabled={busy} onChange={e=>setFps(Number(e.target.value))}/></label><button disabled={busy} onClick={()=>void run()} className="min-h-11 rounded-full bg-teal-800 px-4 py-2 text-white">Run benchmark</button><button disabled={busy} onClick={()=>void runLive()} className="min-h-11 rounded-full border px-4 py-2">Run current app live</button></div>
 <p role="status">{status}</p><div className="relative mx-auto max-w-2xl"><video ref={video} muted controls className="w-full"/><div className="pointer-events-none absolute inset-0"><StickFigureCanvas poses={pose?.poses??[]}/></div></div>
 <div className="flex flex-wrap items-center gap-3"><label>Inspect second <input className="w-20 border" type="number" value={inspectAt} onChange={e=>setInspectAt(Number(e.target.value))}/></label><button disabled={busy||!rows.length} onClick={()=>{video.current!.pause();video.current!.currentTime=inspectAt;setPose(rows.reduce((a,b)=>Math.abs(a.t-inspectAt*1000)<Math.abs(b.t-inspectAt*1000)?a:b));}}>Inspect frame</button></div>
 <p>Phase ranges below refer to the doorstep regression clip: empty 0–6.5 s, entry/fall 6.5–11 s, down 11–20 s, recovery 20–27 s. Torso coverage counts visible landmarks, not independently verified person accuracy.</p><pre aria-label="Benchmark summary" className="overflow-auto rounded-xl border border-border-warm bg-surface p-4 text-sm">{JSON.stringify(summary,null,2)}</pre>{report&&<a download={reportName} href={report} className="underline">Download landmark report</a>}
 <FaceReview/>
 </main>;
}

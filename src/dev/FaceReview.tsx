import {useMemo,useState} from 'react';
import {faceEngine,usePeopleState} from '@/people/usePeople';
import {createPeopleStore} from '@/people/store';
import {PeoplePanel} from '@/people/PeoplePanel';
import {FACE_MODEL} from '@/people/types';
import {matchFace} from '@/people/matching';
/** Developer-only real inference probe using the upstream library's bundled image. */
export function FaceReview(){
 const store=useMemo(()=>createPeopleStore('model-check',true),[]),state=usePeopleState(store);
 const [busy,setBusy]=useState(false),[report,setReport]=useState('No model check run.');
 const run=async()=>{setBusy(true);try{
  const input=new Image();input.src='/node_modules/@vladmandic/human/assets/screenshot-faceid.jpg';await input.decode();
  const engine=await faceEngine();const result=await engine.detect(input);
  const face=result.face.find(f=>f.embedding?.length===1024);
  if(!face?.embedding)throw new Error('No valid 1024-value face descriptor returned.');
  const [x,y,w,h]=face.box;const crop=document.createElement('canvas');crop.width=96;crop.height=96;crop.getContext('2d')!.drawImage(input,x,y,w,h,0,0,96,96);
  const sample={model:FACE_MODEL,embedding:[...face.embedding],thumbnail:crop.toDataURL('image/jpeg',.65)};
  const match=matchFace(sample,state.people);
  if(state.enabled&&!match)await store.observe(sample);
  setReport('Detected '+result.face.length+' face; descriptor length '+sample.embedding.length+'; '+(match?'possible match: '+match.person.name:'unassigned')+'. Real local model output.');
 }catch(e){setReport(String(e));}finally{setBusy(false);}};
 return <section className="space-y-3 border-t pt-5"><h2 className="text-lg font-semibold">Face model integration check</h2><p>Uses the Human package bundled sample image, not your camera. This developer-only check never writes to Firebase. Enable session enrollment below to test naming and re-matching the observed sample.</p><button disabled={busy} onClick={()=>void run()} className="rounded border p-3">{busy?'Running local face model...':'Run bundled face model check'}</button><p role="status">{report}</p><PeoplePanel state={state} store={store} local/></section>;
}

// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { arrayUnion, collection, deleteDoc, deleteField, doc, getDoc, getDocs, increment, orderBy, query, serverTimestamp, setDoc, Timestamp, updateDoc, where } from 'firebase/firestore';
import { getBytes, ref, uploadBytes } from 'firebase/storage';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run npm run test:emulators to test against isolated demo-lookout emulators.');

describe('Firebase tenant and field permissions', () => {
  let env: RulesTestEnvironment;
  const timestamp = Timestamp.fromMillis(Date.now());
  const home = {name:'Demo home',timezone:'America/Los_Angeles',ownerUid:'owner',demo:true,createdAt:timestamp,
    settings:{cloudFramesAllowed:false,alertImagesEnabled:true,strictLocal:true},privacyUntil:null,zones:[]};
  const note = {detectedAt:1000,untilAt:2000,serverAt:timestamp,activity:'sitting',posture:'sitting',concern:'none',summary:'Sitting by the table.',source:'pose_only'};
  const alert = {type:'fall',severity:'urgent',status:'open',title:'Possible fall',contextLine:'Please check',detectedAt:1000,serverAt:timestamp,route:{steps:[]},hasImage:false,escalationLevel:0};
  const db = (uid:string) => env.authenticatedContext(uid).firestore();
  const at = (uid:string,path:string) => doc(db(uid),path);
  const storage = (uid:string) => env.authenticatedContext(uid).storage();
  beforeAll(async () => { env=await initializeTestEnvironment({projectId:'demo-lookout',firestore:{rules:readFileSync('firestore.rules','utf8')},storage:{rules:readFileSync('storage.rules','utf8')}}); });
  afterAll(async () => { await env?.cleanup(); });
  beforeEach(async () => {
    await env.clearFirestore(); await env.clearStorage();
    await env.withSecurityRulesDisabled(async ctx => {
      const admin=ctx.firestore();
      await setDoc(doc(admin,'homes/home'),home);
      for (const [uid,role] of [['owner','owner'],['hub','hub'],['carer','caregiver'],['second','caregiver']])
        await setDoc(doc(admin,`homes/home/members/${uid}`),{role,displayName:uid,fcmTokens:[],joinedAt:timestamp});
      await setDoc(doc(admin,'users/owner'),{displayName:'Owner',homes:['home'],createdAt:timestamp});
      await setDoc(doc(admin,'homes/home/notes/note'),note);
      await setDoc(doc(admin,'homes/home/alerts/alert'),alert);
    });
  });
  it('isolates face data to home members and requires server-validated enrollment writes',async()=>{
    for(const path of ['people/person','pendingFaces/sample','recognition/config']) {
      await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),'homes/home/'+path),{enabled:true}));
      for(const uid of ['owner','hub','carer'])await assertSucceeds(getDoc(at(uid,'homes/home/'+path)));
      await assertFails(getDoc(at('outsider','homes/home/'+path)));
      await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(),'homes/home/'+path)));
      for(const uid of ['owner','hub','carer'])await assertFails(setDoc(at(uid,'homes/home/'+path),{enabled:false}));
    }
  });
  it('denies unauthenticated reads and collection listing',async()=>{
    const anon=env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon,'homes/home')));
    await assertFails(getDocs(collection(anon,'homes/home/notes')));
  });
  it('denies cross-home reads and writes',async()=>{
    await assertFails(getDoc(at('outsider','homes/home/notes/note')));
    await assertFails(setDoc(at('outsider','homes/home/notes/new'),{...note,serverAt:serverTimestamp()}));
  });
  it('allows the mobile alert query and note reads',async()=>{
    await assertSucceeds(getDocs(query(collection(db('carer'),'homes/home/alerts'),orderBy('serverAt','desc'))));
    await assertSucceeds(getDoc(at('carer','homes/home/notes/note')));
  });
  it('shares only local camera metadata with home members', async () => {
    const path = 'homes/home/cameras/hall';
    const camera = { name: 'Hall', stream: 'hall', hubUrl: 'http://hub.local:1984' };
    await assertSucceeds(setDoc(at('hub', path), camera));
    await assertSucceeds(getDoc(at('carer', path)));
    await assertSucceeds(getDocs(collection(db('carer'), 'homes/home/cameras')));
    await assertFails(getDoc(at('outsider', path)));
    await assertFails(setDoc(at('carer', path), camera));
    await assertFails(setDoc(at('hub', path), { ...camera, source: 'rtsp://secret@camera' }));
    await assertFails(setDoc(at('hub', path), { ...camera, hubUrl: 'http://user:secret@hub.local:1984' }));
    await assertFails(setDoc(at('hub', path), { ...camera, hubUrl: 'https://public.example' }));
    await assertSucceeds(setDoc(at('owner', path), { ...camera, hubUrl: 'http://192.168.0.20:1984' }));
    await assertSucceeds(setDoc(at('hub', 'homes/home/cameraStatus/hall'), {
      state: 'online', updatedAt: serverTimestamp(),
    }));
    await assertFails(setDoc(at('carer', 'homes/home/cameraStatus/hall'), {
      state: 'offline', updatedAt: serverTimestamp(),
    }));
  });
  it('limits remote camera signaling to the selected peers and the live home policy', async () => {
    const path = 'homes/home/cameraViews/test';
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), path), {
        viewerUid: 'carer', hubUid: 'hub', hubId: 'hub-test', cameraId: 'hall',
        expiresAt: Timestamp.fromMillis(Date.now() + 120_000), closed: false,
      });
      await updateDoc(doc(ctx.firestore(), 'homes/home'), { 'settings.strictLocal': false });
    });
    const access = 'homes/home/cameraAccess/settings';
    await assertFails(setDoc(at('carer', access), { remoteEnabled: true }));
    await assertSucceeds(setDoc(at('owner', access), { remoteEnabled: true }));
    await assertSucceeds(setDoc(at('hub', 'homes/home/cameras/hall'), {
      name: 'Hall', stream: 'hall', hubUrl: 'http://hub.local:1984',
    }));
    const status = {
      hubId: 'hub-test', hubUid: 'hub', state: 'monitoring', camera: 'ok',
      ai: { text: 'ready', image: 'ready' }, fps: 10, version: 'test',
      lastBeatAt: serverTimestamp(),
    };
    await assertFails(setDoc(at('owner', 'homes/home/hubStatus/current'), status));
    await assertSucceeds(setDoc(at('hub', 'homes/home/hubStatus/current'), status));
    await assertFails(getDoc(at('second', path)));
    await assertSucceeds(getDocs(query(collection(db('hub'), 'homes/home/cameraViews'),
      where('hubId', '==', 'hub-test'), where('hubUid', '==', 'hub'), where('closed', '==', false))));
    await assertFails(updateDoc(at('hub', path), { offer: 'wrong-peer' }));
    await assertSucceeds(updateDoc(at('carer', path), { offer: 'sdp-offer' }));
    await assertFails(updateDoc(at('carer', path), { offer: 'replacement' }));
    await assertFails(updateDoc(at('carer', path), { answer: 'wrong-peer' }));
    await assertSucceeds(updateDoc(at('owner', access), { remoteEnabled: false }));
    await assertFails(updateDoc(at('hub', path), { answer: 'disabled' }));
    await assertSucceeds(updateDoc(at('owner', access), { remoteEnabled: true }));
    await assertSucceeds(updateDoc(at('hub', path), { answer: 'sdp-answer' }));
    await assertSucceeds(updateDoc(at('carer', path), { closed: true }));
  });
  it('keeps private user documents isolated',async()=>{
    await assertSucceeds(getDoc(at('owner','users/owner')));
    await assertFails(getDoc(at('carer','users/owner')));
  });
  it('blocks self-assigned membership and role escalation',async()=>{
    await assertFails(setDoc(at('outsider','homes/home/members/outsider'),{role:'owner',fcmTokens:[],joinedAt:serverTimestamp()}));
    await assertFails(updateDoc(at('carer','homes/home/members/carer'),{role:'owner'}));
    await assertFails(updateDoc(at('owner','users/owner'),{homes:arrayUnion('other')}));
  });
  it('allows own token registration but rejects other members and invalid token values',async()=>{
    await assertSucceeds(updateDoc(at('carer','homes/home/members/carer'),{fcmTokens:arrayUnion('valid-device-token')}));
    await assertFails(updateDoc(at('carer','homes/home/members/second'),{fcmTokens:['x']}));
    await assertFails(updateDoc(at('carer','homes/home/members/carer'),{fcmTokens:[42]}));
  });
  it('allows hub notes but denies caregiver notes and hub contacts',async()=>{
    await assertSucceeds(setDoc(at('hub','homes/home/notes/new'),{...note,serverAt:serverTimestamp()}));
    await assertSucceeds(updateDoc(at('hub','homes/home/notes/note'),{untilAt:3000}));
    await assertFails(setDoc(at('carer','homes/home/notes/new'),{...note,serverAt:serverTimestamp()}));
    await assertFails(setDoc(at('hub','homes/home/contacts/new'),{name:'x'}));
  });
  it('accepts bounded note details and rejects malformed ones',async()=>{
    const details={trigger:'activity',stance:'reclining',activityKind:'eating_or_drinking',confidence:'likely',
      evidence:['cup in hand'],objects:['cup'],motion:'still',peopleInView:1,postureSec:{sitting:600},updates:3};
    await assertSucceeds(setDoc(at('hub','homes/home/notes/rich'),{...note,details,personId:'p1',personName:'Mom',serverAt:serverTimestamp()}));
    await assertFails(setDoc(at('hub','homes/home/notes/badname'),{...note,personName:'x'.repeat(61),serverAt:serverTimestamp()}));
    await assertSucceeds(updateDoc(at('hub','homes/home/notes/note'),{details}));
    for(const bad of [{...details,extra:'x'},{...details,trigger:'other'},{...details,evidence:['a','b','c','d','e']},
      {...details,objects:['x'.repeat(25)]},{...details,peopleInView:99},{...details,motion:'fast'},'not a map'])
      await assertFails(updateDoc(at('hub','homes/home/notes/note'),{details:bad}));
  });
  it('validates updates as well as creates',async()=>{
    for(const patch of [{summary:'x'.repeat(501)},{activity:42},{posture:'diagnosed'},{summary:deleteField()},{extra:'injected'},{detectedAt:500}])
      await assertFails(updateDoc(at('hub','homes/home/notes/note'),patch));
  });
  it('allows hub alert creation but protects server-owned escalation fields',async()=>{
    await assertSucceeds(setDoc(at('hub','homes/home/alerts/new'),{...alert,serverAt:serverTimestamp()}));
    await assertFails(setDoc(at('hub','homes/home/alerts/bad'),{...alert,serverAt:serverTimestamp(),notifiedAt:[1000]}));
    await assertFails(updateDoc(at('hub','homes/home/alerts/alert'),{escalationLevel:2}));
  });
  it('allows first acknowledgement, rejects overwrites, and allows also-seen',async()=>{
    await assertSucceeds(updateDoc(at('carer','homes/home/alerts/alert'),{status:'acknowledged',ackBy:'carer',ackByName:'Caregiver',ackAt:serverTimestamp()}));
    await assertFails(updateDoc(at('second','homes/home/alerts/alert'),{ackBy:'second',ackByName:'Second',ackAt:serverTimestamp()}));
    await assertSucceeds(updateDoc(at('second','homes/home/alerts/alert'),{alsoSeenBy:arrayUnion({uid:'second',name:'Second',at:Date.now()})}));
    await assertFails(updateDoc(at('second','homes/home/alerts/alert'),{alsoSeenBy:arrayUnion({uid:'owner',name:'Spoof',at:Date.now()})}));
  });
  it('restricts outcome editing to the acknowledging user',async()=>{
    await assertSucceeds(updateDoc(at('carer','homes/home/alerts/alert'),{status:'acknowledged',ackBy:'carer',ackByName:'Caregiver',ackAt:serverTimestamp()}));
    await assertSucceeds(updateDoc(at('carer','homes/home/alerts/alert'),{ackOutcome:'real',ackNote:'Checked'}));
    await assertFails(updateDoc(at('second','homes/home/alerts/alert'),{ackOutcome:'false_alarm'}));
    await assertFails(updateDoc(at('carer','homes/home/alerts/alert'),{ackNote:'x'.repeat(281)}));
  });
  it('rejects acknowledgement spoofing and invalid state transitions',async()=>{
    await assertFails(updateDoc(at('carer','homes/home/alerts/alert'),{status:'acknowledged',ackBy:'owner',ackByName:'Owner',ackAt:serverTimestamp()}));
    await assertFails(updateDoc(at('carer','homes/home/alerts/alert'),{status:'resolved'}));
    await assertFails(updateDoc(at('hub','homes/home/alerts/alert'),{status:'acknowledged'}));
  });
  it('allows caregiver commands and only hub completion',async()=>{
    const command={kind:'ask',from:'carer',detectedAt:1000,serverAt:serverTimestamp(),payload:{question:'What happened?'},status:'pending'};
    await assertSucceeds(setDoc(at('carer','homes/home/commands/ask'),command));
    await assertFails(setDoc(at('carer','homes/home/commands/spoof'),{...command,from:'owner'}));
    await assertFails(updateDoc(at('carer','homes/home/commands/ask'),{status:'done'}));
    await assertSucceeds(updateDoc(at('hub','homes/home/commands/ask'),{status:'done'}));
    await assertFails(updateDoc(at('hub','homes/home/commands/ask'),{status:'pending'}));
  });
  it('restricts privacy command duration',async()=>{
    const command={kind:'privacy',from:'carer',detectedAt:1000,serverAt:serverTimestamp(),payload:{minutes:30},status:'pending'};
    await assertSucceeds(setDoc(at('carer','homes/home/commands/privacy'),command));
    await assertFails(setDoc(at('carer','homes/home/commands/invalid'),{...command,payload:{minutes:999}}));
  });
  it('denies access to pairing codes, delivery state and unknown paths',async()=>{
    for(const path of ['pairingCodes/123456','_deliveries/a','homes/home/unknown/a']) {
      await assertFails(getDoc(at('owner',path))); await assertFails(setDoc(at('owner',path),{value:1}));
    }
  });
  it('denies orphaned subcollection access after a home is removed',async()=>{
    await env.withSecurityRulesDisabled(async ctx=>{await deleteDoc(doc(ctx.firestore(),'homes/home'));});
    await assertFails(getDoc(at('carer','homes/home/notes/note')));
  });
  it('allows member-only JPEG access and prevents client overwrites',async()=>{
    const path='homes/home/alerts/image.jpg';
    await env.withSecurityRulesDisabled(async ctx => {
      await uploadBytes(ref(ctx.storage(),path),new Uint8Array([255,216,255,217]),{contentType:'image/jpeg'});
    });
    await assertSucceeds(getBytes(ref(storage('carer'),path)));
    await assertFails(getBytes(ref(storage('outsider'),path)));
    await assertFails(uploadBytes(ref(storage('hub'),path),new Uint8Array([1]),{contentType:'image/jpeg'}));
  });
  it('keeps all client uploads closed, including access-token metadata',async()=>{
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/valid.jpg'),new Uint8Array([255,216,255,217]),{contentType:'image/jpeg'}));
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/large.jpg'),new Uint8Array(102401),{contentType:'image/jpeg'}));
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/video.mp4'),new Uint8Array([1]),{contentType:'video/mp4'}));
    await assertFails(uploadBytes(ref(storage('carer'),'homes/home/alerts/phone.jpg'),new Uint8Array([1]),{contentType:'image/jpeg'}));
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/token.jpg'),new Uint8Array([1]),{contentType:'image/jpeg',customMetadata:{firebaseStorageDownloadTokens:'public-token'}}));
  });
  it('blocks images when consent is off or privacy mode is active',async()=>{
    await env.withSecurityRulesDisabled(async ctx=>{await updateDoc(doc(ctx.firestore(),'homes/home'),{'settings.alertImagesEnabled':false});});
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/off.jpg'),new Uint8Array([1]),{contentType:'image/jpeg'}));
    await env.withSecurityRulesDisabled(async ctx=>{await updateDoc(doc(ctx.firestore(),'homes/home'),{'settings.alertImagesEnabled':true,privacyUntil:Timestamp.fromMillis(Date.now()+600000)});});
    await assertFails(uploadBytes(ref(storage('hub'),'homes/home/alerts/private.jpg'),new Uint8Array([1]),{contentType:'image/jpeg'}));
  });

  // --- Lookout v2 product workflow rules ---
  it('allows owner to update home settings and zones while protecting immutable fields and denying non-owners',async()=>{
    const zone = {id:'z1',name:'Kitchen',type:'normal',points:[{x:0.1,y:0.1},{x:0.9,y:0.1},{x:0.9,y:0.9}]};
    await assertSucceeds(updateDoc(at('owner','homes/home'),{
      name:"Mum's flat",
      timezone:'Asia/Kolkata',
      settings:{cloudFramesAllowed:true,alertImagesEnabled:false,strictLocal:false},
      zones:[zone],
    }));
    // Confirm maximum 16 zones stays well within expression limits, including subsequent hub privacy updates.
    const sixteenZones = Array.from({length:16},(_,i)=>({id:`z${i}`,name:`Zone ${i}`,type:'normal',points:[{x:0,y:0},{x:1,y:1}]}));
    await assertSucceeds(updateDoc(at('owner','homes/home'),{zones:sixteenZones}));
    await assertSucceeds(updateDoc(at('hub','homes/home'),{privacyUntil:Timestamp.fromMillis(Date.now() + 15 * 60 * 1000)}));
    await assertSucceeds(updateDoc(at('hub','homes/home'),{privacyUntil:null}));
    // Exceeding 16 zones, invalid zone schema, invalid settings, or invalid name/timezone denied.
    const seventeenZones = [...sixteenZones,{id:'z16',name:'Extra',type:'normal',points:[]}];
    await assertFails(updateDoc(at('owner','homes/home'),{zones:seventeenZones}));
    await assertFails(updateDoc(at('owner','homes/home'),{zones:[{id:'bad',name:'Bad',type:'bathroom',points:[]}]}));
    await assertFails(updateDoc(at('owner','homes/home'),{zones:[{id:'bad',name:'Bad',type:'normal'}]}));
    await assertFails(updateDoc(at('owner','homes/home'),{zones:[{id:123,name:'Bad',type:'normal',points:[]}]}));
    await assertFails(updateDoc(at('owner','homes/home'),{zones:[{id:'bad',name:'Bad',type:'normal',points:'not-a-list'}]}));
    await assertFails(updateDoc(at('owner','homes/home'),{zones:[{id:'bad',name:'Bad',type:'normal',points:[],extra:1}]}));
    await assertFails(updateDoc(at('owner','homes/home'),{name:''}));
    await assertFails(updateDoc(at('owner','homes/home'),{name:'x'.repeat(81)}));
    await assertFails(updateDoc(at('owner','homes/home'),{timezone:'x'.repeat(65)}));
    await assertFails(updateDoc(at('owner','homes/home'),{settings:{cloudFramesAllowed:true,alertImagesEnabled:true}}));
    await assertFails(updateDoc(at('owner','homes/home'),{settings:{cloudFramesAllowed:'yes',alertImagesEnabled:true,strictLocal:true}}));
    // Immutable / server-owned home fields protected even from owner.
    await assertFails(updateDoc(at('owner','homes/home'),{ownerUid:'carer'}));
    await assertFails(updateDoc(at('owner','homes/home'),{demo:false}));
    await assertFails(updateDoc(at('owner','homes/home'),{createdAt:serverTimestamp()}));
    await assertFails(updateDoc(at('owner','homes/home'),{consentConfirmedAt:serverTimestamp()}));
    await assertFails(updateDoc(at('owner','homes/home'),{extra:'injected'}));
    // Caregiver and hub cannot edit home settings/zones; clients cannot create or delete homes.
    await assertFails(updateDoc(at('carer','homes/home'),{name:'Hijacked'}));
    await assertFails(updateDoc(at('hub','homes/home'),{name:'Hijacked'}));
    await assertFails(updateDoc(at('hub','homes/home'),{zones:[zone]}));
    await assertFails(setDoc(at('owner','homes/newHome'),home));
    await assertFails(deleteDoc(at('owner','homes/home')));
  });

  it('allows hub and owner bounded privacyUntil updates while denying >2h, past, and caregiver writes',async()=>{
    const in30Min = Timestamp.fromMillis(Date.now() + 30 * 60 * 1000);
    const in3Hours = Timestamp.fromMillis(Date.now() + 3 * 60 * 60 * 1000);
    const inPast = Timestamp.fromMillis(Date.now() - 60 * 1000);
    await assertSucceeds(updateDoc(at('hub','homes/home'),{privacyUntil:in30Min}));
    await assertSucceeds(updateDoc(at('hub','homes/home'),{privacyUntil:null}));
    await assertSucceeds(updateDoc(at('owner','homes/home'),{privacyUntil:in30Min}));
    await assertFails(updateDoc(at('hub','homes/home'),{privacyUntil:in3Hours}));
    await assertFails(updateDoc(at('hub','homes/home'),{privacyUntil:inPast}));
    await assertFails(updateDoc(at('hub','homes/home'),{privacyUntil:deleteField()}));
    await assertFails(updateDoc(at('hub','homes/home'),{privacyUntil:'soon'}));
    await assertFails(updateDoc(at('hub','homes/home'),{privacyUntil:in30Min,name:'Sneaky'}));
    await assertFails(updateDoc(at('carer','homes/home'),{privacyUntil:in30Min}));
    await assertFails(updateDoc(at('carer','homes/home'),{privacyUntil:null}));
  });

  it('allows owner contact CRUD with Telegram verification protection and denies hub and caregiver',async()=>{
    const contact = {
      name:'Priya',
      role:'main',
      channels:{email:'priya@example.com',pushUid:'carer'},
      verified:{email:false,telegram:false},
    };
    await assertSucceeds(setDoc(at('owner','homes/home/contacts/c1'),contact));
    await assertSucceeds(getDoc(at('owner','homes/home/contacts/c1')));
    await assertSucceeds(updateDoc(at('owner','homes/home/contacts/c1'),{name:'Priya Sharma',role:'backup'}));
    // Forged Telegram fields on create or update are denied.
    await assertFails(setDoc(at('owner','homes/home/contacts/forged1'),{...contact,verified:{email:false,telegram:true}}));
    await assertFails(setDoc(at('owner','homes/home/contacts/forged2'),{...contact,channels:{...contact.channels,telegramChatId:'123456'}}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{'verified.telegram':true}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{'channels.telegramChatId':'123456'}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{'channels.telegramChatId':''}));
    // Schema bounds enforced on create and update.
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{name:'x'.repeat(101)}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{role:'admin'}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/c1'),{'channels.sms':'+15551234'}));
    // Admin-linked Telegram fields remain immutable on client update while other fields stay editable.
    await env.withSecurityRulesDisabled(async ctx=>{
      await setDoc(doc(ctx.firestore(),'homes/home/contacts/linked'),{
        name:'Ravi',role:'main',channels:{email:'ravi@example.com',telegramChatId:'987654'},verified:{email:true,telegram:true},
      });
    });
    await assertSucceeds(updateDoc(at('owner','homes/home/contacts/linked'),{name:'Ravi K','channels.email':'ravi2@example.com'}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/linked'),{'channels.telegramChatId':'111111'}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/linked'),{'channels.telegramChatId':deleteField()}));
    await assertFails(updateDoc(at('owner','homes/home/contacts/linked'),{'verified.telegram':false}));
    // Hub and caregiver are denied all contact access.
    await assertFails(getDoc(at('hub','homes/home/contacts/c1')));
    await assertFails(getDoc(at('carer','homes/home/contacts/c1')));
    await assertFails(setDoc(at('hub','homes/home/contacts/c2'),contact));
    await assertFails(setDoc(at('carer','homes/home/contacts/c2'),contact));
    await assertFails(deleteDoc(at('carer','homes/home/contacts/c1')));
    await assertSucceeds(deleteDoc(at('owner','homes/home/contacts/c1')));
  });

  it('allows caregiver and owner custom rule CRUD while protecting locked rules and denying hub writes',async()=>{
    const compiled = {
      clauses:[{
        event_type:'zone_entry',
        zone_name:'doorway',
        schedule:{all_day:false,start_hhmm:'22:00',end_hhmm:'06:00',days:['mon','tue','wed','thu','fri','sat','sun']},
        duration_min:null,
        visual_question:null,
      }],
      ambiguities:[],
      unsupported:[],
      human_summary:'Alert when someone enters the doorway between 22:00 and 06:00.',
    };
    const customRule = {
      id:'r1',
      text:'Alert if anyone enters the doorway at night',
      compiled,
      state:'active',
      cooldownMin:10,
      urgent:false,
      createdBy:'carer',
      updatedAt:Date.now(),
      version:1,
    };
    await assertSucceeds(setDoc(at('carer','homes/home/rules/r1'),customRule));
    await assertSucceeds(getDoc(at('hub','homes/home/rules/r1')));
    await assertSucceeds(updateDoc(at('owner','homes/home/rules/r1'),{state:'paused',cooldownMin:30,version:2,updatedAt:Date.now()}));
    // Confirm a max-complexity compiled rule (4 clauses + 5 ambiguities + 5 unsupported) stays within expression limits on update.
    const denseCompiled = {
      clauses:[compiled.clauses[0],compiled.clauses[0],compiled.clauses[0],compiled.clauses[0]],
      ambiguities:['Q1?','Q2?','Q3?','Q4?','Q5?'],
      unsupported:['U1.','U2.','U3.','U4.','U5.'],
      human_summary:'Multi-clause rule summary.',
    };
    await assertSucceeds(updateDoc(at('carer','homes/home/rules/r1'),{compiled:denseCompiled,state:'needs_clarification',version:3,updatedAt:Date.now()}));
    // Counting / area / activity / posture clauses.
    const counting = {...compiled.clauses[0], event_type:'left_through', zone_name:'bathroom door', activity_kind:null, posture:null, count:{op:'more_than',n:4}};
    const activity = {...compiled.clauses[0], event_type:'activity', activity_kind:'eating_or_drinking', posture:null, count:{op:'fewer_than',n:1}};
    const posture = {...compiled.clauses[0], event_type:'posture', posture:'lying', duration_min:120, activity_kind:null, count:null};
    await assertSucceeds(updateDoc(at('carer','homes/home/rules/r1'),{compiled:{...compiled,clauses:[counting,activity,posture]},version:4,updatedAt:Date.now()}));
    const personRule = {...compiled.clauses[0], event_type:'activity', activity_kind:'eating_or_drinking', person:'Mom', posture:null, count:null};
    await assertSucceeds(updateDoc(at('carer','homes/home/rules/r1'),{compiled:{...compiled,clauses:[personRule]},version:4,updatedAt:Date.now()}));
    await assertFails(updateDoc(at('carer','homes/home/rules/r1'),{compiled:{...compiled,clauses:[{...personRule,person:'x'.repeat(61)}]},version:4,updatedAt:Date.now()}));
    const unattended = {...compiled.clauses[0], event_type:'zone_empty', zone_name:'cashier counter', duration_min:10, activity_kind:null, posture:null, count:null};
    const visual = {...compiled.clauses[0], event_type:'visual_check', zone_name:null, visual_question:'Is the person knitting?', activity_kind:'knitting', posture:null, count:{op:'track',n:null}};
    await assertSucceeds(updateDoc(at('carer','homes/home/rules/r1'),{compiled:{...compiled,clauses:[unattended,visual]},version:4,updatedAt:Date.now()}));
    for (const bad of [{...counting,count:{op:'lots',n:4}},{...counting,count:{op:'more_than',n:5000}},{...counting,count:{op:'track',n:null,extra:1}},
      {...activity,activity_kind:'Bad Kind!'},{...posture,posture:'x'.repeat(30)},{...counting,event_type:'teleport'}])
      await assertFails(updateDoc(at('carer','homes/home/rules/r1'),{compiled:{...compiled,clauses:[bad]},version:5,updatedAt:Date.now()}));
    await assertSucceeds(deleteDoc(at('carer','homes/home/rules/r1')));
    // Locked built-in rule cannot be deleted, unlocked, or paused.
    await env.withSecurityRulesDisabled(async ctx=>{
      await setDoc(doc(ctx.firestore(),'homes/home/rules/builtin-fall'),{
        ...customRule,id:'builtin-fall',builtIn:true,locked:true,createdBy:'owner',urgent:true,
      });
    });
    await assertFails(deleteDoc(at('owner','homes/home/rules/builtin-fall')));
    await assertFails(deleteDoc(at('carer','homes/home/rules/builtin-fall')));
    await assertFails(updateDoc(at('owner','homes/home/rules/builtin-fall'),{locked:false}));
    await assertFails(updateDoc(at('owner','homes/home/rules/builtin-fall'),{state:'paused'}));
    await assertFails(updateDoc(at('carer','homes/home/rules/builtin-fall'),{createdBy:'carer'}));
    // Hub cannot create, update, or delete rules.
    await assertFails(setDoc(at('hub','homes/home/rules/hub-rule'),{...customRule,createdBy:'hub'}));
    await assertFails(updateDoc(at('hub','homes/home/rules/builtin-fall'),{cooldownMin:15}));
    await assertFails(deleteDoc(at('hub','homes/home/rules/builtin-fall')));
    // Spoofed createdBy and invalid schema denied.
    await assertFails(setDoc(at('carer','homes/home/rules/spoof'),{...customRule,createdBy:'owner'}));
    await assertFails(setDoc(at('carer','homes/home/rules/bad1'),{...customRule,text:'x'.repeat(501)}));
    await assertFails(setDoc(at('carer','homes/home/rules/bad2'),{...customRule,cooldownMin:0}));
    await assertFails(setDoc(at('carer','homes/home/rules/bad3'),{...customRule,version:10001}));
    await assertFails(setDoc(at('carer','homes/home/rules/bad4'),{...customRule,state:'enabled'}));
    await assertFails(setDoc(at('carer','homes/home/rules/bad5'),{...customRule,extra:'injected'}));
  });

  it('allows hub writes to usage and aiLog with strict schema and date validation',async()=>{
    await assertSucceeds(setDoc(at('hub','homes/home/usage/2026-11-29'),{
      date:'2026-11-29',cloudCalls:1,cloudFrames:0,cloudImageBytes:0,
    }));
    await assertSucceeds(updateDoc(at('hub','homes/home/usage/2026-11-29'),{
      cloudCalls:increment(1),cloudFrames:increment(1),cloudImageBytes:increment(42000),
    }));
    await assertSucceeds(getDoc(at('carer','homes/home/usage/2026-11-29')));
    // Invalid usage date IDs, mismatched date, out-of-range counts, decrements, deletes, and caregiver writes denied.
    await assertFails(setDoc(at('hub','homes/home/usage/invalid-date'),{date:'invalid-date',cloudCalls:1,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(setDoc(at('hub','homes/home/usage/2026-11-299'),{date:'2026-11-299',cloudCalls:1,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(setDoc(at('hub','homes/home/usage/2026-11-30'),{date:'2026-11-29',cloudCalls:1,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(setDoc(at('hub','homes/home/usage/2026-11-30'),{date:'2026-11-30',cloudCalls:-1,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(setDoc(at('hub','homes/home/usage/2026-11-30'),{date:'2026-11-30',cloudCalls:100000001,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(updateDoc(at('hub','homes/home/usage/2026-11-29'),{cloudCalls:0}));
    await assertFails(setDoc(at('carer','homes/home/usage/2026-11-30'),{date:'2026-11-30',cloudCalls:1,cloudFrames:0,cloudImageBytes:0}));
    await assertFails(deleteDoc(at('hub','homes/home/usage/2026-11-29')));

    // aiLog: append-only hub creates, member reads.
    const logEntry = {
      id:'log1',
      task:'fall_check',
      route:'on_device',
      reason:'unclear',
      result:'fallen',
      latencyMs:420,
      imageBytes:38400,
      at:Date.now(),
      ok:true,
      inputChars:256,
      rawJson:'{"scene":"fallen","reason":"on floor"}',
    };
    await assertSucceeds(setDoc(at('hub','homes/home/aiLog/log1'),logEntry));
    await assertSucceeds(getDoc(at('carer','homes/home/aiLog/log1')));
    await assertFails(updateDoc(at('hub','homes/home/aiLog/log1'),{ok:false}));
    await assertFails(deleteDoc(at('hub','homes/home/aiLog/log1')));
    await assertFails(setDoc(at('carer','homes/home/aiLog/log2'),logEntry));
    await assertFails(setDoc(at('hub','homes/home/aiLog/bad1'),{...logEntry,ok:'yes'}));
    await assertFails(setDoc(at('hub','homes/home/aiLog/bad2'),{...logEntry,inputChars:100001}));
    await assertFails(setDoc(at('hub','homes/home/aiLog/bad3'),{...logEntry,rawJson:'x'.repeat(2001)}));
    await assertFails(setDoc(at('hub','homes/home/aiLog/bad4'),{...logEntry,extra:'injected'}));
    // _rateLimits remains server-only.
    await assertFails(getDoc(at('owner','_rateLimits/u1')));
    await assertFails(setDoc(at('owner','_rateLimits/u1'),{count:0}));
  });
});

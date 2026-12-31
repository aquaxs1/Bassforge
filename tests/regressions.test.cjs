const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// BassForge keeps its UI and shared app logic in one HTML file. Exercise the
// actual functions with synthetic inputs and substitutes for native services.
const html = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8').replace(/\r\n/g, '\n');
const source = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function fn(name) {
  const match = new RegExp('^(?:async )?function '+name+'\\([^\\n]*', 'm').exec(source);
  assert.ok(match, 'function exists: '+name);
  if (match[0].endsWith('}')) return match[0];
  const rest = source.slice(match.index);
  const end = /^\}/m.exec(rest);
  assert.ok(end, 'function closes: '+name);
  return rest.slice(0, end.index+1);
}
function functions(...names) { return names.map(fn).join('\n'); }

test('renderer script parses', () => { new vm.Script(source); });

test('history distinguishes different audio of the same name and size', async () => {
  function tone(hz) {
    const rate=8000, frames=8000, b=Buffer.alloc(44+frames*2);
    b.write('RIFF',0); b.writeUInt32LE(b.length-8,4);
    b.write('WAVEfmt ',8); b.writeUInt32LE(16,16); b.writeUInt16LE(1,20);
    b.writeUInt16LE(1,22); b.writeUInt32LE(rate,24); b.writeUInt32LE(rate*2,28);
    b.writeUInt16LE(2,32); b.writeUInt16LE(16,34);
    b.write('data',36); b.writeUInt32LE(frames*2,40);
    for(let i=0;i<frames;i++) b.writeInt16LE(Math.round(1000*Math.sin(2*Math.PI*hz*i/rate)),44+2*i);
    return new Blob([b],{type:'audio/wav'});
  }
  const database = new Map(), a=tone(440), b=tone(880);
  const recentAdd = new Function('database', 'Blob', [
    'const SET={keepHistory:true,historyMax:20};',
    'const idb=async()=>database, recentList=async()=>[...database.values()];',
    'const reqP=async x=>x, store=()=>({put:r=>database.set(r.id,r),delete:id=>database.delete(id)});',
    functions('readFile','sameFileContent','recentAdd'),
    'return recentAdd;'
  ].join('\n'))(database,Blob);
  assert.equal(a.size,b.size);
  const aid=await recentAdd(a,'same-name',1), bid=await recentAdd(b,'same-name',1);
  assert.notEqual(aid,bid);
  assert.equal(database.size,2);
  assert.deepEqual(Buffer.from(await database.get(bid).blob.arrayBuffer()),Buffer.from(await b.arrayBuffer()));
  assert.equal(await recentAdd(tone(880),'same-name',1),bid,'same bytes reuse existing history item');
  assert.equal(database.size,2);
});

test('sameFileContent compares bytes beyond first chunk', async () => {
  const compare = new Function(functions('readFile','sameFileContent')+'\nreturn sameFileContent;')();
  const a=new Uint8Array(1024*1024+1), b=a.slice();
  b[b.length-1]=1;
  assert.equal(await compare(new Blob([a]),new Blob([b])),false);
  assert.equal(await compare(new Blob([a]),new Blob([a])),true);
});

test('mobile sequential and concurrent exports use unique names', async () => {
  function harness(platform,denyDocuments=false) {
    const files=new Map();
    const FS={
      stat:async ({directory,path})=>{
        if(denyDocuments && directory==='DOCUMENTS') throw {code:'OS-PLUG-FILE-0007'};
        const k=directory+'/'+path;
        if(!files.has(k)) throw {code:'OS-PLUG-FILE-0008'};
        return {};
      },
      writeFile:async ({directory,path,data})=>{
        const k=directory+'/'+path;
        assert.ok(!files.has(k),'must not replace earlier exports');
        files.set(k,data); return {uri:'file:///'+path};
      }
    };
    const save = new Function('PLATFORM','FS',[
      'const IS_MOBILE_APP=true, SET={exportSub:"BassForge"};',
      'const CAP={Plugins:{Filesystem:FS,Share:{share:async()=>{}}}};',
      'const blobToB64=async blob=>blob.data, status=()=>{}, t=k=>k;',
      'let mobileWriteQueue=Promise.resolve();',
      functions('writeMobileFile','queueMobileWrite','saveOutput'),
      'return saveOutput;'
    ].join('\n'))(platform,FS);
    return {files,save};
  }
  for(const platform of ['android','ios']) {
    const {files,save}=harness(platform);
    await save('BassForge Mix.mp4',{data:'first synthetic audio'});
    await Promise.all([save('BassForge Mix.mp4',{data:'second'}),save('BassForge Mix.mp4',{data:'third'})]);
    assert.deepEqual([...files],[
      ['DOCUMENTS/BassForge/BassForge Mix.mp4','first synthetic audio'],
      ['DOCUMENTS/BassForge/BassForge Mix (2).mp4','second'],
      ['DOCUMENTS/BassForge/BassForge Mix (3).mp4','third']
    ]);
  }
  const {files,save}=harness('android',true);
  await save('BassForge Mix.webm',{data:'first'}); await save('BassForge Mix.webm',{data:'second'});
  assert.deepEqual([...files],[['CACHE/BassForge Mix.webm','first'],['CACHE/BassForge Mix (2).webm','second']]);
});

test('from-playhead action clamps visible video duration and audio render size', async () => {
  const state={start:0,len:30,busy:false};
  const action=source.match(/^  \$\('vFromPh'\)\.onclick=.*$/m)[0];
  const harness=new Function('VID','action',[
    'let LAYERS=null, end=60, playhead=59, renderedFrames=null; const button={style:{}};',
    'const $=()=>button, clamp=(v,a,b)=>Math.max(a,Math.min(b,v)), pos=()=>playhead, projEnd=()=>end;',
    'const renderVideo=()=>{}, vidSize=()=>({W:1080,H:1080}), pause=()=>{}, status=()=>{}, t=k=>k;',
    'const pickVideoSetup=async()=>({}), loadFont=async()=>{};',
    'const OfflineAudioContext=class{ constructor(ch,frames,sr){renderedFrames=frames;throw new Error("stop after verifying frame count");} };',
    functions('mmss','videoRange','exportVideo'),
    action,
    'return {fromPlayhead:()=>button.onclick(), exportVideo, frames:()=>renderedFrames};'
  ].join('\n'))(state,action);
  harness.fromPlayhead();
  assert.equal(state.start,59);
  assert.equal(state.len,1);
  await harness.exportVideo();
  assert.equal(harness.frames(),48000);
  state.len=30; // stale UI/model data is still clamped at export time
  await harness.exportVideo();
  assert.equal(state.len,1);
  assert.equal(harness.frames(),48000);
});

test('auto transitions share the shorter neighboring clip overlap', () => {
  const S={tracks:[{id:'t1'},{id:'t2'}],clips:[
    {id:'c1',track:'t1',start:0,dur:1,fx:{speed:1}},
    {id:'c2',track:'t2',start:0,dur:60,fx:{speed:1}},
    {id:'c3',track:'t3',start:0,dur:12,fx:{speed:1}}
  ]};
  const mix = new Function('S',[
    'const $=()=>({value:8}), pushHist=()=>{}, addTrack=()=>{}, changed=()=>{}, status=()=>{}, t=k=>k;',
    functions('clipLen','autoMix'),
    'return autoMix;'
  ].join('\n'))(S);
  mix();
  for(let i=1;i<S.clips.length;i++){
    const prev=S.clips[i-1], curr=S.clips[i];
    const overlap=prev.start+prev.dur/prev.fx.speed-curr.start;
    assert.ok(Math.abs(overlap-curr.fadeIn)<1e-8);
    assert.ok(Math.abs(overlap-prev.fadeOut)<1e-8);
    assert.ok(overlap<=Math.min(prev.dur,curr.dur)/3+1e-8);
  }
  assert.ok(Math.abs(S.clips[1].start-2/3)<1e-8);
});

test('clip snaps when only either start or end is near a snap point', () => {
  const S={pps:30,snap:true};
  const snap=new Function('S',fn('snapClipStart')+'\nreturn snapClipStart;')(S);
  assert.equal(snap(8.1,10,[18]),8);
  assert.equal(snap(8.1,10,[8]),8);
  assert.equal(snap(8.1,10,[8.1,18]),8.1,'already aligned start stays fixed');
  assert.equal(snap(8.1,10,[25]),8.1,'outside threshold');
  assert.equal(snap(0.1,10,[9.9]),0.1,'no negative start from right-edge snap');
  S.snap=false;
  assert.equal(snap(8.1,10,[18]),8.1);
});

test('AQX chrome accents stay neutral while existing themes remain selectable', () => {
  const SET={theme:'black',accent:'#dedede'};
  const {neutralAccent,trackColor}=new Function('SET',functions('neutralAccent','trackColor')+'\nreturn {neutralAccent,trackColor};')(SET);
  const isNeutral=color=>/^#([0-9a-f]{2})\1\1$/i.test(color);
  assert.equal(neutralAccent('#dedede'),'#dedede');
  assert.equal(neutralAccent('invalid'),'#dedede');
  assert.ok(isNeutral(neutralAccent('#fe6f01')));
  for(const theme of ['black','dark','light']){
    SET.theme=theme;
    for(let i=0;i<6;i++)assert.ok(isNeutral(trackColor(i)));
  }
  assert.match(html,/#status\.err\{color:var\(--aqx-error\)\}/);
  assert.match(html,/#status\.ok\{color:var\(--aqx-success\)\}/);
});

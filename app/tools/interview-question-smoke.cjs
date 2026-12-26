const fs = require('fs');
const path = require('path');
const http = require('http');
const {spawn,execFileSync} = require('child_process');
const appRoot = path.resolve(__dirname,'..');
const electron = process.env.MC_TEST_EXE || require(path.join(appRoot,'node_modules/electron'));
const WebSocket = require(path.join(appRoot,'node_modules/ws'));
const assert = require('assert/strict');
// A Windows automation run must be launched on a verified private desktop.
function desktopGate(...args) {
  if (process.platform !== 'win32') return;
  const { MC_QA_GATE: gate, MC_QA_PYTHON: python } = process.env;
  assert.ok(gate && python, 'Windows smoke test requires an isolated desktop verifier');
  execFileSync(python, ['-E', '-P', '-B', '-X', 'utf8', gate, ...args.map(String)], { cwd: appRoot, windowsHide: true });
}
desktopGate('--driver');
const noShortcuts = Object.fromEntries(['Toggle','Shot','Clear','Stop','Left','Right','Up','Down'].map(name => ['hotkey'+name,'']));
const workDir = path.join(appRoot,'..','work');
fs.mkdirSync(workDir,{recursive:true});
const dir = fs.mkdtempSync(path.join(workDir,'item2-profile-'));
fs.writeFileSync(path.join(dir,'settings.json'), JSON.stringify({version:2,onboarding:{schemaVersion:1,completed:true},ui:{...noShortcuts,mouseX1:'',mouseX2:'',workspace:'interview',stealth:false,lang:'zh'},asr:{backend:'cloud-realtime',realtime:{baseUrl:'wss://example.invalid/asr',model:'fixture'}}}));
let child,ws,mainWs,mainSeq=0,seq=0;const pending=new Map(), calls=[];
const server=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);calls.push({url:req.url,body,auth:req.headers.authorization});if(body.model==='hang'||(String(body.messages.at(-1).content).includes('pending fragment')&&!String(body.messages.at(-1).content).includes('finished detail')&&!body.messages[0].content.includes('备忘维护器')))return;res.setHeader('Content-Type','application/json');if(req.url.startsWith('/old')){res.statusCode=401;res.end('{}');return;}if(body.stream){res.setHeader('Content-Type','text/event-stream');res.end('data: '+JSON.stringify({choices:[{delta:{content:'I built a prototype.\n\n中文翻译：\n我做了一个原型。'}}]})+'\n\ndata: [DONE]\n\n');return;}res.end(JSON.stringify({choices:[{message:{content:'I built a prototype.\n\n中文翻译：\n我做了一个原型。'}}]}));});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const recognition = new WebSocket.Server({ server });
const recognitionTasks = [];
recognition.on('connection', socket => {
  socket.pcmBytes = 0;
  socket.on('message', (data, binary) => {
    if (binary) { socket.pcmBytes += data.length; return; }
    const { action } = JSON.parse(data.toString()).header;
    if (action === 'run-task') {
      socket.send(JSON.stringify({ header: { event: 'task-started' } }));
      recognitionTasks.push(socket);
    } else if (action === 'finish-task') {
      socket.send(JSON.stringify({ header: { event: 'task-finished' } }));
    }
  });
});
function sendRecognition(socket, text, final = false) {
  const endMs = socket.pcmBytes / 32; // 16 kHz, 16-bit mono PCM bytes per millisecond
  const sentence = { text, sentence_end: final, begin_time: Math.max(0, endMs - 100), end_time: endMs };
  socket.send(JSON.stringify({ header: { event: 'result-generated' }, payload: { output: { sentence } } }));
}
const wait=async fn=>{for(let i=0;i<100;i++){const value=await fn();if(value)return value;await sleep(100);}throw Error('Timed out');};
const cmd=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
const ev=async expression=>{const r=await cmd('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
const click=label=>ev(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes(${JSON.stringify(label)}));if(!b)throw Error('button missing');b.click();return true;})()`);
(async()=>{try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 const debugServer=http.createServer();await new Promise(r=>debugServer.listen(0,'127.0.0.1',r));const debugPort=debugServer.address().port;await new Promise(r=>debugServer.close(r));
 const nodePortServer=http.createServer();await new Promise(r=>nodePortServer.listen(0,'127.0.0.1',r));const nodePort=nodePortServer.address().port;await new Promise(r=>nodePortServer.close(r));
 child=spawn(electron,[...(process.env.MC_TEST_EXE?[]:[appRoot]),'--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',`--remote-debugging-port=${debugPort}`,`--inspect=127.0.0.1:${nodePort}`],{cwd:appRoot,env:{...process.env,MC_USERDATA:dir},stdio:['ignore','pipe','pipe'],windowsHide:true});
 desktopGate('--child', child.pid);
 let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
 const tab=await wait(async()=>{try{return (await(await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find(x=>x.type==='page'&&x.url.includes('index.html'));}catch{return null;}});
 desktopGate('--child', child.pid, debugPort, nodePort);
 ws=new WebSocket(tab.webSocketDebuggerUrl);await new Promise(r=>ws.once('open',r));ws.on('message',raw=>{const r=JSON.parse(raw);if(r.id&&pending.has(r.id)){const p=pending.get(r.id);pending.delete(r.id);r.error?p.reject(Error(JSON.stringify(r.error))):p.resolve(r.result);}});
 await wait(()=>ev('!!window.mc && !!document.querySelector(".workspace-tabs")'));
 const patch={llm:{baseUrl:`http://127.0.0.1:${port}/old`,model:'old',apiKey:'fixture-old',answerWithVision:true,answerLang:'english'},vision:{baseUrl:`http://127.0.0.1:${port}/disabled`,model:'disabled',apiKey:'fixture-disabled',interviewEnabled:false,additional:[{baseUrl:`http://127.0.0.1:${port}/active`,model:'active',apiKey:'fixture-active',interviewEnabled:true},{baseUrl:`http://127.0.0.1:${port}/second`,model:'second',apiKey:'fixture-second',interviewEnabled:false}]}};
 patch.asr = { realtime:{ baseUrl:`ws://127.0.0.1:${port}/asr`, model:'fixture', apiKey:'fixture' } };
 await ev(`window.mc.setSettings(${JSON.stringify(patch)})`);await cmd('Page.reload');await sleep(700);await wait(()=>ev('!!document.querySelector(".workspace-tabs")'));
 if (process.argv.includes('--replay')) {
   const report = await require('./interview-replay.cjs').runReplay({ ev, click, wait, recognitionTasks });
   console.log(JSON.stringify(report));
   assert.ok(report.ok, 'each replay question must have one independent, readable answer per model');
   return;
 }

 const mainTarget=await wait(async()=>{try{return (await(await fetch(`http://127.0.0.1:${nodePort}/json`)).json())[0];}catch{return null;}});
 mainWs=new WebSocket(mainTarget.webSocketDebuggerUrl);await new Promise(r=>mainWs.once('open',r));
 const mainEval=expression=>new Promise((resolve,reject)=>{const id=++mainSeq;const handle=raw=>{const msg=JSON.parse(raw);if(msg.id!==id)return;mainWs.off('message',handle);if(msg.result?.exceptionDetails)reject(Error(JSON.stringify(msg.result.exceptionDetails)));else resolve(msg.result);};mainWs.on('message',handle);mainWs.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}));});
 let audioTs=Date.now()-100000;
 const emit=async event=>{
   const sessionId=await ev('document.querySelector(".session-select").value');
   return mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/index.html')).webContents.send('asr:event',${JSON.stringify({sessionId,...event})})`);
 };
 const final=async(text,speaker='them',start=audioTs+=1200)=>{const event={kind:'segment',id:start,text,speaker,lang:'en',timings:{speechStartTs:start,speechEndTs:start+1000,inferStartTs:start+1000,inferEndTs:start+1100}};await emit(event);await sleep(60);return event;};
 const partial=(text,speaker='them')=>emit({kind:'partial',text,speaker});
 const answers=()=>calls.filter(c=>!c.body.messages[0].content.includes('备忘维护器'));
 const current=()=>ev('document.querySelector("#current-interview-question").value');
 // Keep track of the fake devices to verify local checks release them without ASR.
 await ev(`(() => {
   const devices = navigator.mediaDevices;
   const get = devices.getUserMedia.bind(devices);
   window.testTracks = [];
   devices.getUserMedia = async constraints => {
     const stream = await get(constraints);
     window.testTracks.push(...stream.getAudioTracks());
     return stream;
   };
   devices.getDisplayMedia = () => devices.getUserMedia({audio:true});
   window.__mcOpenSettings();
 })()`);
 const liveTracks = () => ev('window.testTracks.filter(t => t.readyState === "live").length');
 await wait(()=>ev('document.querySelectorAll(".settings-row meter").length === 2'));
 assert.equal(await liveTracks(),0,'settings does not implicitly capture');
 for (const label of ['电脑声音','麦克风']) {
   await ev(`document.querySelector('button[aria-label="${label} · 开始检测"]').click()`);
 }
 await wait(async()=>await liveTracks()===2);
 await wait(()=>ev('[...document.querySelectorAll(".settings-row meter")].every(m=>m.value>0)'));
 await ev('window.testTracks.at(-1).dispatchEvent(new Event("ended"))');
 await wait(()=>ev('document.querySelector(".settings").innerText.includes("采集已中断")'));
 assert.equal(await liveTracks(),1);
 await ev('document.querySelector(".settings-actions button:last-child").click()');
 await wait(async()=>await liveTracks()===0);
 assert.equal(recognitionTasks.length,0,'local device checks never open recognition sockets');
 assert.equal(answers().length,0);
 assert.equal(await ev('document.querySelector(".current-question").open'),false,'question editor starts collapsed');
 const collapsedHeight=await ev('document.querySelector(".current-question").getBoundingClientRect().height');
 await ev('document.querySelector(".current-question > summary").click()');
 await wait(()=>ev('document.querySelector(".current-question").open'));
 assert.ok((await ev('document.querySelector(".current-question").getBoundingClientRect().height'))>collapsedHeight+50,'collapse frees reading space');
 await ev('document.querySelector(".current-question > summary").click()');
 await wait(()=>ev('!document.querySelector(".current-question").open'));
 await click('持续答');
 const projectStart = audioTs;
 await final('介绍一下你的项目。', 'them', projectStart);
 await final('嗯。', 'me', projectStart + 1100);
 await partial('重点讲');
 // An ASR misrecognition on the microphone must not detach the live qualifier.
 await final('文。', 'me', projectStart + 1400);
 await partial('I was', 'me');
 await sleep(2300);
 assert.equal(answers().length,0,'the pending interviewer qualifier still holds dispatch');
 await emit({kind:'error',interruptedSpeaker:'me',message:'mic stream disconnected',fatal:false});
 await sleep(350);
 assert.equal(answers().length,0,'a microphone disconnect must not dispatch before the live qualifier settles');
 await final('重点讲你负责的部分。', 'them', projectStart + 1950);
 assert.equal(await current(),'介绍一下你的项目。重点讲你负责的部分。');
 // Cloud recognition can deliver both questions before the local settle timer fires.
 await final('你怎么验证效果？', 'them', projectStart + 5100);
 await wait(()=>answers().length===2);
 assert.deepEqual(await ev('[...document.querySelectorAll(".reading-question")].map(el=>el.textContent)'),
   ['介绍一下你的项目。重点讲你负责的部分。', '你怎么验证效果？']);
 // A brief gap after a mic reply can separate two finals before the first timer fires.
 await final('What is a cache?', 'them', projectStart + 10000);
 await final('I can explain.', 'me', projectStart + 10800);
 assert.equal(answers().length,2,'a mic reply cannot dispatch an early answer');
 await final('Why?', 'them', projectStart + 11500);
 await sleep(1200);
 assert.deepEqual(await ev('[...document.querySelectorAll(".reading-question")].slice(2).map(el=>el.textContent)'),
   ['What is a cache?', 'Why?']);
 assert.equal(answers().length,4);
 await final('Cache hits reduce database load.', 'me', projectStart + 13000);
 // Feed the fake audio device through both capture buttons. Each opens its own recognition socket.
 await click('▶ 开始');
 const interviewer = await wait(() => recognitionTasks[0]?.pcmBytes && recognitionTasks[0]);
 await click('麦克风');
 const mic = await wait(() => recognitionTasks[1]?.pcmBytes && recognitionTasks[1]);
 const beforeOverlap = answers().length;
 sendRecognition(mic, 'Can you hear me?', true);
 await sleep(800);
 assert.equal(answers().length, beforeOverlap, 'mic-only questions cannot trigger');
 const overlapAt = Date.now();
 sendRecognition(interviewer, 'Next question, what is a queue?', true);
 await sleep(80);
 sendRecognition(mic, 'I am starting my answer', true);
 await wait(() => answers().length === beforeOverlap + 1);
 assert.match(answers().at(-1).body.messages.at(-1).content, /“Next question, what is a queue\?”/);
 console.log(JSON.stringify({dualChannelToRequestMs:Date.now()-overlapAt, micOnlyTriggers:0}));
 sendRecognition(mic, 'I was');
 const live = speaker => ev(`document.querySelector('.bubble-${speaker}.bubble-live .bubble-text')?.textContent ?? ''`);
 await wait(async () => (await live('me')) === 'I was');
 sendRecognition(interviewer, 'Let us consider two questions');
 await wait(async () => (await live('them')) === 'Let us consider two questions');
 mic.terminate();
 await wait(() => ev('!!document.querySelector(\'.tag-err[title*="streaming ASR (me)"]\')'));
 const micAfterClose = await live('me');
 const interviewerAfterClose = await live('them');
 const beforeDisconnectQuestions = answers().length;
 const questions = ['How would you test caching?', 'How would you test concurrency?'];
 const settledAt = [Date.now()];
 const readable = [null, null];
 const observe = async () => {
   const rows = await ev(`[...document.querySelectorAll('.turn')].map(el => ({
     question: el.querySelector('.reading-question')?.textContent,
     answer: el.querySelector('.turn-body')?.innerText ?? ''
   }))`);
   questions.forEach((q,i) => {
     if (readable[i] === null && rows.some(row => row.question === q && row.answer.includes('I built a prototype.'))) {
       readable[i] = Date.now() - settledAt[i];
     }
   });
   return rows;
 };
 sendRecognition(interviewer, questions[0], true);
 // The next partial holds the timer until its final. Dispatching the first
 // question at that boundary must remain independent of the microphone.
 sendRecognition(interviewer, 'One more thing');
 await wait(async () => (await live('them')) === 'One more thing');
 await sleep(1500);
 settledAt.push(Date.now());
 sendRecognition(interviewer, questions[1], true);
 // Keep observing after both answers arrive to catch duplicates.
 do { await observe(); await sleep(70); } while (Date.now() - settledAt[1] < 2600);
 const rows = await observe();
 const visibleCounts = questions.map(q => rows.filter(row => row.question === q && row.answer.includes('I built a prototype.')).length);
 const asked = answers().slice(beforeDisconnectQuestions).map(call => call.body.messages.at(-1).content);
 const counts = questions.map(question => asked.filter(prompt => prompt.includes(`“${question}”`)).length);
 console.log(JSON.stringify({ micAfterClose, interviewerAfterClose, questions, counts, visibleCounts, mockFinalToSentenceMs: readable }));
 assert.deepEqual(counts, [1, 1], 'each question after a microphone disconnect is answered once');
 assert.deepEqual(visibleCounts, [1, 1], 'one complete first sentence is readable under each question');
 assert.equal(asked.length, 2);
 assert.equal(micAfterClose, '');
 assert.equal(interviewerAfterClose, 'Let us consider two questions');
 await ev('window.testTracks.at(-1).dispatchEvent(new Event("ended"))');
 await wait(()=>ev('document.body.innerText.includes("麦克风采集已中断")'));
 assert.equal(await liveTracks(),1,'mic track loss must leave system capture live');
 const priorBytes = interviewer.pcmBytes;
 await wait(()=>interviewer.pcmBytes>priorBytes);
 await ev('window.testTracks.at(-2).dispatchEvent(new Event("ended"))');
 await wait(()=>ev('document.body.innerText.includes("对方声音采集已中断")'));
 assert.equal(await liveTracks(),0);
 await sleep(300);
 assert.equal(await liveTracks(),0,'lost tracks stay closed');
 console.log(JSON.stringify({localCheckAsr:0,micLostSystemKept:true,liveAfterLoss:0}));
 await click('▶ 开始');
 await wait(async()=>await liveTracks()===1);
 await click('麦克风');
 await wait(async()=>await liveTracks()===2);
 await wait(()=>ev('!document.body.innerText.includes("采集已中断")'));
 await click('录音中');
 await click('● 停止');
 await wait(async()=>await liveTracks()===0);
 await wait(()=>ev('!!document.querySelector(".workspace-tabs button[aria-haspopup=dialog]:not(:disabled)")'));
 assert.equal(await ev('document.querySelector(".workspace-tabs").innerText.includes("复盘：")'),false);
 await click('复盘');
 const reviewActions = await ev('[...document.querySelectorAll(".review-options button")].map(b=>b.innerText)');
 assert.deepEqual(reviewActions,['复盘：历史查找','复盘：复制转录','复盘：搜索转录','复盘：个人笔记']);
 await click('逐题对照');
 const reviewText = () => ev('document.querySelector(".review-hub dialog[open] article")?.innerText');
 await wait(async()=> (await reviewText())?.includes('介绍一下你的项目。重点讲你负责的部分。'));
 assert.match(await reviewText(),/本人实际发言[\s\S]*AI 建议[\s\S]*I built a prototype/);
 const selectReview = index => ev(`(() => {const el = document.querySelector(".review-hub dialog[open] select"); el.value = '${index}'; el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await selectReview(1);
 await wait(async()=> (await reviewText())?.includes('你怎么验证效果？'));
 assert.doesNotMatch(await reviewText(),/介绍一下你的项目/);
 await selectReview(3);
 await wait(async()=> (await reviewText())?.includes('Why?'));
 assert.match(await reviewText(),/本人实际发言[\s\S]*Cache hits reduce database load\.[\s\S]*AI 建议/);
 await ev('document.querySelector(".review-hub dialog[open]").dispatchEvent(new Event("cancel",{cancelable:true}))');
 await wait(()=>ev('!document.querySelector(".review-hub dialog[open]")'));
 for (const label of [reviewActions[0],reviewActions[2],reviewActions[3]]) {
   await click(label);
   await wait(()=>ev('!!document.querySelector(".review-hub dialog[open]")'));
   await ev('document.querySelector(".review-hub dialog[open]").dispatchEvent(new Event("cancel",{cancelable:true}))');
   await wait(()=>ev('!document.querySelector(".review-hub dialog[open]")'));
 }
 await ev('document.querySelector(".review-heading button").click()');
 await wait(()=>ev('!document.querySelector(".review-hub")'));
 console.log(JSON.stringify({reviewActions}));
 await ev('document.querySelector(".session-bar > button:first-of-type").click()');
 await wait(()=>ev('document.querySelectorAll(".turn").length===0'));
 await click('持续答');
 calls.length=0;
 await final('嗯，我共享一下示例画面。稍等一下，能看清吗？');await sleep(1700);assert.equal(answers().length,0,'screen sharing check alone must not trigger');
 await final('Hi, can you hear me?');await sleep(1700);assert.equal(answers().length,0,'greetings must not trigger');
 await final('Could you describe');await partial('your latest');await sleep(1700);assert.equal(answers().length,0,'wait for unfinished partial');
 const started=Date.now();
 const complete=await final('your latest project and your role?');
 await partial('Ok','me');
 await emit({kind:'error',sessionId:'previous-session',interruptedSpeaker:'me',message:'late disconnect',fatal:false});
 await emit({kind:'error',message:'unrelated warning',fatal:false});
 await emit({kind:'error',interruptedSpeaker:'them',message:'interviewer stream disconnected',fatal:false});
 await sleep(800);
 assert.equal(await live('me'),'Ok','an interviewer disconnect leaves candidate speech active');
 const whileSpeaking = answers().length;
 assert.equal(whileSpeaking,1,'microphone partial does not block automatic answering');
 const acknowledged=Date.now();await final('Okay.','me');await wait(()=>answers().length===1);
 const resumeMs=Date.now()-acknowledged;
 console.log(JSON.stringify({questionToRequestMs:Date.now()-started,acknowledgementToRequestMs:resumeMs,whileSpeaking,afterAcknowledgement:answers().length}));
 assert.ok(resumeMs<1100,'acknowledgement must not reissue a settled question');
 assert.match(answers()[0].body.messages.at(-1).content,/Could you describe your latest project and your role/);
 assert.equal(await ev('document.querySelector(".current-question").open'),false,'automatic generation keeps editor collapsed');
 await emit(complete);await sleep(1700);assert.equal(answers().length,1,'duplicate final must not regenerate');
 await partial('I only built a prototype','me');await final('I only built a prototype, not a production system.','me');
 await final('Why?');await partial('嗯','me');await final('嗯。','me');await sleep(80);
 assert.equal(answers().length,1,'an early acknowledgement still waits for the question to settle');
 await wait(()=>answers().length===2);const followup=JSON.stringify(answers()[1].body.messages);assert.match(followup,/候选人实际发言 \/ Candidate/);assert.match(followup,/I only built a prototype/);assert.match(followup,/AI 建议（未实际说出）/);assert.match(followup,/Could you describe/);
 await wait(()=>ev('document.querySelectorAll(".turn .cursor").length===0'));
 await final('Next question, explain rack?');
 await ev(`(()=>{const el=document.querySelector('#current-interview-question');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'Explain RAG and embeddings?');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 assert.equal(await ev('document.querySelector(".current-question").open'),true,'manual correction opens editor');await sleep(1700);assert.equal(answers().length,2,'editing must pause automatic generation');assert.equal(await current(),'Explain RAG and embeddings?');
 await click('生成回答');await wait(()=>answers().length===3);assert.match(answers()[2].body.messages.at(-1).content,/Explain RAG and embeddings/);await sleep(1700);assert.equal(answers().length,3,'corrected answer must not auto-regenerate');
 await final('Next question, describe caching?');await partial('I will answer now','me');await sleep(1700);assert.equal(answers().length,4,'candidate speech leaves system answer active');await final('I will answer now','me');
 await sleep(1300);
 console.log(JSON.stringify({ afterSubstantiveCandidateFinal:answers().length - 3 }));
 assert.equal(answers().length,4,'a candidate final cannot cancel or duplicate an answer');
 await final('Next question, explain consistency?');await ev('window.mc.stopAllAnswers()');await sleep(1700);assert.equal(answers().length,4,'stop all suppresses pending automatic answer');
 const previousSession=await ev('document.querySelector(".session-select").value');
 await final('Next question, describe queues?');await ev(`document.querySelector('.session-bar > button:first-of-type').click()`);
 await sleep(1700);assert.equal(answers().length,4,'switching sessions cancels pending automatic answer');assert.equal(await current(),'');
 const lateText='How do you test a late transcript?';
 await click('持续答');
 const lateStart=audioTs+=5000;
 await emit({kind:'segment',sessionId:previousSession,id:lateStart,text:lateText,speaker:'them',
   timings:{speechStartTs:lateStart,speechEndTs:lateStart+500,inferStartTs:lateStart+500,inferEndTs:lateStart+600}});
 await sleep(1700);
 const saved=await ev('window.mc.loadSessions()');
 const occurrences=session=>(session.segments??[]).reduce((n,s)=>n+s.text.split(lateText).length-1,0);
 assert.equal(occurrences(saved.sessions.find(s=>s.id===previousSession)),1);
 assert.equal(occurrences(saved.sessions.find(s=>s.id===saved.currentId)),0);
 assert.equal(answers().length,4,'the late question must not trigger an answer in the new session');
 await click('持续答');
 await final('Explain transformers?');await sleep(1700);assert.equal(answers().length,4,'new session requires explicit automatic mode enable');
 await click('生成回答');await wait(()=>answers().length===5);assert.doesNotMatch(JSON.stringify(answers()[4].body.messages),/I only built a prototype/);
 await click('持续答');await final('Next question, explain pending fragment?');await wait(()=>answers().length===6);
 await final('with finished detail?');await wait(()=>ev('document.querySelectorAll(".turn").length>=3 && [...document.querySelectorAll(".turn-head")].some(el=>el.innerText.includes("已停止"))'));
 await wait(()=>answers().length===7);assert.match(answers()[6].body.messages.at(-1).content,/pending fragment.*finished detail/s);
 await wait(()=>ev('document.querySelectorAll(".turn .cursor").length===0'));
 const beforeHeld=answers().length;
 const finalizedAt=Date.now();
 await final('怎样整理虚构的测试用例？');
 await partial('假设示例里有三种输入');
 await wait(()=>answers().length===beforeHeld+1);
 assert.match(answers().at(-1).body.messages.at(-1).content,/整理虚构的测试用例/);
 console.log(JSON.stringify({finalToAutoRequestWithFollowingPartialMs:Date.now()-finalizedAt}));
 await final('Okay.');
 const beforeMulti=answers().length;await ev(`window.mc.setSettings({vision:{additional:[{}, {interviewEnabled:true}]}})`);
 await click('多模态');await wait(()=>ev('[...document.querySelectorAll("header button")].some(el=>el.innerText==="纯文本")'));await click('纯文本');await sleep(100);
 await final('Next question, what about two models?');await wait(()=>answers().length===beforeMulti+2);assert.deepEqual(answers().slice(-2).map(c=>c.body.model).sort(),['active','second']);
 await sleep(650);
 const history=await ev('window.mc.loadSessions()');
 const traces=history.sessions.flatMap(s=>s.interviewTrace??[]);
 assert.ok(traces.some(e=>e.kind==='candidate-speaking'));
 for(const session of history.sessions){
   for(const turn of session.turns.filter(t=>t.kind==='continuous')){
     const trace=session.interviewTrace;
     const trigger=trace.find(e=>e.kind==='trigger' && e.source==='auto' && e.batchId===turn.batchId);
     assert.ok(trigger && trace.some(e=>e.kind==='final' && e.continuous && e.pendingQuestionStartTs===trigger.speechStartTs && e.at<=trigger.at));
   }
 }
 await cmd('Emulation.setDeviceMetricsOverride',{width:640,height:700,deviceScaleFactor:1,mobile:false});await sleep(100);const image=await cmd('Page.captureScreenshot');fs.writeFileSync(path.join(dir,'current-question.png'),Buffer.from(image.data,'base64'));
 assert.equal(await ev('document.querySelector(".current-question").scrollWidth<=document.querySelector(".current-question").clientWidth'),true);
 console.log(JSON.stringify({ok:true,profile:dir,answers:answers().length,checks:['editor collapsed by default','collapse frees reading space','automatic questions stay collapsed','manual correction opens editor','greeting filter','wait for partial','complete multi-fragment question','duplicate final','follow-up actual speakers and AI suggestions','manual correction pauses and generates once','only the system channel triggers answers','four original review actions','per-question mic and AI comparison','two local meters without recognition','independent device loss and manual recovery','pending qualifiers and fast follow-ups','stop suppresses pending answer','session switch cancels timer and isolates context','manual generation retained','superseded streaming answer cancelled','multiple models each receive one complete question','640px current question layout']}));
 }finally{
   mainWs?.close();ws?.close();
   if (child?.pid && child.exitCode === null) child.kill();
   for (const socket of recognition.clients) socket.terminate();
   recognition.close();
   server.closeAllConnections();server.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1;});

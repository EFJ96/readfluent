// Run from repo root with Node 24: node tests/fluentread-regression.mjs
// Isolated in-memory SQLite and voice mocks. No network or production credentials.
import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
const src=fs.readFileSync(process.argv[2]||'src/index.js','utf8')
const html=JSON.parse(src.split('\n')[4].trim().slice(15,-1))
const js=html.split('<script>')[1].split('</script>')[0]
new vm.Script(js)
const db=new DatabaseSync(':memory:')
db.exec(`CREATE TABLE library(account TEXT PRIMARY KEY, revision INTEGER NOT NULL, content_hash TEXT NOT NULL, position TEXT NOT NULL);
CREATE TABLE library_content(account TEXT NOT NULL,content_hash TEXT NOT NULL,chunk_number INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(account,content_hash,chunk_number));
CREATE TABLE library_history(account TEXT,revision INTEGER,content_hash TEXT,position TEXT);
CREATE TRIGGER retain_library_revision AFTER UPDATE ON library BEGIN INSERT INTO library_history(account,revision,content_hash,position) VALUES(OLD.account,OLD.revision,OLD.content_hash,OLD.position);END;`)
const table={prepare(sql){return {bind(...args){
  const stmt=db.prepare(sql)
  return {first:()=>stmt.get(...args),run:()=>stmt.run(...args),all:()=>({results:stmt.all(...args)})}
}}} ,batch:queries=>queries.map(q=>q.all())}
const ctx={URL,TextEncoder,TextDecoder,console,crypto,Response,Request,Blob,db,atob}
vm.createContext(ctx)
vm.runInContext(src.slice(0,src.indexOf('export {')),ctx)
const origin='https://readfluent.eduardofacioli.com.br'
const archive=new Map(),ARCHIVE={put:async(k,v)=>archive.set(k,v),get:async k=>archive.has(k)?new Response(archive.get(k)):null,head:async k=>archive.has(k)}
let owner='owner'
async function call(path,opts={}){
  const res=await ctx.api(new Request(origin+path,{...opts,headers:{Origin:origin,'Content-Type':'application/json'}}),{DB:table,APP_ORIGIN:origin,ARCHIVE},owner)
  return {status:res.status,data:await res.json()}
}
const piece=(a,b)=>js.slice(js.indexOf(a),js.indexOf(b,js.indexOf(a)))
ctx.requestJSON=async(...args)=>{const r=await call(...args);assert.equal(r.status,200);return r}
vm.runInContext('let committed={revision:0},baseSnapshot=null;'+piece('const knownParts=', 'async function applyCommitted')+piece('async function hashContent','async function reconcileTranslationConflict')+piece('function nextReview','const allRecallCards'),ctx)
ctx.sessionUID='test';ctx.account='owner';ctx.navigator={onLine:true};ctx.btoa=btoa
const stored=new Map()
ctx.transact=async(mode,operation)=>operation({put:r=>stored.set(r.key,r),get:key=>stored.get(key)})
vm.runInContext(piece('async function archiveOriginal','function shelfBookDetails'),ctx)
const original=await ctx.archiveOriginal(new Blob(['abc'.repeat(56000)]))
assert.equal(original.parts.length,2)
const first={id:'A',original,page:0,title:'Um',rows:[],physical:[{lines:['a'.repeat(190000),'Título 𠮷'],paragraphs:['test']}],marks:[1],cover:'abc',cache:{}}
const second={id:'B',title:'Dois',marks:[],rows:[]}
const data={books:[first,second],voices:{}}
const position={pages:{A:14,B:2},active:'A',changed:{A:1000,B:1200}}
const draft={content:JSON.stringify(data),position,revision:0}
const cloud=await ctx.prepareCloud(draft)
const save=(revision,position,content)=>call('/api/library',{method:'PUT',body:JSON.stringify({revision,position,...content})})
const result=await save(0,position,cloud)
assert.equal(result.status,200)
assert.deepEqual(JSON.parse(JSON.stringify(await ctx.cloudContent(result.data))),JSON.parse(JSON.stringify(data)))
stored.clear()
let restored=''
for(const hash of original.parts)restored+=atob((await ctx.readVerified(hash)).fragment)
assert.equal(restored,'abc'.repeat(56000))
const meta=(await call('/api/library')).data
assert.equal(meta.position.pages.A,14)
assert.equal((await save(1,{...position,pages:{A:17,B:2}},{hash:meta.hash})).status,200)
assert.equal((await save(1,position,cloud)).status,409)
assert.equal((await call('/api/history')).data[0].position.pages.A,14)
const bad=JSON.stringify({format:'fluentread/2',settings:['a'.repeat(64)],parts:[]})
assert.equal((await save(2,position,{content:bad,hash:await ctx.hashContent(bad)})).status,422)
assert.equal((await call('/api/library')).data.revision,2)
owner='other'
assert.equal((await call('/api/content?hash='+cloud.hash)).status,404)
assert.equal((await call('/api/library')).data.revision,0)
assert.equal((await call('/api/history')).data.length,0)
assert.equal((await save(0,position,cloud)).status,422)
const merged=ctx.mergeLibraryContent({books:[first]},{books:[second]},data)
assert.equal(merged.books.length,2)
assert.equal(ctx.mergeLibraryContent({books:[first],deletedBooks:{B:1}},{books:[second]},data).books.length,1)
assert.equal(ctx.mergeLibraryPositions({pages:{A:1},changed:{A:5}},{pages:{A:14},changed:{A:30}},null,[first]).pages.A,14)
assert.equal(ctx.mergeLibraryPositions({pages:{A:4},changed:{A:31}},{pages:{A:14},changed:{A:30}},null,[first]).pages.A,4)
assert.equal(ctx.nextReview({},0,0).due,60000)
assert.equal(ctx.nextReview({},3,0).due,8*86400000)
console.log('Passed: D1 upload, restore, conflict, history, incomplete upload, account isolation, concurrent books, deletion, page order, reviews')



owner='owner'
assert.equal(db.prepare('select count(*) n from library_daily').get().n,1)
assert(archive.has('v1/owner/content/'+original.parts[0]))
assert(archive.has('v1/owner/content/'+cloud.hash))
assert(archive.has('v1/owner/revisions/0000000000000002.json'))
db.prepare("delete from library_content where content_hash=?").run(original.parts[0])
assert.equal((await call('/api/content?hash='+original.parts[0])).status,200)
const processing=async body=>(await call('/api/process',{method:'PUT',body:JSON.stringify(body)})).data
assert.equal((await processing({text:'Teste'})).blocks[0].lines[0],'Teste')
assert.equal((await processing({pages:[[{str:'Teste PDF'}]]})).physical[0].lines[0],'Teste PDF')
console.log('Passed: cloud processing, D1 daily, R2 mirror and recovery')

Object.assign(ctx,{CompressionStream,DecompressionStream,structuredClone})
vm.runInContext(piece('async function backupKey','let backupRunning'),ctx)
const pack=await ctx.collectBackup((await call('/api/library')).data,()=>{})
const password='0123456789!'
const file=await ctx.encodeBackup(pack,password)
await assert.rejects(ctx.decodeBackup(file,'wrong'))
const damaged=new Uint8Array(await file.arrayBuffer());damaged[damaged.length-1]^=1
await assert.rejects(ctx.decodeBackup(new Blob([damaged]),password))
const read=await ctx.decodeBackup(file,password)
const plan=ctx.planRestore(read,{content:'{"books":[]}',position:{pages:{},active:''}})
assert.equal(plan.added,2)
assert.equal(plan.position.pages.A,17)
assert.equal(ctx.planRestore(read,{content:JSON.stringify(data),position}).position.pages.A,14)
db.exec('DELETE FROM library; DELETE FROM library_content; DELETE FROM library_history; DELETE FROM library_daily;')
archive.clear();stored.clear()
vm.runInContext('knownParts.clear()',ctx)
await ctx.uploadBackupFiles(read.files)
const restoredCloud=await ctx.prepareCloud({content:JSON.stringify(plan.library),position:plan.position,revision:0})
const savedCopy=await save(0,plan.position,restoredCloud)
assert.equal(savedCopy.status,200)
assert.equal((await ctx.cloudContent(savedCopy.data)).books.length,2)
assert.equal(savedCopy.data.position.pages.A,17)
console.log('Backup tested: wrong password, corruption, merge, empty DB reimport and page 17')

const ui={readSpeed:{},readThrough:{setAttribute(){}},sentences:{querySelectorAll(){return lines[b.page].map(x=>({dataset:{speechKey:x}}))}},next:{click(){b.page++},get disabled(){return b.page===1}}}
const b={id:'book',page:0}
const lines=[['Chapter 1','Next line'],['Last line']].map((arr,p)=>arr.map((s,i)=>JSON.stringify([b.id,p,'sentence',i,'en',s])))
const spoken=[]
const ctx2={iconControl(el,key,name){el.textContent=name},state:{segment:'sentence'},book:()=>b,$:id=>ui[id],notice:()=>{},speechRequest:0,playback:false,paused:false,activeSpeechKey:null,stopSpeech(){ctx2.speechRequest++},finishSpeech(){ctx2.activeSpeechKey=null},speak(text,lang,key,keep){assert.equal(keep,true);ctx2.activeSpeechKey=key;spoken.push(ctx2.englishChapter(text));ctx2.speechRequest++}}
vm.createContext(ctx2)
vm.runInContext(piece('let continuousBook=', 'function toggleSpeech')+piece('function englishChapter','async function speak('),ctx2)
ui.readThrough.onclick()
ctx2.trackEnded(0)
assert.equal(spoken.length,1)
ctx2.trackEnded(1)
ctx2.trackEnded(2)
assert.equal(b.page,1)
ctx2.trackEnded(3)
assert.deepEqual(spoken,['Chapter one','Next line','Last line'])
console.log('Passed: chapter, stale callback, sequential narration, page turn, end of book')



const ctx3={state:{insights:{days:{'2026-12-10':120,'2026-12-11':600}},recall:{reviews:{abc:{at:new Date(2026,11,11,13).getTime(),xp:90}}}}}
vm.createContext(ctx3)
vm.runInContext(piece('function dailyStats','function goalMeter')+piece('function expressionBounds','function expressionPicker')+piece('function voiceChunks','function neuralError'),ctx3)
const stats=ctx3.dailyStats(new Date(2026,11,11,15))
assert.equal(stats.xp,102);assert.equal(stats.level,2);assert.equal(stats.minutes,10);assert.equal(stats.reps,1);assert.equal(stats.week.length,7)
assert.equal(ctx3.expressionBounds([...('all of a sudden I woke up').matchAll(/\w+/g)],2).join(','),'0,3')
assert.equal(ctx3.expressionBounds([...('all of a sudden I woke up').matchAll(/\w+/g)],6).join(','),'5,6')
assert(ctx3.voiceChunks('word '.repeat(140)).every(s=>s.length<=180))
for(const size of [192,512]){
 const icon=await ctx.index_default.fetch(new Request(origin+'/app-'+size+'.png'),{})
 const bytes=new DataView(await icon.arrayBuffer());assert.equal(bytes.getUint32(16),size);assert.equal(bytes.getUint32(20),size)
}
const manifest=await (await ctx.index_default.fetch(new Request(origin+'/manifest.json'),{})).json()
assert.equal(manifest.icons.length,2)
console.log('Passed: XP, levels, local days, expressions, neural chunks, PNG and web app manifest')

const baseMeta=(await call('/api/library')).data
const deviceA=await ctx.cloudContent(baseMeta),deviceB=await ctx.cloudContent(baseMeta)
deviceA.books.push({id:'C',title:'Device A',marks:[],rows:[]})
deviceB.books.push({id:'D',title:'Device B',marks:[],rows:[]})
const aPos={active:'A',pages:{...baseMeta.position.pages,A:24,C:0},changed:{...baseMeta.position.changed,A:5010,C:5011}}
const bPos={active:'B',pages:{...baseMeta.position.pages,B:1,D:0},changed:{...baseMeta.position.changed,B:5050,D:5060}}
const bundle=(payload)=>ctx.prepareCloud({content:JSON.stringify(payload),revision:baseMeta.revision})
const [aDoc,bDoc]=await Promise.all([bundle(deviceA),bundle(deviceB)])
assert.equal((await save(baseMeta.revision,aPos,aDoc)).status,200)
const stale=await save(baseMeta.revision,bPos,bDoc)
assert.equal(stale.status,409)
const combined=ctx.mergeLibraryContent(deviceB,await ctx.cloudContent(stale.data),await ctx.cloudContent(baseMeta))
const combinedPosition=ctx.mergeLibraryPositions(bPos,stale.data.position,baseMeta.position,combined.books)
assert.equal((await save(stale.data.revision,combinedPosition,await bundle(combined))).status,200)
stored.clear()
vm.runInContext('knownParts.clear()',ctx)
const otherBrowser=(await call('/api/library')).data
assert.equal((await ctx.cloudContent(otherBrowser)).books.length,4)
assert.equal(otherBrowser.position.pages.A,24)
assert.equal(otherBrowser.position.pages.B,1)
console.log('Passed: two device edits, stale write rejected, merged and downloaded on cold start')

const reading={state:{segment:'paragraph'},LOCALE:{en:'en-US'}}
vm.createContext(reading)
vm.runInContext(piece('function joinSentenceTitles','function splitText')+piece('function splitText','function xml')+piece('function sentenceWindow','function openSentenceSaver')+piece('function letters','function setSpot')+piece('const wordPattern=','function paintWords')+piece('const pdfLayouts=', 'function options(')+piece('function scanVocabulary','function bookMap'),reading)
const sampleBook={lang:'en',page:5,physical:[{paragraphs:['Hello. Next sentence. Hello.']}]}
const spot=reading.spotFor(sampleBook,[{en:'Hello. Next sentence.'}],0,9)
assert.equal(spot.start,7)
reading.state.segment='sentence'
assert.equal(reading.spotLocation(sampleBook,[{en:'Hello.'},{en:'Next sentence.'}],spot).row,1)
const levels=new Map([['en:hello',{status:'learned'}],['en:next',{status:'studying'}]])
const stats2=reading.scanVocabulary(sampleBook,levels)
assert.equal(stats2.known,2);assert.equal(stats2.unique,3);assert.equal(stats2.totals.unmarked,1)
const here={pages:{A:5},spots:{A:spot},changed:{A:555}}
const there={pages:{A:5},changed:{A:111}}
assert.equal(ctx.mergeLibraryPositions(here,there,null,[first]).spots.A.start,7)
assert.equal(ctx.mergeLibraryPositions(here,{pages:{A:6},changed:{A:600}},null,[first]).spots.A,undefined)
assert.equal(ctx.mergeLexicon({'en:a':{updated:4}},{'en:a':{updated:5}})['en:a'].updated,5)
const day=86400000,firstReview=ctx.nextReview({},2,0)
assert.equal(firstReview.due,2*day)
assert.equal(firstReview.memory.stability,2.3065)
assert.equal(ctx.nextReview({},1,0).due,600000)
assert(ctx.nextReview(firstReview,3,3*day).interval>ctx.nextReview(firstReview,2,3*day).interval)
assert(ctx.nextReview(firstReview,0,3*day).memory.stability<firstReview.memory.stability)
assert.equal(ctx.nextReview(firstReview,0,3*day).memory.lapses,1)
let mem={}
for(let i=0;i<500;i++){mem=ctx.nextReview(mem,(i*23)%4,mem.due??0);assert(Number.isFinite(mem.due));assert(mem.memory.difficulty>=1&&mem.memory.difficulty<=10)}
const fields={articleTitle:{value:'A story'},articleBody:{value:'A sunny morning.'},articleSource:{value:'News'},importStatus:{}}
const importCtx={File,$:id=>fields[id]}
vm.createContext(importCtx)
vm.runInContext(piece('function pastedArticle',"$('import').onclick"),importCtx)
assert.equal(await importCtx.pastedArticle().file.text(),'A sunny morning.')
fields.articleBody.value='https://example.org/article'
assert.equal(importCtx.pastedArticle(),null)
console.log('Passed: vocabulary, sentence anchors, FSRS stability, 500 grades, articles and URL-only warning')

const spaced='  Same    sentence.\n Same     sentence.\n Third sentence.'
const repeated=reading.spotFor(sampleBook,[{en:spaced}],0,spaced.lastIndexOf('sentence.')-9)
assert.equal(repeated.start,spaced.lastIndexOf('Same'))
assert.equal(reading.sentenceWindow(spaced,'en',spaced.indexOf('Third')).start,spaced.indexOf('Third'))
vm.runInContext(piece('async function auditCloud','function backupMenu'),ctx)
ctx.state={books:combined.books};ctx.pending=null;ctx.sending=false
const summary=await ctx.auditCloud(()=>{})
assert(summary.includes('Posições registradas: 4 de 4'))
assert(summary.includes('Posição fora dos limites em Um'))
assert(summary.includes('Originais verificados: 1 de 4'))
const cached=ctx.cloudContent
ctx.cloudContent=async meta=>{const value=await cached(meta);value.books.find(b=>b.original).original.size++;return value}
await assert.rejects(ctx.auditCloud(()=>{}),/Tamanho/)
ctx.cloudContent=cached
console.log('Passed: PDF spacing, repeated sentences and remote original verification')

vm.runInContext(piece('function comparableText','async function sourceFromFile'),reading)
const samplePdf={physical:[{lines:['First page.']},{lines:['Title 1','A short text.']}]}
assert(reading.sourceMatches(samplePdf,{physical:[{lines:['First','page.']},{lines:['Title 1 A short text.']}]}))
assert(!reading.sourceMatches(samplePdf,{physical:[{lines:['First page.']},{lines:['Title 2', 'A short text.']}]}))
assert(!reading.sourceMatches(samplePdf,{blocks:samplePdf.physical}))
assert(!reading.sourceMatches({blocks:[{}]},{blocks:[{}]}))
console.log('Passed: linking originals rejects different text, layout and blank books')

// Two clients start on the same revision. Force the failed write to reconcile.
const start=(await call('/api/library')).data
const checkpoint=()=>db.prepare("SELECT * FROM library_daily WHERE account='owner' ORDER BY day DESC LIMIT 1").get()
assert.equal(checkpoint().revision,start.revision)
db.exec("UPDATE library_daily SET day='2025-01-01' WHERE account='owner'")
const desktop={...start.position,pages:{...start.position.pages,A:21},changed:{...start.position.changed,A:8000},spots:{A:{page:21,offset:55}}}
const phone={...start.position,pages:{...start.position.pages,B:7},changed:{...start.position.changed,B:9000},spots:{...start.position.spots,B:{page:7,offset:88}}}
const clients=[desktop,phone]
const replies=await Promise.all(clients.map(p=>save(start.revision,p,{hash:start.hash})))
assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
const lost=replies.findIndex(r=>r.status===409),latest=replies[lost].data
assert.equal(checkpoint().position,JSON.stringify(latest.position))
const retry=ctx.mergeLibraryPositions(clients[lost],latest.position,start.position,combined.books)
assert.equal(retry.pages.A,21)
assert.equal(retry.pages.B,7)
assert.equal(retry.spots.A.offset,55)
assert.equal(retry.spots.B.offset,88)
assert.equal((await save(latest.revision,retry,{hash:start.hash})).status,200)
assert.equal(checkpoint().revision,start.revision+2)
const past=(await call('/api/history')).data
assert.equal(past.filter(r=>r.revision===start.revision).length,1)
assert.equal(past.find(r=>r.day==='2025-01-01').position.pages.A,start.position.pages.A)
assert.equal((await ctx.cloudContent(past.find(r=>r.day))).books.length,4)
const skew={...desktop,changed:{...desktop.changed,A:1},pages:{A:3,B:2},spots:{}}
for(const [a,b] of [[skew,desktop],[desktop,skew]])assert.equal(ctx.mergeLibraryPositions(a,b,desktop,[first]).pages.A,3)
console.log('Passed: concurrent clients, retry, clock skew, sentence offsets, daily rollover and recovery')
let head=(await call('/api/library')).data
for(let i=0;i<45;i++){
  const edit=await save(head.revision,{...retry,pages:{...retry.pages,A:i},spots:{}},{hash:head.hash})
  assert.equal(edit.status,200)
  head=edit.data
}
const retained=(await call('/api/history')).data
assert.equal(retained.length,41)
const oldDay=retained.find(r=>r.day==='2025-01-01')
assert.equal(oldDay.revision,start.revision)
assert.equal((await ctx.cloudContent(oldDay)).books.length,4)
const recovered=await save(head.revision,{...head.position,pages:{...head.position.pages,A:oldDay.position.pages.A}},{hash:head.hash})
assert.equal(recovered.status,200)
assert.equal(recovered.data.position.pages.A,24)
assert.equal(recovered.data.position.pages.B,7)
assert.equal((await call('/api/history')).data[0].position.pages.A,44)
console.log('Passed: daily checkpoint after 45 writes, selective restore and undo')
const drama={state:{},activeSpeechKey:null,sentenceWindows:(text)=>[{sentence:text,start:0}]}
vm.createContext(drama)
vm.runInContext(piece('function sceneTone','function stopNeural'),drama)
const tone=drama.sceneTone
for(const [line,label] of [['I am terrified.','Medo'],['How dare you!','Raiva'],['We did it!','Alegria'],['He sobbed.','Tristeza'],['Footsteps in the darkness.','Suspense'],['Chapter 12',''],['It was Tuesday.',''],['I am not afraid.','']]){
 assert.equal(tone(line).label,label)
 assert.equal(tone(line,'','off').rate,1)
}
assert.equal(tone('“Really?”','She laughed with joy.').label,'Alegria')
assert.equal(tone('“I am not afraid!”','He was scared.').label,'')
assert.equal(tone('“I am furious!”','She smiled.').label,'Raiva')
assert(tone('I am terrified.','','strong').rate<tone('I am terrified.').rate)
const ramp=()=>({steps:[],setValueAtTime(v,t){this.steps.push([v,t])},linearRampToValueAtTime(v,t){this.steps.push([v,t])}})
const output={currentTime:5,destination:{},createGain:()=>({gain:ramp(),connect(){}})}
const voiceNode={buffer:{duration:2},playbackRate:ramp(),connect(){}}
const begins=drama.shapeAudio(output,voiceNode,tone('I am scared.'),1.2)
assert(begins>5)
assert.equal(voiceNode.playbackRate.value,1.2*tone('I am scared.').rate)
assert.equal(voiceNode.envelope.gain.steps.length,3)
assert.equal(voiceNode.playbackRate.steps.length,2)
console.log('Passed: expressive speech, negation, context, intensity, speed and gain envelopes')

const progress={}
vm.createContext(progress)
vm.runInContext(piece('function readingForecast','function showInsights')+piece('function expressionBounds','function expressionPicker'),progress)
assert.equal(progress.readingForecast(55,8,10,15),null)
assert.equal(progress.readingForecast(200,2,10,15),null)
assert.equal(progress.readingForecast(600,5,20,10).days,4)
const monday=new Date(2026,11,7,13)
const weekData=progress.weeklyTotals({'2026-12-06':400,'2026-12-07':120,'2026-12-08':200},[{at:+monday-100},{at:+monday-86400000}],monday)
assert.equal(weekData.minutes,2)
assert.equal(weekData.active,1)
assert.equal(weekData.reps,1)
assert.equal(progress.contextualGloss('took off','The plane took off.'),'Decolou.')
assert.match(progress.contextualGloss('took off','He took off his hat.'),/Tirou/)
assert.match(progress.contextualGloss('took off','He took off his hat on the plane.'),/ou/)
assert.equal(progress.expressionBounds([...('I put up with that').matchAll(/\w+/g)],2).join(','),'1,3')
console.log('Passed: weekly rollover, reading estimates, phrasal verbs and ambiguous contexts')

{
 const element=(tag,cls='',text='')=>({tag,cls,text,children:[],append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},focus(){},setAttribute(){},classList:{add(){}}})
 const cards=Object.fromEntries(['a','b','c'].map(id=>[id,{id,term:id,context:'example '+id,language:'en',target:'pt',meaning:'translation',updated:1}]))
 let view=[],heard=[],ended=false
 const game={state:{recall:{cards,reviews:{}},autoPronounce:true},crypto,sessionUID:'test',LANG:{en:'English',pt:'Português'},make:element,
 button:(text,click,cls)=>({...element('button',cls,text),click}),dueRecallCards:()=>Object.values(cards).filter(c=>!c.done),
 showStudy:(...args)=>view=args,speak:t=>heard.push(t),studyData:()=>game.state.recall,stopSpeech(){},nextReview:()=>({due:Date.now()+10000}),reviewDelay:()=>'',withStudyRating:c=>({...c,done:true}),save(){},refreshRecallCount(){},paintWords(){},scheduleShelfRefresh(){},recallHome(){ended=true}}
 vm.createContext(game)
 vm.runInContext(piece('function reviewCards','studyDialog.addEventListener')+piece('function practiceMissed','function showInsights'),game)
 game.reviewCards()
 for(const score of [0,2,3]){
   view[3].children[0].click()
   view[4].children[score].click()
 }
 assert.equal(heard.join(','),'a,b,c')
 assert.equal(view[0],'Rodada concluída')
 const before=JSON.stringify(game.state)
 assert.equal(Object.values(game.state.recall.reviews).at(-1).combo,2)
 view[1].children.find(c=>c.text.startsWith('Treinar erros')).click()
 assert.equal(view[0],'Treino livre')
 view[2].click()
 view[4].click()
 assert(ended)
 assert.equal(JSON.stringify(game.state),before)
 console.log('Passed: auto speech, combo, missed-card practice without XP or schedule changes')
}
vm.runInContext(piece('function countsAsReading','let readingPage='),progress)
assert(!progress.countsAsReading(true,null,'neural',false,false))
assert(!progress.countsAsReading(false,null,'neural',false,false))
assert(!progress.countsAsReading(true,null,null,false,false))
assert(progress.countsAsReading(true,'source','neural',false,false))
assert(!progress.countsAsReading(false,'source','neural',false,true))
assert(progress.countsAsReading(false,null,null,false,false))
console.log('Passed: voice settings and previews excluded from reading time')

{
 reading.LANG={en:'English',pt:'Português'}

 const lines=['Chapter 1','They rented a five-','room apartment.','They saw a four-room','apartment nearby.','Next.']
 const block={lines,paragraphs:['Chapter 1','They rented a fiveroom apartment. They saw a four-room apartment nearby.','Next.']}
 const snapshot=JSON.stringify(block)
 const pdf={page:0,lang:'en',physical:[block],cache:{}}
 for(const line of lines)pdf.cache[JSON.stringify(['pt',line])]='old'
 for(const mode of ['line','sentence','paragraph']){
  reading.state.segment=mode
  const rows=reading.blockRows(pdf,block)
  const english=rows.map(r=>r.en).join(' ')
  assert.equal(english,'Chapter 1 They rented a five-room apartment. They saw a four-room apartment nearby. Next.')
  assert.equal(rows[0].pt,'old')
  const fixed=rows.find(r=>r.en.includes('five-room'))
  assert.notEqual(fixed.pt,'old')
  reading.cachePut(pdf,fixed,'pt','new')
  assert.equal(reading.blockRows(pdf,block).find(r=>r.en.includes('five-room')).pt,'new')
  assert.match(reading.translationInput(fixed.en,'en','pt'),/apartment with five rooms/)
 }
 assert.equal(JSON.stringify(block),snapshot)
 reading.state.segment='line'
 const oldSpot=reading.spotFor(pdf,lines.map(en=>({en})),3)
 delete oldSpot.layout
 assert.equal(reading.spotLocation(pdf,reading.blockRows(pdf,block),oldSpot).row,2)
 assert.equal(reading.translationInput('a four-room apartment','en','pt'),'an apartment with four rooms')
 assert.equal(reading.translationInput('one-room flats','en','pt'),'flats with one room')
 assert.equal(reading.translationInput('five-room apartment','en','it'),'five-room apartment')
 assert.equal(reading.pdfReadingLayout({lines:['read\u00ad','ing'],paragraphs:['read\u00ad ing']}).paragraphs[0],'reading')
 assert.equal(reading.pdfReadingLayout({lines:['self-','centered'],paragraphs:['self-','centered']}).paragraphs[0],'self-centered')
 console.log('Passed: PDF compounds, noun continuity, preserved source, stale fragments, translation and legacy anchors')
}

{
 vm.runInContext(piece('function translatedWordRange','function clearTranslatedHighlights'),reading)
 const resolve=(term,en,pt,at=en.indexOf(term))=>reading.resolveGloss(term,{en,pt},'en','pt',at)
 reading.lookupWord=async text=>text
 const first=await resolve('warren','The building is a warren of halls.','O edifício é um labirinto de corredores.')
 assert.equal(first.value,'labirinto')
 assert(first.matched&&first.note.includes('tocas'))
 assert.equal((await resolve('warren','The rabbits live in a warren.','Os coelhos vivem em uma toca.')).value,'toca')
 assert.equal((await resolve('Warren','Warren walked in.','Warren entrou.')).value,'')
 assert.equal((await resolve('bank','On the river bank.','Na margem do rio.')).value,'margem')
 assert.equal((await resolve('bank','He entered the bank.','Entrou no banco.')).value,'banco')
 assert(reading.repeatedGloss('warren',' “WARREN!” '))
 assert(reading.repeatedGloss('hotel','Hotel'))
 assert.equal(reading.alignedGloss('dock','O cais estava vazio.','O ⟦cais⟧ estava vazio.','pt'),'cais')
 assert.equal(reading.alignedGloss('dock','O cais estava vazio.','O ⟦cais⟧ estava cheio.','pt'),'')
 assert.equal(reading.alignedGloss('dock','O cais ficava no cais.','O ⟦cais⟧ ficava no cais.','pt'),'')
 reading.lookupWord=async text=>text.includes('⟦')?'Una ⟦llave⟧ pequeña.':'Key'
 assert.equal((await reading.resolveGloss('key',{en:'A small key.',es:'Una llave pequeña.'},'en','es',8)).value,'llave')
 const noMatch=await resolve('key','A small key.','Uma chave pequena.')
 assert(!noMatch.matched&&!noMatch.value)
 console.log('Passed: contextual glosses, names, identical terms, multiple languages and ambiguous highlights')
}

assert.equal(reading.inferMissingGloss('dock','O cais estava vazio.','O ZXQTAG estava vazio.','pt'),'cais')
assert.equal(reading.inferMissingGloss('dock','O cais estava vazio.','O ZXQTAG estava cheio.','pt'),'')
reading.lookupWord=async text=>text==='bank'?'banco':text
assert.equal((await reading.resolveGloss('bank',{en:'The bank near the river bank.',pt:'O banco perto da margem.'},'en','pt',24)).matched,false)

{
 vm.runInContext(piece('function expressionBounds','function expressionPicker'),reading)
 const line={en:'They had been on its waiting list but had finally given up.',pt:'Eles estavam na lista de espera, mas finalmente desistiram.'}
 const query=(term,row=line)=>reading.phraseGloss(term,row,'en','pt',row.en.indexOf(term),()=>true)
 reading.lookupWord=async t=>{throw Error('offline')}
 for(const term of ['waiting','list','given','up']){
  const result=await query(term)
  assert(result.matched)
  assert.equal(result.text,['waiting','list'].includes(term)?'waiting list':'given up')
  assert.equal(result.value,result.text==='waiting list'?'lista de espera':'desistiram')
 }
 assert.equal((await query('waiting')).alone,'esperando')
 assert.equal(await query('waiting',{en:'I was waiting. List the names.',pt:'Eu estava esperando. Liste os nomes.'}),null)
 assert.equal((await query('waiting',{en:'A waiting room.',pt:'Uma sala de espera.'})).value,'sala de espera')
 assert.equal(await reading.phraseGloss('list',line,'en','pt',line.en.indexOf('list'),()=>false),null)
 const pair={en:'A parking ticket.',pt:'Um multa de estacionamento.'}
 reading.lookupWord=async t=>t==='parking ticket'?'multa de estacionamento':'embarcar'
 assert.equal((await query('parking',pair)).value,'multa de estacionamento')
 assert.equal((await query('waiting',{en:'A waiting list.',pt:'Uma relação.'})).matched,false)
 console.log('Passed: isolated and compound glosses, offline, either word, punctuation, stale hover and new pairs')
}

{
 const saved=[],buttons={},labels=[]
 const stub=()=>{}
 const make=(tag,cls,text)=>({tag,textContent:text,append(...nodes){labels.push(...nodes.map(n=>n.textContent))},after:stub,replaceChildren:stub,classList:{add:stub},add:stub})
 Object.assign(reading,{wordLookup:null,wordSerial:0,initialized:true,sessionUID:'account',book:()=>({id:'book',page:2}),dictionaryTarget:()=>'pt',
  closeWordPopup(){reading.wordLookup=null},wordPopup:make('div'),document:{body:make('body')},make,
  button:(name,click)=>buttons[name]={click,setAttribute(k,v){if(k==='aria-label')this.label=v},prepend:stub},studyStatusPicker:()=>make('select'),wordLevels:()=>new Map(),Option:class{},positionWordPopup:stub,refreshWordHighlight:stub,refreshRecallCount:stub,addCard:(...args)=>saved.push(args)})
 reading.state.onlineTranslation=false
 vm.runInContext(piece('const ipaCore=','// Recall / Insights'),reading)
 const anchor={isConnected:true,getBoundingClientRect:stub,closest:stub,classList:{add:stub}}
 for(const pinned of [false,true]){
  reading.closeWordPopup()
  reading.showWord(anchor,'waiting',{en:'The waiting list.',pt:'A lista de espera.'},'en',pinned,4)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(reading.wordLookup.meaning,'lista de espera')
  assert.ok(buttons['Perguntar ao Charles'].label==='Perguntar ao Charles')
  buttons['Salvar palavra'].click()
  buttons['Salvar expressão'].click()
 }
 assert.deepEqual(saved.map(v=>v.slice(0,2)),[['waiting','esperando'],['waiting list','lista de espera'],['waiting','esperando'],['waiting list','lista de espera']])
 console.log('Passed: simulated hover and tap save the word and full expression separately')
}

{
 const env={DB:table,FIREBASE_PROJECT_ID:'test',FIREBASE_API_KEY:'fake',FIREBASE_APP_ID:'test'}
 const auth=ctx.accountFor
 try{
  const session=()=>ctx.index_default.fetch(new Request(origin+'/api/session?start=1'),env)
  ctx.accountFor=async()=>null
  assert.equal((await session()).status,401)
  ctx.accountFor=async()=>owner
  const response=await session()
  assert.match(response.headers.get('cache-control'),/no-store/)
  const launch=await response.json()
  const before=(await call('/api/library')).data
  assert.equal(launch.meta.hash,before.hash)
  assert.equal(launch.meta.revision,before.revision)
  assert.equal(await ctx.hashContent(launch.manifest),before.hash)
  const ids=JSON.parse(launch.manifest).settings
  assert.equal((await call('/api/parts?ids='+ids[0])).data.length,1)
  owner='newUser'
  assert.equal((await call('/api/parts?ids='+ids[0])).data.length,0)
  const empty=await (await session()).json()
  assert.equal(empty.meta.revision,0)
  assert.equal(empty.manifest,null)
  owner='owner'
  assert.equal((await call('/api/parts?ids=no')).status,400)
  assert.equal((await call('/api/parts?ids='+Array(6).fill(ids[0]).join(','))).status,400)
  const request=ctx.requestJSON,paths=[]
  const open=()=>ctx.cloudContent({...before,inlineIndex:launch.manifest})
  let initial
  try{
   ctx.requestJSON=async path=>{paths.push(path);return request(path)}
   initial=await open()
   assert(paths.some(p=>p.startsWith('/api/parts?')))
   assert(!paths.includes('/api/content?hash='+before.hash))
   ctx.requestJSON=async path=>{
    const reply=await request(path)
    if(path.startsWith('/api/parts?'))reply.data[0].body='{}'
    return reply
   }
   await assert.rejects(open(),/integridade/)
   ctx.requestJSON=async path=>path.startsWith('/api/parts?')?{data:[]}:request(path)
   assert.equal(JSON.stringify(await open()),JSON.stringify(initial))
  }finally{ctx.requestJSON=request}
  console.log('Passed: signed session bootstrap, batch ownership, byte integrity, limits and single-part fallback')
  const settings={...initial,size:30,leading:'open',measure:'narrow',face:'clean',theme:'dark'}
  const bundle=await ctx.prepareCloud({content:JSON.stringify(settings),revision:before.revision},true)
  assert(bundle.inline)
  const corrupted={...bundle,inline:{...bundle.inline,content:'{}'}}
  assert.equal((await save(before.revision,before.position,corrupted)).status,400)
  assert.equal((await call('/api/library')).data.revision,before.revision)
  const result=await save(before.revision,before.position,bundle)
  assert.equal(result.status,200)
  assert.equal((await ctx.cloudContent(result.data)).size,30)
  assert.deepEqual(result.data.position,before.position)
  assert.equal(JSON.stringify((await ctx.cloudContent(result.data)).books),JSON.stringify(initial.books))
  assert.equal((await save(before.revision,before.position,bundle)).data.revision,result.data.revision)
  const stale=await save(before.revision,before.position,{hash:before.hash})
  assert.equal(stale.status,409)
  console.log('Passed: atomic reader preferences, idempotent retries, contents and position unchanged across devices')
 }finally{ctx.accountFor=auth;owner='owner'}
}
{
 const ux=vm.createContext({})
 vm.runInContext(piece('function typePrefs','function applyAppearance')+piece('function syncPhase','function presentSync')+piece('function sameCapture','function queueSave'),ux)
 const pref=ux.typePrefs({size:99,face:'bad',measure:'wide',theme:'dark'})
 assert.equal(pref.size,38)
 assert.equal(pref.face,'classic')
 assert.equal(pref.measure,'wide')
 assert.equal(pref.theme,'dark')
 assert.equal(ux.typePrefs({size:1}).size,16)
 assert.equal(ux.typePrefs({}).size,23)
 for(const msg of ['Salvando na nuvem…','Aguardando confirmação da nuvem…','Enviando biblioteca para a nuvem…'])assert.equal(ux.syncPhase(msg),'pending')
 for(const msg of ['Sem conexão','com conflito','Falha ao carregar'])assert.equal(ux.syncPhase(msg),'attention')
 assert.equal(ux.syncPhase('Sincronizado'),'ok')
 ux.lastCapture=draft
 assert(ux.sameCapture(structuredClone(draft)))
 assert(!ux.sameCapture({...draft,position:{...draft.position,pages:{A:31,B:2}}}))
 assert(!ux.sameCapture({...draft,content:'{}'}))
 console.log('Passed: reading preference bounds, quiet normal sync, visible errors and exact position change detection')
}

{
 const current=(await call('/api/library')).data
 const req=ctx.requestJSON
 let downloads=0
 try{
  ctx.requestJSON=async (...args)=>{
   const r=await req(...args)
   if(args[0].startsWith('/api/parts?'))downloads+=r.data.length
   if(args[0].startsWith('/api/content?'))downloads++
   return r
  }
  const full=await ctx.cloudContent(current)
  const cold=downloads
  downloads=0
  const live=await ctx.cloudContent(current,true)
  assert(downloads<cold)
  assert.equal(JSON.stringify(full),JSON.stringify(live))
  downloads=0
  await ctx.cloudContent(current)
  assert.equal(downloads,cold)
 }finally{ctx.requestJSON=req}
 console.log('Passed: live refresh reuses verified fragments while cloud audits always fetch from origin')
}
{
 let saved=0
 const b={id:'A',page:12}
 const scroll=vm.createContext({appView:'reader',initialized:true,book:()=>b,continuousBook:null,document:{querySelector:()=>null,documentElement:{scrollTop:100}},state:{segment:'sentence'},lastSpotScroll:0,followScroll:()=>saved++,setTimeout,clearTimeout})
 vm.runInContext(piece('let spotTimer,',"window.addEventListener('pagehide',finishScroll)"),scroll)
 const move=()=>scroll.scrolled({target:scroll.document})
 move();move();scroll.finishScroll();scroll.finishScroll()
 assert.equal(saved,1)
 move();b.page=13;scroll.finishScroll()
 assert.equal(saved,1)
 move();scroll.state.segment='line';scroll.finishScroll()
 assert.equal(saved,1)
 scroll.appView='library';move();scroll.finishScroll()
 assert.equal(saved,1)
 console.log('Passed: immediate reader exit captures last scroll once, with no stale position after navigation')
}
{
 const ux=vm.createContext({book:()=>null,make:(tag,cls,text)=>({cls,text,children:[],append(...args){this.children.push(...args)}})})
 ux.button=(text,click,cls)=>({...ux.make('button',cls,text),click,classList:{toggle(){}}})
 vm.runInContext(piece('function displayBook','function bookCover')+piece('function firstCard','function recallHome'),ux)
 const sample=ux.firstCard().children[0].children[0]
 assert.equal(sample.children[0].children[1].text,'waiting list')
 assert.equal(sample.children[1].hidden,true)
 sample.click()
 assert.equal(sample.children[1].hidden,false)
 assert.equal(sample.children[1].children[1].text,'lista de espera')
 sample.click()
 assert.equal(sample.children[0].hidden,false)
 const book={title:'A Novel - Silva, Ana'}
 assert.equal(ux.displayBook(book).author,'Ana Silva')
 assert.equal(book.title,'A Novel - Silva, Ana')
 assert.equal(ux.displayBook({...book,author:'John'}).title,book.title)
 console.log('Passed: example card flips without an account write and title formatting preserves book metadata')
}

{
 const get=path=>ctx.index_default.fetch(new Request(origin+path),{})
 const vectors={}
 for(const asset of ['symbol','wordmark','icon']){
  const res=await get('/'+asset+'.svg?v=bird1')
  assert.equal(res.status,200)
  assert.match(res.headers.get('content-type'),/^image\/svg\+xml/)
  const svg=vectors[asset]=await res.text()
  assert.match(svg,/aria-label="FluentRead"/)
  assert.match(svg,/#FF652F/)
  assert.doesNotMatch(svg,/<(?:text|image|script|foreignObject)\b/)
 }
 assert(vectors.wordmark.includes(vectors.symbol.slice(vectors.symbol.indexOf('<path'),-6)))
 assert.match(vectors.icon,/prefers-color-scheme:dark/)
 assert.match(html,/class="fr-wordmark"[^>]+aria-label="FluentRead"/)
 assert.match(html,/href="\/icon.svg\?v=bird1"/)
 assert.match(html,/rel="apple-touch-icon" href="\/app-192.png\?v=bird1"/)
 for(const entry of manifest.icons){
  const pic=await get(entry.src)
  assert.equal(pic.status,200)
  assert.equal(pic.headers.get('content-type'),'image/png')
  const bytes=new DataView(await pic.arrayBuffer())
  assert.equal(bytes.getUint32(16),parseInt(entry.sizes))
  assert.equal(bytes.getUint32(20),parseInt(entry.sizes))
 }
 console.log('Passed: accessible standalone symbol, header, tab, dark mode variant and versioned app icons')
}

// Reader report and exact resume positions. No files, account or network required.
{
 const r=vm.createContext({setTimeout,clearTimeout,console})
 vm.runInContext(piece("const $=id=>document.getElementById(id), LANG=","const fresh=")+piece('const pages=b=>','const unitName=')+
  piece('const pdfLayouts=', 'function options(')+piece('function expressionBounds','function expressionPicker')+
  piece('const wordPattern=','function paintWords')+piece('const STATUS_LABELS=','function withStudyRating')+
  piece('function letters(','function setSpot(')+piece('function sentenceWindow(','function openSentenceSaver')+
  piece('const readingBands=','function readingCheck('),r)
 const input={id:'report',page:0,lang:'en',physical:[{paragraphs:['The waiting list. The waiting list. Waiting, list. A five-','room apartment.'],lines:['The waiting list. The waiting list. Waiting, list. A five-','room apartment.']}]}
 const before=JSON.stringify(input),idx=await r.indexReading(input)
 assert.equal(idx.phrases.get('waiting list'),2)
 assert.equal(idx.words.get('five-room').n,1)
 assert.equal(idx.words.has('five'),false)
 assert.equal(idx.band,null)
 assert.equal(await r.indexReading(input),idx)
 assert.equal(JSON.stringify(input),before)
 const uncalibrated=r.readingFit(idx,new Map(),null)
 assert.equal(uncalibrated.unknown,null);assert.equal(uncalibrated.percent,null)
 assert.equal(uncalibrated.expressions.length,1)
 const library={lexicon:{'en:waiting list':{status:'learned'},'pt:apple':{status:'unknown'}},recall:{cards:{
   one:{term:'Apple',language:'en',status:'learned'},two:{term:'pear',language:'en',status:'unknown'},
   three:{term:'orange',language:'en',status:'studying'},four:{term:'the',language:'en',status:'learned',deleted:true},
   five:{term:'other',language:'en',status:'learned',kind:'sentence'}}}}
 const levels2=r.wordLevels(library)
 assert.equal(r.readingFit(idx,levels2,'B2').expressions.length,0)
 assert(!levels2.has('en:the'));assert(!levels2.has('en:other'))
 const counted=await r.indexReading({rows:[{en:'Apple apple pear orange',pt:'Ignorar outras traduções.'}],lang:'en'})
 assert.equal(counted.words.size,3)
 const fit=r.readingFit(counted,levels2,null)
 assert.equal(fit.percent,63);assert.equal(fit.marked,1);assert.equal(fit.missing,1)
 assert.equal(r.readingFit(counted,new Map(),'A1').expressions.length,0)
 const words=await r.indexReading({blocks:[{paragraphs:['The unanticipated consequences of a waiting list. '.repeat(100)]}],lang:'en'})
 assert.ok(words.band)
 assert(r.readingFit(words,levels2,'A1').percent<r.readingFit(words,levels2,'C2').percent)
 const empty={id:'empty',lang:'fr',physical:[{lines:[],paragraphs:[]}]}
 const none=await r.indexReading(empty)
 assert.equal(none.tokens,0);assert.equal(none.band,null)
 assert.equal(r.readingDuration(empty,none,{},null,false),null)
 console.log('Passed: PDF compounds, phrase boundaries, blank pages, EPUB blocks, vocabulary overrides and weighted comprehension')
 for(const [lang,phrase] of Object.entries({en:'waiting list',pt:'de repente',fr:'liste d’attente',de:'auf einmal',es:'sin embargo',it:'di nuovo'})){
   const deck=r.readingQuiz(lang)
   assert.equal(deck.length,12)
   for(const q of deck){assert.equal(new Set(q.options).size,4);assert(q.options.includes(q.answer))}
   const localized=await r.indexReading({lang,rows:[{[lang]:phrase}]})
   assert.equal(localized.phrases.size,1)
 }
 assert.deepEqual([0,4,7,8,10,12].map(n=>r.quizBand(n)),['A1','A2','B1','B2','C1','C2'])
 const b={id:'time',page:1,lang:'en'},pos={page:1,offset:50}
 const wordsByPage={tokens:400,pageWords:[100,100,100,100],pageChars:[100,100,100,100]}
 const history={pages:{'["time",0]':true,'["time",1]':true,'["time",2]':true,'["other",2]':true},bookDays:{time:{today:180},other:{today:15}}}
 assert.equal(r.readingDuration(b,wordsByPage,history,pos,false).minutes,3)
 assert.equal(r.readingDuration(b,wordsByPage,history,pos,false).wpm,100)
 assert.equal(r.readingDuration(b,wordsByPage,history,pos,true).minutes,0)
 assert.equal(r.readingDuration(b,wordsByPage,null,pos,false).wpm,130)
 assert.equal(r.readingDuration(b,wordsByPage,null,pos,false).minutes,2)
 assert.equal(r.readingDuration(b,wordsByPage,null,{page:0,offset:100},false).minutes,3)
 const base={books:[],readingProfiles:{en:{band:'A2',updated:77}}}
 const device1={books:[],readingProfiles:{en:{band:'B1',updated:12}},showReadingReport:false}
 const device2={books:[],readingProfiles:{...base.readingProfiles,es:{band:'B2',updated:80}}}
 const sync=ctx.mergeLibraryContent(device1,device2,base)
 assert.equal(sync.readingProfiles.en.band,'B1');assert.equal(sync.readingProfiles.es.band,'B2')
 assert.equal(sync.showReadingReport,false)
 const liveBefore=(await call('/api/library')).data,prior=await ctx.cloudContent(liveBefore)
 const encoded=await ctx.prepareCloud({content:JSON.stringify({...prior,readingProfiles:sync.readingProfiles,showReadingReport:false}),revision:liveBefore.revision},true)
 const recorded=await save(liveBefore.revision,liveBefore.position,encoded)
 assert.equal(recorded.status,200)
 const out=await ctx.cloudContent((await call('/api/library')).data)
 assert.equal(JSON.stringify(prior.books),JSON.stringify(out.books))
 assert.deepEqual(recorded.data.position,liveBefore.position)
 assert.equal(out.readingProfiles.en.band,'B1');assert.equal(out.readingProfiles.es.band,'B2')
 assert.equal(out.showReadingReport,false)
 console.log('Passed: six language tests, assessment sync over two devices, archive round trip and reading pace')
 const orig='A five-room apartment, then a five-room apartment.'
 const page=[{en:orig}],target=orig.lastIndexOf('five-room')
 reading.state.segment='paragraph'
 const anchor=reading.spotFor(b,page,0,target+5)
 assert.equal(anchor.start,target)
 assert.equal(reading.spotLocation(b,page,anchor).start,target)
 reading.state.segment='line'
 const lines=[{en:'A five-room apartment,'},{en:'then a   five-room apartment.'}]
 const moved=reading.spotLocation(b,lines,anchor)
 assert.equal(moved.row,1);assert.equal(moved.start,lines[1].en.indexOf('five-room'))
 assert.equal(reading.spotLocation(b,lines,{...anchor,page:8}),null)
 const persisted=ctx.mergeLibraryPositions({pages:{time:1},changed:{time:111},spots:{time:anchor}},{pages:{time:1},changed:{time:42}},null,[b])
 assert.equal(persisted.spots.time.start,target)
 console.log('Passed: exact selected word through compounds, repeated phrases, whitespace changes, page changes and sync')
}
{
 const b={id:'A',title:'A short novel',author:'A. Writer',rows:[{en:'She was on a waiting list. '.repeat(24)}],lang:'en',page:0}
 const controls={},saves=[]
 let dom
 const make=(tag,cls,text)=>({
   tag,cls,textContent:text,children:[],options:[],isConnected:true,
   append(...els){this.children.push(...els)},add(opt){this.options.push(opt)},
   setAttribute(){},focus(){},addEventListener(){},
   replaceChildren(...els){this.children=els}
 })
 const $=id=>controls[id]??=make('button',id)
 const button=(title,onclick,cls)=>Object.assign(make('button',cls,title),{onclick})
 const all=el=>[el,...el.children.flatMap(all)]
 const get=cls=>all(dom).find(x=>x.cls===cls)
 const studyDialog={open:false,contains:el=>all(dom).includes(el),close(){this.open=false},addEventListener(){}}
 const options={
   book:()=>b,sessionUID:'one',initialized:true,appView:'library',spots:{},setTimeout,console,make,button,$,
   Option:class{constructor(text,value){Object.assign(this,{text,value})}},
   bookCover:()=>make('img'),glyph:()=>make('svg'),displayBook:x=>x,PAGE:4,LANG:{en:'Inglês'},studyDialog,
   pages:()=>1,state:{books:[b],active:b.id,segment:'paragraph'},shelfMeta:()=>({}),setShelfMeta(){},
   queueSave(){saves.push(true)},setAppView:view=>options.appView=view,notice(){},resetTranslationRetry(){},
   finishScroll(){},rememberPlaybackWord(){},save(){},scheduleTranslation(){},
   showStudy(title,el){dom=el;studyDialog.open=true}
 }
 const ui=vm.createContext(options)
 vm.runInContext(piece('function letters(','function setSpot(')+piece('function expressionBounds','function expressionPicker')+
   piece('const wordPattern=','function paintWords')+piece('function openShelfBook(', 'function shelfProgress(')+
   piece('const readingBands=','void initializeLogin();'),ui)
 ui.openShelfBook('A');await new Promise(r=>setTimeout(r,25))
 assert(get('fr-report'));assert.equal(saves.length,0)
 assert.equal(get('fr-meter').children[0].children[1].textContent,'—')
 const select=()=>all(dom).find(x=>x.tag==='select')
 select().value='B2';select().onchange()
 assert.equal(saves.length,1);assert.equal(select().value,'B2')
 assert.match(get('fr-meter').children[0].children[1].textContent,/\d+%/)
 get('fr-calibrate').children[1].onclick()
 assert(get('fr-check'))
 for(let i=0;i<12;i++)get('fr-skip').onclick()
 assert.equal(saves.length,2);assert.equal(select().value,'A1')
 get('fr-calibrate').children[1].onclick()
 get('fr-skip').onclick();get('fr-link').onclick();get('fr-link').onclick()
 assert.equal(saves.length,2);assert.equal(select().value,'A1')
 const toggle=get('fr-actions').children[0].children[0];toggle.checked=false;toggle.onchange()
 get('fr-actions').children[1].onclick()
 assert.equal(studyDialog.open,false)
 ui.appView='library';ui.openShelfBook(b.id);assert(!studyDialog.open)
 await controls.readingReport.onclick();assert(studyDialog.open)
 const old=select();ui.sessionUID='two';old.value='C1';old.onchange()
 assert.equal(options.state.readingProfiles.en.band,'A1');assert.equal(saves.length,3)
 const audio=vm.createContext({book:()=>b,playback:'native',lastBoundary:12,activeSpeechKey:JSON.stringify(['A',0,'paragraph',2,'en']),state:{segment:'paragraph'},setSpot:(...args)=>saves.push(args)})
 vm.runInContext(piece('function rememberPlaybackWord()', "$('speechStop').onclick="),audio)
 audio.rememberPlaybackWord();assert.deepEqual(saves.pop(),[2,12,true])
 audio.playback='neural';audio.rememberPlaybackWord()
 audio.playback='native';audio.activeSpeechKey=JSON.stringify(['A',0,'paragraph',2,'pt']);audio.rememberPlaybackWord()
 assert.equal(saves.length,3)
 console.log('Passed: report opens with book, manual level, quiz, cancellation, persistence, opt-out, session isolation and speech boundaries')
}

// Cross-feature behavior. All stores and audio buffers are isolated from production.
{
 const r=vm.createContext({setTimeout,clearTimeout,console,crypto,state:{books:[]},activeSpeechKey:null,speechOffset:0})
 vm.runInContext(piece('const $=id=>document.getElementById(id), LANG=','const fresh=')+
   piece('const pages=b=>','const unitName=')+piece('const pdfLayouts=','function options(')+
   piece('function expressionBounds','function expressionPicker')+piece('const wordPattern=','function paintWords')+
   piece('const STATUS_LABELS=','function studyStatusPicker')+piece('function letters(','function setSpot(')+
   piece('function translatedWordRange','function clearTranslatedHighlights')+piece('function nextReview','const allRecallCards')+
   piece('const readingBands=','function readingCheck(')+piece('const phraseTries=','async function prepareReading')+
   piece('let selectingNote=', 'function originalTokens')+piece('function swipePage','function mountGestures')+
   piece('function dialogueParts','let cueTimer=')+piece('function sceneTone','function stopNeural')+
   piece('function englishChapter','async function speak(')+piece('let recoveryInfo=', '// The text index belongs')+
   piece('function joinSentenceTitles','function splitText')+piece('function splitText','function xml')+
   piece('function sentenceWindows','function openSentenceSaver'),r)
 for(const lang of ['en','pt','it','fr','es','de']){
  const pool=r.levelPool(lang);assert.equal(pool.length,24)
  for(const ok of [true,false]){
   const a=[],deck=[]
   for(let i=0;i<12;i++){
    const q=r.adaptiveQuestion(pool,a,deck)
    assert(!deck.includes(q));assert(q.options.includes(q.answer));assert.equal(new Set(q.options).size,4)
    if(i===1)assert.equal(q.level,ok?3:1)
    a.push({ok,level:q.level});deck.push(q)
   }
   assert.equal(r.adaptiveBand(a),ok?'C2':'A1')
  }
 }
 const normal='He stood in front of the waiting list. His book was full of light.'
 assert.equal(r.phraseOptions(normal,normal.indexOf('front'),'en')[0].key,'in front of')
 assert.equal(r.phraseOptions('De repente',3,'pt')[0].key,'de repente')
 assert.equal(r.phraseOptions('La liste d’attente',3,'fr')[0].key,"liste d'attente")
 assert.equal(r.phraseOptions('She had, been here.',4,'en').some(x=>x.key==='had been'),false)
 const block='The waiting list was in the living room. Amelia explained the extraordinary arrangement. A beautifully decorated staircase unfolded. '
 const b={id:'novel',title:'Novel',page:0,blocks:[{paragraphs:[block.repeat(16)]}],lang:'en',rows:[]}
 const stats=await r.indexReading(b),levels=new Map([['en:beautifully',{status:'learned'}],['en:extraordinary',{status:'unknown'}]])
 const plan=r.prepPool(b,stats,levels,'B1',null,[],'pt')
 assert(plan.selected.some(x=>x.term==='waiting list'&&x.meaning==='lista de espera'))
 assert(plan.selected.some(x=>x.term==='extraordinary'))
 assert(!plan.selected.some(x=>['beautifully','amelia'].includes(x.term)))
 assert(plan.selected.length<=9&&plan.after>plan.initial)
 const recall={cards:{},reviews:{}};r.studyData=()=>recall;r.state.recall=recall
 const word=plan.selected.find(x=>x.term==='waiting list')
 assert.equal(r.ratePreview(b,word,'pt','lista de espera',2,1,1400),10)
 assert.equal(r.ratePreview(b,word,'pt','lista de espera',2,1,1500),null)
 const card=Object.values(recall.cards)[0]
 assert.equal(card.context,'');assert.equal(card.bookId,b.id);assert(card.due>1400&&card.prepared)
 assert.equal(Object.keys(recall.reviews).length,1)
 assert.equal(r.readingRun({insights:{days:{'2026-12-28':40,'2026-12-29':50,'2026-12-30':10,'2026-12-31':1}}},new Date(2027,0,1,12)).current,4)
 console.log('Passed: adaptive branching across six languages, multilingual phrases, prep selection, FSRS, XP, deduplication and streaks')
 const rows=[{en:'The waiting list'},{en:'was in the living room.'}]
 const m=r.noteRanges(b,rows)
 const note=r.noteSelection(b,rows,m[6],m[1]);assert.equal(note.quote,'waiting list was in the living')
 const updated=r.noteRanges(b,[{en:'The   waiting list was in the living room.'}])
 assert.equal(updated[6].end,note.end);assert.equal(updated[1].start,note.start)
 const v1={id:'n',note:'a',updated:1},v2={...v1,note:'b',updated:2},v3={...v1,note:'c',updated:3}
 const lib=map=>({books:[{...b,annotations:map}]})
 const merged=ctx.mergeLibraryContent(lib({n:v2}),lib({n:v3,m:{...v1,id:'m'}}),lib({n:v1}))
 assert.deepEqual(Object.values(merged.books[0].annotations).map(x=>x.note).sort(),['a','b','c'])
 const tombstone={id:'n',deleted:true,updated:50}
 assert(ctx.mergeLibraryContent(lib({n:tombstone}),lib({n:v1}),lib({n:v1})).books[0].annotations.n.deleted)
 const pos={pages:{novel:0},active:'novel',spots:{novel:{page:0,offset:note.start}}}
 const payload=lib({n:{...note,...v1}})
 const prepared=await ctx.prepareCloud({content:JSON.stringify(payload),position:pos,revision:0})
 const restored=await ctx.cloudContent({...prepared,inlineIndex:prepared.content})
 assert.equal(restored.books[0].annotations.n.quote,note.quote)
 assert.equal(r.swipePage({x:280,y:80},{x:50,y:102},250),'next')
 assert.equal(r.swipePage({x:50,y:80},{x:210,y:100},250),'prev')
 assert.equal(r.swipePage({x:280,y:80},{x:100,y:310},250),null)
 assert.equal(r.swipePage({x:280,y:80},{x:120,y:81},1500),null)
 console.log('Passed: reverse selection, annotation anchors across layouts, conflict copies, deletion, note round trip and swipe direction')
 const mixed='“Get out!” she shouted. “Wait,” he said.'
 const parts=r.dialogueParts(mixed,0,mixed.length)
 assert.deepEqual(Array.from(parts.parts,x=>x.dialogue),[true,false,true,false])
 for(const w of parts.parts)assert.equal(mixed.slice(w.start,w.end),w.sentence)
 const segments=r.audioParts(mixed)
 assert(segments[0].dialogue);assert.equal(segments[0].tone.label,'Raiva')
 assert.equal(r.speakerVoice('af_heart',true),'am_michael')
 r.state.characterVoices=false;assert.equal(r.speakerVoice('af_heart',true),'af_heart')
 assert.equal(r.sceneTone(r.performanceCues('Ela sussurrou no escuro.','pt')).label,'Suspense')
 assert.equal(r.sceneTone(r.performanceCues('Estou com medo.','pt')).label,'Medo')
 const longText='Chapter 1. '+'An extraordinary staircase. '.repeat(30)
 const segments2=r.audioParts(longText)
 assert(segments2[0].chunk.includes('Chapter one'))
 assert(segments2.every((q,i)=>q.end>q.start&&(!i||q.start>=segments2[i-1].end)))
 const t='Chapter 1. The waiting list.',wordAt=r.alignment(t,11,t.length)
 assert.equal(wordAt(0),11);assert.equal(wordAt(1),t.indexOf('list'))
 console.log('Passed: dialogue vs narration, voices and opt-out, Portuguese mood cues, chunk boundaries, chapter numbers and estimated word timing')
 const source={id:'q'},original={pages:{q:0},spots:{q:{page:0,offset:0}}}
 const history=[{position:{pages:{q:9},spots:{q:{page:9,offset:44}}}}]
 const repair=v=>r.repairReadingPosition([source],v,history,()=>11)
 assert.equal(repair(original).result.pages.q,0)
 assert.equal(repair({pages:{q:99}}).result.pages.q,9)
 assert.equal(repair({pages:{}}).result.spots.q.offset,44)
 assert.equal(repair({pages:{},spots:{q:{page:4,offset:15}}}).result.pages.q,4)
 assert.equal(r.repairReadingPosition([source],{pages:{}},[],()=>10).missing,1)
 const initial=(await call('/api/library')).data
 assert.equal((await save(initial.revision,{...initial.position,pages:{}},{hash:initial.hash})).status,422)
 assert.equal((await call('/api/library')).data.revision,initial.revision)
 const translate={lang:'en',blocks:[],cache:{}}
 const rows2=[{en:'One'},{en:'One'},{en:'Two'},{en:'Three'},{en:'Four'}]
 let concurrent=0,peak=0,changes=0
 Object.assign(r,{onlineAllowed:()=>true,navigator:{},pageRows:()=>rows2,translationEngine:async()=>({translate:async value=>{
   concurrent++;peak=Math.max(peak,concurrent);await new Promise(r=>setTimeout(r,1));concurrent--;return value+'!'
 }})})
 await r.fillPage(translate,0,['pt'],()=>true,false,()=>changes++)
 assert.equal(changes,4);assert.equal(peak,2)
 assert.equal(r.groupTranslation(rows2,translate,['pt']).length,0)
 const stale={lang:'en',blocks:[],cache:{}};let active=true
 r.translationEngine=async()=>({translate:async value=>{active=false;return value}})
 await r.fillPage(stale,0,['pt'],()=>active,false,()=>assert.fail('stale translation'))
 assert.equal(Object.keys(stale.cache).length,0)
 console.log('Passed: recovery only for invalid pages, server rejects missing positions, bounded parallel translation, cancellation and deduplication')
}
{
 // Exercise preparation through the actual controls, not just the ranking.
 const b={id:'plan',lang:'en',title:'Fixture',page:0,rows:[{en:'The waiting list.'}]}
 let node,screen,refresh,saved=0
 const make=(tag,cls,text)=>({tag,cls,text,children:[],setAttribute(){},classList:{add(){}},focus(){},
   append(...x){this.children.push(...x)},replaceChildren(...x){this.children=x},contains(child){return this===child||this.children.some(c=>c?.contains?.(child))}})
 const button=(name,onclick,cls)=>Object.assign(make('button',cls,name),{onclick})
 const dialog={open:false,contains:x=>node.contains(x),addEventListener(){},close(){this.open=false}}
 const state={books:[b],recall:{cards:{},reviews:{}},t1:'pt',readingProfiles:{en:{band:'B1'}}}
 const r=vm.createContext({state,initialized:true,sessionUID:'owner',spots:{},setTimeout,clearTimeout,setInterval:cb=>refresh=cb,clearInterval(){},crypto,make,button,studyDialog:dialog,stopSpeech(){},
   queueSave(){saved++},studyData:()=>state.recall,displayBook:x=>x,paintWords(){},refreshRecallCount(){},recallHome(){},
   showStudy(name,el){screen=name;node=el;dialog.open=true}})
 vm.runInContext(piece('const $=id=>document.getElementById(id), LANG=','const fresh=')+piece('const pages=b=>','const unitName=')+
   piece('const phraseTries=','async function libraryGuide(')+piece('const readingBands=','function readingCheck(')+
   piece('function letters(','function setSpot(')+piece('function expressionBounds','function expressionPicker')+
   piece('const wordPattern=','function paintWords')+piece('const STATUS_LABELS=','function studyStatusPicker')+
   piece('function translatedWordRange','function clearTranslatedHighlights')+piece('function nextReview','function refreshRecallCount'),r)
 await r.prepareReading(b.id)
 const flatten=x=>[x,...x.children.flatMap(flatten)]
 const find=t=>flatten(node).find(x=>x.cls===t||x.text===t)
 assert.equal(screen,'Antes de ler');assert.equal(saved,0)
 find('Começar · 3 minutos').onclick()
 assert(find('waiting list'));assert(!find('The waiting list.'));assert.equal(saved,0)
 await find('flashcard').onclick()
 assert(flatten(node).some(x=>x.value==='lista de espera'));assert(!find('Bom').disabled)
 find('Bom').onclick()
 assert.equal(saved,1);assert.equal(Object.keys(state.recall.cards).length,1)
 assert(find('Ir para a leitura'))
 console.log('Passed: pre-reading dialog, no story excerpt, no implicit save, flip, grade, FSRS card and final summary')
}

{
  // Exercise both sides, with actual SQL, a deterministic translation provider
  // and NO active client during scheduled events. Never send a real book.
  const prev=owner
  owner='worker-test-reader'
  const tq='/api/translations',cfg={onlineTranslation:true,onlineTranslationScope:'book',mode:2,t1:'pt',t2:'it',segment:'paragraph'}
  const example={id:'mock-book',lang:'en',cache:{'["pt","Already known."]':'Já conhecida.'},rows:[],physical:[
    {lines:['Already known.'],paragraphs:['Already known.']},
    {lines:['A five-','room apartment.'],paragraphs:['A five-','room apartment.']},
    {lines:['Blue moon.'],paragraphs:['Blue moon.']},
    {lines:['Next sentence.'],paragraphs:['Next sentence.']}]}
  const other={id:'mock-2',lang:'en',rows:[{en:'A small house.'}]}
  let version=0
  async function writePolicy(delta={},books=[example,other]){
    const content=JSON.stringify({...cfg,...delta,books})
    const pos={active:'mock-2',pages:Object.fromEntries(books.map(b=>[b.id,b===example?1:0]))}
    const r=await save(version,pos,await ctx.prepareCloud({revision:version,content,position:pos}))
    assert.equal(r.status,200);version=r.data.revision
  }
  ctx.requestJSON=async(...args)=>{const r=await call(...args);assert.equal(r.status,200);return r}
  vm.runInContext('knownParts.clear();payloadHashes.clear()',ctx)
  await writePolicy()
  const putQ=body=>call(tq,{method:'PUT',body:JSON.stringify(body)})
  const makeClient=()=>{
    const books=structuredClone([example,other]);books[0].page=1;books[1].page=0
    const env={crypto,URL,TextEncoder,TextDecoder,console,PAGE:4,sessionUID:owner,initialized:true,conflict:false,
      navigator:{onLine:true},state:{...cfg,books},committed:{revision:version},offlineSession:false,book:()=>books[1],
      appView:'library',LANG:{en:'Inglês',pt:'Português',it:'Italiano',es:'Espanhol',fr:'Francês',de:'Alemão'},
      activeSpeechKey:null,$:()=>null,document:{querySelectorAll:()=>[env.audit]},audit:{dataset:{auditBook:example.id}},onlineAllowed:()=>env.state.onlineTranslation===true,
      setTimeout,clearTimeout,cloudBookIds:new Set(books.map(b=>b.id)),
      requestJSON:async(...args)=>{const r=await call(...args);return {...r,conflict:r.status===409}}}
    vm.createContext(env)
    vm.runInContext(piece('const pages=b=>','const unitName=')+piece('function pageRows','function options(')+
      piece('function pageTranslated','function showBookTranslationProgress')+
      piece('async function hashContent','function mergeRecallData')+
      piece('const queuePlans=',"function setAppView"),env)
    return env
  }
  const firstClient=makeClient()
  const originalBook=JSON.stringify(firstClient.state.books)
  await firstClient.refreshQueue()
  const listQ=async()=>(await call(tq)).data.jobs
  const jobs=await listQ()
  assert.equal(jobs.length,2)
  assert.equal(firstClient.queuedBook(firstClient.state.books[0]),true)
  assert.match(firstClient.audit.textContent,/fila do servidor|Fila salva/)
  assert.ok(jobs.every(j=>j.cursor===0))
  assert.equal((await putQ({op:'add',chunks:[{ref:'a'.repeat(64),book:'wrong',src:'en',dst:'pt',layout:'paragraph',text:['Oops']}]})).status,409)
  assert.equal((await ctx.api(new Request(origin+tq,{method:'PUT',headers:{Origin:'https://invalid.example'}}),{DB:table,APP_ORIGIN:origin},owner)).status,403)
  await firstClient.refreshQueue()
  assert.equal((await listQ()).length,2)
  const before=await call('/api/library')
  const calls=[]
  const provider=async url=>{
    const u=new URL(url);assert.equal(u.origin,'https://translate.googleapis.com')
    const value=u.searchParams.get('q');calls.push(value)
    if(value==='The book is on the table.')return Response.json([[['O livro está na mesa.']]])
    return Response.json([[['PT '+value.replaceAll('\n','\nPT ')]]])
  }
  Object.assign(ctx,{URLSearchParams,AbortSignal,fetch:provider})
  const tick=()=>ctx.index_default.scheduled({cron:'* * * * *'},{RF_LIBRARY_DB:table})
  await tick();await tick()
  assert.ok((await listQ()).every(j=>j.due===-1))
  const health=await ctx.index_default.fetch(new Request(origin+'/health/translation'),{RF_LIBRARY_DB:table,FIREBASE_API_KEY:'test'})
  assert.deepEqual(await health.json(),{scheduled:true,sample:true,google:200,cloud:false})
  assert.equal(calls.filter(s=>s==='The book is on the table.').length,1)
  assert.ok(calls.join(' ').includes('An apartment with five rooms.'))
  assert.ok(!calls.join(' ').includes('Already known.'))
  const mobile=makeClient()
  await mobile.refreshQueue()
  assert.equal(JSON.stringify(mobile.state.books),originalBook)
  assert.equal(mobile.pageRows(mobile.state.books[0],1)[0].pt,'PT An apartment with five rooms.')
  assert.equal(mobile.pageRows(mobile.state.books[0],0)[0].pt,'Já conhecida.')
  assert.equal(mobile.pageRows(mobile.state.books[1],0)[0].pt,'PT A small house.')
  assert.equal(mobile.shelfTranslation(mobile.state.books[0]).pct,100)

  // Materialize server data only into the encrypted copy. The book in the reader
  // must stay unchanged and the restore must preserve existing manual edits.
  vm.runInContext(piece('async function copyServerAnswers','async function collectBackup'),mobile)
  mobile.account=owner
  const library={books:structuredClone([example,other])}
  const written=await mobile.copyServerAnswers(library,()=>{})
  assert.equal(written,4)
  assert.equal(library.books[0].cache['["pt","A five-room apartment."]'],'PT An apartment with five rooms.')
  assert.equal(library.books[1].rows[0].pt,'PT A small house.')
  const now={books:structuredClone([example,other])}
  now.books[1].rows[0].pt='Texto revisado'
  mobile.mergeSavedGlosses(now,library)
  assert.equal(now.books[1].rows[0].pt,'Texto revisado')
  assert.equal(now.books[0].cache['["pt","Blue moon."]'],'PT Blue moon.')
  assert.equal(JSON.stringify(mobile.state.books),originalBook)
  console.log('Passed: server translations included in archive for both layouts, original annotations and local edits retained')

  // Read what was already completed, even if the reader uses another layout.
  const otherMode=makeClient()
  otherMode.state.segment='line'
  otherMode.state.onlineTranslation=false
  const allJobs=await listQ()
  await otherMode.refreshQueue()
  assert.equal(otherMode.pageRows(otherMode.state.books[0],2)[0].pt,'PT Blue moon.')
  assert.equal((await listQ()).length,allJobs.length)
  let extraReads=0
  const savedRequest=otherMode.requestJSON
  otherMode.requestJSON=async(path,opts)=>{
     if(opts?.body&&JSON.parse(opts.body).op==='read')extraReads++
     return savedRequest(path,opts)
  }
  await otherMode.refreshQueue()
  assert.equal(extraReads,0)
  const fromRow=allJobs.find(j=>j.book===example.id)
  const full=(await putQ({op:'read',ids:[fromRow.ref]})).data.chunks[0]
  const tail=(await putQ({op:'read',ids:[fromRow.ref],after:[2]})).data.chunks[0]
  assert.equal(tail.start,2)
  assert.deepEqual(tail.answers,full.answers.slice(2))
  const downloadClient=makeClient()
  let firstRequests=0
  downloadClient.requestJSON=async(path,opts)=>{if(!opts)firstRequests++;return savedRequest(path,opts)}
  const dlBook=downloadClient.state.books[0]
  await Promise.all([downloadClient.loadSavedRows(dlBook,null,()=>true),downloadClient.loadSavedRows(dlBook,null,()=>true)])
  assert.equal(firstRequests,1)
  assert.equal(downloadClient.pageRows(dlBook,2)[0].pt,'PT Blue moon.')
  assert.equal(JSON.stringify(downloadClient.state.books),originalBook)
  console.log('Passed: coalesced reader hydration, previous layouts, deltas and immutable original')
  {
    // Use the application's snapshot code with the same structured clone boundary as IndexedDB.
    const check=makeClient()
    vm.runInContext(piece('let deviceToken=', 'async function readOfflineSnapshot'),check)
    check.account=owner
    check.MapType=vm.runInContext('Map',check)
    const copyPosition={active:example.id,pages:{[example.id]:1,[other.id]:0}}
    const snapshot={position:copyPosition,content:originalBook}
    check.readDeviceChoice(null)
    assert.equal(await check.storeOfflineSnapshot({revision:1},snapshot),true)
    await check.loadSavedRows(check.state.books[0],allJobs,()=>true)
    const download=check.devicePayload({hash:'hash',revision:2},snapshot,'offline-id')
    assert.equal(download.rows[0][1].texts.get('Blue moon.').pt,'PT Blue moon.')
    const clone=structuredClone(download)
    // A VM context has a distinct Map constructor.
    for(const [,v] of clone.rows)v.texts=new check.MapType(v.texts)
    const replacement=structuredClone(example)
    check.account='other'
    check.readDeviceChoice(clone);check.attachDownloadedBook(replacement)
    assert.equal(check.pageRows(replacement,2)[0].pt,undefined)
    check.account=owner
    check.readDeviceChoice(clone);check.attachDownloadedBook(replacement)
    assert.equal(check.pageRows(replacement,2)[0].pt,'PT Blue moon.')
    replacement.cache['["pt","Blue moon."]']='Edição manual'
    assert.equal(check.pageRows(replacement,2)[0].pt,'Edição manual')
    const fresh={...clone,rows:[]}
    assert.equal(check.combineDeviceRows(fresh,clone).rows.length,1)
    assert.equal(check.combineDeviceRows({...fresh,position:{pages:{}}},clone).rows.length,0)
    assert.equal(check.combineDeviceRows({...fresh,token:'other'},clone).rows.length,0)
    const values=new Map()
    check.repository={transaction(storeName,mode){
      assert.equal(storeName,'snapshots')
      const tx={objectStore:()=>({
        get(key){
          const q={result:values.get(key)}
          queueMicrotask(()=>{q.onsuccess();tx.oncomplete()})
          return q
        },
        put(row){values.set(row.key,structuredClone(row))},delete(key){values.delete(key)}
      })}
      return tx
    }}
    assert.ok(await check.commitDeviceCopy(download,''))
    assert.equal(await check.commitDeviceCopy({...download,metadata:{revision:1}},download.token),null)
    assert.equal(values.get(owner).metadata.revision,2)
    assert.equal(await check.commitDeviceCopy(null,download.token),true)
    assert.equal(await check.commitDeviceCopy(download,download.token),null)
    assert.equal(values.size,0)
    console.log('Passed: opt-in offline books, account separation, incremental downloads, removal, no rollback or automatic re-enable')
  }
  const num=calls.length;await tick();assert.equal(calls.length,num)
  assert.deepEqual(before,await call('/api/library'))
  owner='unrelated-user'
  assert.equal((await listQ()).length,0)
  assert.equal((await putQ({op:'read',ids:jobs.map(j=>j.ref)})).data.chunks.length,0)
  owner='worker-test-reader'
  console.log('Passed: saved account consent, automatic queue, PDF repair, closed reader, second device, independent progress and cache isolation')

  const job=(tag,text)=>({ref:tag.repeat(64),book:example.id,src:'en',dst:'pt',layout:'paragraph',text})
  const add=chunk=>putQ({op:'add',chunks:[chunk]})
  const results=async ref=>(await putQ({op:'read',ids:[ref]})).data.chunks[0]
  const blocked=job('1',['Secret'])
  await add(blocked)
  await writePolicy({onlineTranslation:false})
  await tick()
  assert.equal(calls.length,num)
  assert.equal((await results(blocked.ref)).due,-2)
  assert.equal((await add(blocked)).status,409)
  await writePolicy({onlineTranslationScope:'old'})
  assert.equal((await add(blocked)).status,409)
  await writePolicy({segment:'line'})
  assert.equal((await add(blocked)).status,409)
  await writePolicy()
  await add(blocked)
  let delayed,enter
  const waiting=new Promise(r=>{enter=r})
  ctx.fetch=async url=>{enter();await new Promise(r=>{delayed=r});return provider(url)}
  const task=tick();await waiting;await tick();delayed();await task
  assert.equal(calls.length,num+1)
  assert.equal((await results(blocked.ref)).due,-1)
  const lines=job('2',['First item.','Second item.'])
  await add(lines)
  ctx.fetch=async url=>new URL(url).searchParams.get('q').includes('\n')?Response.json([[['Combined incorrectly']]]):provider(url)
  await tick()
  assert.deepEqual((await results(lines.ref)).answers,['PT First item.','PT Second item.'])
  const slow=job('3',['A'.repeat(1200),'Another sentence'])
  await add(slow)
  let attempted=0
  ctx.fetch=async url=>++attempted===2?new Response('',{status:429}):provider(url)
  await tick()
  const paused=await results(slow.ref)
  assert.equal(paused.failures,1);assert.ok(paused.due>Date.now());assert.equal(paused.cursor,0)
  await tick();assert.equal(attempted,2)
  db.exec('UPDATE rf_translation_clock SET resume=0; UPDATE rf_translation SET due=0 WHERE failures>0')
  ctx.fetch=provider;await tick()
  const ok=await results(slow.ref)
  assert.equal(ok.answers[0],'PT '+'A'.repeat(1150)+' PT '+'A'.repeat(50))
  assert.equal(ok.answers[1],'PT Another sentence')
  assert.equal(ok.due,-1)
  const service=job('5',['Short passage.','Two sentences.'])
  const aiCalls=[]
  const AI={run:async(model,data)=>{
    assert.equal(model,'@cf/meta/m2m100-1.2b')
    assert.equal(data.source_lang,'en')
    assert.equal(data.target_lang,'pt')
    aiCalls.push(data.text)
    return {translated_text:'Translated '+data.text}
  }}
  const withAI=()=>ctx.index_default.scheduled({cron:'* * * * *'},{RF_LIBRARY_DB:table,AI})
  ctx.fetch=async()=>new Response('',{status:429})
  await add(service);await withAI()
  assert.deepEqual(aiCalls.slice(0,2),service.text)
  assert.deepEqual((await results(service.ref)).answers,['Translated Short passage.','Translated Two sentences.'])
  const budget=job('6',['Tomorrow.'])
  await add(budget)
  db.exec('UPDATE rf_translation_clock SET resume=250000 WHERE id>=100000')
  await withAI()
  assert.equal(aiCalls.length,2+6)
  assert.equal((await results(budget.ref)).cursor,0)
  assert.ok((await results(budget.ref)).due>Date.now())
  db.exec('UPDATE rf_translation_clock SET resume=0 WHERE id IN (1,7) OR id>=100000; UPDATE rf_translation SET due=0 WHERE failures>0')
  ctx.fetch=provider;await tick()
  assert.equal((await results(budget.ref)).due,-1)
  console.log('Passed: on-platform fallback for an unavailable provider, account-wide budget and resume after reset')
  await writePolicy({onlineTranslation:false,translationHosts:{[example.id]:true}})
  const hostTask=job('7',['Private text.'])
  const priorN=calls.length
  assert.equal((await add(hostTask)).status,200)
  assert.equal((await add({...job('8',['Blocked']),book:other.id})).status,409)
  await tick()
  assert.equal(calls.length,priorN)
  assert.equal((await results(hostTask.ref)).cursor,0)
  db.exec("UPDATE rf_translation SET due=0 WHERE ref='"+hostTask.ref+"'")
  await withAI()
  assert.equal(calls.length,priorN)
  assert.equal((await results(hostTask.ref)).due,-1)
  const front=async book=>ctx.api(new Request(origin+tq,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({...hostTask,book,op:'front',text:'Current.'})}),{DB:table,AI,APP_ORIGIN:origin},owner)
  assert.equal((await front(other.id)).status,409)
  const first=await front(example.id)
  assert.equal(first.status,200)
  assert.equal((await first.json()).answer,'Translated Current.')

  // A foreground request must survive a reload, a job for that same text, a
  // layout switch and a depleted budget without invoking the provider again.
  const requested=aiCalls.length
  const again=await front(example.id)
  assert.equal((await again.json()).answer,'Translated Current.')
  assert.equal(aiCalls.length,requested)
  const same=job('9',['Current.','Private text.'])
  await add(same)
  await withAI()
  assert.equal((await results(same.ref)).due,-1)
  assert.equal(aiCalls.length,requested)
  assert.deepEqual((await results(same.ref)).answers,['Translated Current.','Translated Private text.'])
  const once=(text,service=AI,book=example.id,who=owner)=>ctx.translatedOnce(table,service,who,book,'en','pt',text)
  assert.equal(await once(' Current. ',null),'Translated Current.')
  const n=aiCalls.length
  await once('Current.',AI,other.id)
  await once('Current.',AI,example.id,'another-account')
  await once('Changed.')
  assert.equal(aiCalls.length,n+3)
  assert.equal(await ctx.translatedOnce(table,{run:async()=>({translated_text:'Cambiato'})},owner,example.id,'en','it','Changed.'),'Cambiato')
  let unlock,started
  const gate=new Promise(r=>{started=r})
  const racer=once('In flight.',{run:async()=>{started();return new Promise(r=>{unlock=r})}})
  await gate
  await assert.rejects(once('In flight.'),error=>error.pending===true)
  unlock({translated_text:'Em andamento.'})
  assert.equal(await racer,'Em andamento.')
  assert.equal(await once('In flight.'),'Em andamento.')
  assert.equal(aiCalls.length,n+3)
  await assert.rejects(once('Temporary failure.',{run:async()=>({translated_text:''})}))
  assert.equal(await once('Temporary failure.'),'Translated Temporary failure.')
  db.exec('UPDATE rf_translation_clock SET resume=250000 WHERE id>=100000')
  assert.ok((await call(tq)).data.budgetUntil>Date.now())
  const oldN=aiCalls.length
  assert.equal((await front(example.id)).status,200)
  assert.equal(aiCalls.length,oldN)
  await assert.rejects(once('Not ready.'),err=>err.quota===true)
  db.exec('UPDATE rf_translation_clock SET resume=0 WHERE id>=100000')
  assert.equal(await once('Not ready.'),'Translated Not ready.')
  assert.equal((await call(tq)).data.budgetUntil,0)
  console.log('Passed: one durable Cloudflare translation across foreground and cron, races, quotas, account and language separation')

  {
   const text='A'.repeat(230)+'   '+'B'.repeat(275)+'   '+'C'.repeat(205)
   const device=makeClient()
   device.state.onlineTranslation=false;device.state.translationHosts={[example.id]:true}
   const fromListening=async(source)=>device.hostFragment(device.state.books[0],source,'pt',()=>true)
   device.requestJSON=async(path,args)=>{
     const response=await ctx.api(new Request(origin+path,{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:args.body}),{DB:table,AI,APP_ORIGIN:origin},owner)
     assert.equal(response.status,200)
     return {data:await response.json()}
   }
   const old=aiCalls.length
   const heard=await fromListening(text)
   const spent=aiCalls.length
   assert.ok(spent>old+1)
   const longTask=job('b',[text])
   await add(longTask);await withAI()
   assert.equal((await results(longTask.ref)).answers[0],heard)
   assert.equal(aiCalls.length,spent)
   await writePolicy({onlineTranslation:false,translationHosts:{[example.id]:true},segment:'line'})
   device.state.segment='line'
   assert.equal(await fromListening(text),heard)
   assert.equal(aiCalls.length,spent)
   await writePolicy({onlineTranslation:false,translationHosts:{[example.id]:true}})
   console.log('Passed: actual client and worker share the same fragments across long passages, whitespace and layout switches')
  }

  await writePolicy({onlineTranslation:false})
  assert.equal((await front(example.id)).status,409)
  assert.equal(calls.length,priorN)
  await writePolicy()
  console.log('Passed: per-book opt-in, no Google even without AI, immediate reading, and opt-out')
  const removed=job('4',['Do not translate this'])
  await add(removed)
  const totalCalls=calls.length
  await writePolicy({},[other])
  await tick()
  assert.equal(calls.length,totalCalls)
  assert.ok((await listQ()).every(j=>j.book===other.id))
  assert.equal(await results(removed.ref),undefined)
  owner=prev
  console.log('Passed: opt-out, old scope, mode switch, lease, merged provider output, 429 cooldown, exact resume and deletion')
  assert.ok(!html.includes("?'Tradução pronta':'Tradução '+t.pct"))
  assert.ok(!html.includes('id="bookTranslationProgress"'))
  assert.ok(piece('function shelfBookDetails','function dailyStats').includes('queuePanel(b)'))
  console.log('Passed: translation progress only inside book details')
}

{
 const q=vm.createContext({PAGE:4,LANG:{en:'English',pt:'Português'},state:{segment:'paragraph'}})
 vm.runInContext(piece("const pages=b=>","function pageRows")+piece("function reconcileTrash","function mergeLibraryContent")+
   piece("const contentsCache=","function navigateSection")+piece("function letters","function setSpot")+
   piece("function englishChapter","async function speak(")+piece("function voicedClock","let checkpointAt")+
   piece("function typePrefs","function applyAppearance"),q)
 const page=(...lines)=>({lines,paragraphs:lines})
 const b={id:'Z',title:'Short Book',lang:'en',physical:[page('Cover'),page('CHAPTER 1','One.'),page('Chapter 1','More.'),page('Chapter Two','Next.'),page('Before','Chapter III','Last.')],marks:[1],annotations:{A:{text:'note'}}}
 const toc=q.buildContents(b).sections
 assert.deepEqual(Array.from(toc,x=>x.page),[0,1,3,4])
 assert.equal(toc[3].offset,6)
 assert.equal(q.sectionAt(toc,4,4),2)
 assert.equal(q.sectionAt(toc,4,8),3)
 assert.equal(q.buildContents({lang:'en',blocks:[page('Home','Then one day.')],headings:['Home']}).sections[0].title,'Home')
 assert.equal(q.buildContents({physical:[page('...')],outline:[{page:0,title:'Title by metadata'}]}).sections[0].title,'Title by metadata')
 const shelf={books:[b],active:'Z',shelfMeta:{Z:{favorite:true}}}
 const saved={hash:'abcdef',revision:12,position:{pages:{Z:3},spots:{Z:{page:3,offset:55}}}}
 assert.throws(()=>q.parkBook(shelf,'Z',{},200))
 q.parkBook(shelf,'Z',saved,200)
 const shelfOld=structuredClone(shelf),record=shelf.trash.Z
 assert.equal(record.spot.offset,55);assert.equal(shelf.books.length,0)
 assert.equal(q.recoverEntry(shelf,'Z',record,b).page,3)
 assert.equal(shelf.books[0].annotations.A.text,'note')
 assert.equal(shelf.books[0].id,'Z');assert.equal(shelf.shelfMeta.Z.favorite,true)
 assert.throws(()=>q.recoverEntry(shelf,'Z',record,b))
 const deletes={Z:200}
 const combined=q.reconcileTrash(shelfOld,shelf,deletes)
 assert.equal(deletes.Z,undefined);assert.equal(combined.trash.Z,undefined)
 q.parkBook(shelf,'Z',saved,150)
 assert.equal(shelf.trash.Z.at,201)
 const later={Z:201};q.reconcileTrash(shelf,shelfOld,later);assert.equal(later.Z,201)
 console.log('Passed: stable identities, restore across devices, later deletion, chapter anchors and heading metadata')
 const track=q.voicedClock(new Float32Array([0,0,.8,.9,0,0,.7,.8,0,0]),40)
 assert.equal(track(.1),0);assert.equal(track(.4),track(.6));assert.equal(track(.95),1)
 const heading='Chapter 23 and the rest',spoken=q.englishChapter(heading)
 assert.equal(q.speechWordIndex(heading,spoken,spoken.indexOf('three')),8)
 assert.equal(q.speechWordIndex(heading,spoken,spoken.indexOf('and')),heading.indexOf('and'))
 assert.equal(q.typePrefs({margin:'bad'}).margin,'auto')
 assert.equal(q.typePrefs({spacing:'loose',margin:'deep'}).margin,'deep')
 assert.equal(q.typePrefs({spacing:'loose'}).spacing,'loose')
 console.log('Passed: acoustic silence, word offset after spoken numbers, spacing and margins')
}
{
 const check=(a,w,pt)=>reading.lessonMatch(a,a.indexOf(w),pt)
 const m=check('He turned the offer down.','down','Ele recusou a oferta.')
 assert.equal(m.value,'recusou');assert.equal(m.ranges.length,2)
 assert.equal(check('He turned the offer down.','offer','Ele recusou a oferta.'),undefined)
 assert.equal(check('She looked it up in a dictionary.','looked','Ela consultou o dicionário.').value,'consultou')
 assert.equal(check('The jet took off.','took','O avião decolou.').value,'decolou')
 assert.equal(check('She took her shoes off.','off','Ela tirou os sapatos.').value,'tirou')
 assert.equal(check('My bad, I forgot.','bad','Foi mal, esqueci.').value,'Foi mal')
 assert.ok(!check('He turned. Down below, she waited.','turned','Ele virou.'))
 assert.equal(reading.phonemes('Five-room'),'/faɪv/ · /ɹum/')
 assert.equal(reading.phonemes('missing','\nmissing\t/ˈmɪsɪŋ/\n'),'/ˈmɪsɪŋ/')
 assert.equal(reading.glossEntry('five-room','A five-room apartment.','Apartamento de cinco cômodos.','en','pt').value,'cinco cômodos')
 assert.ok(reading.wordLesson('warren','A warren of streets.','labirinto')[0].includes('tocas'))
 console.log('Passed: removable particles, object exclusion, context-specific senses, informal language, compound words, IPA and examples')
}

{
 const pt=reading.contextualPortuguese
 assert.equal(pt('They rented a five-room apartment.','Alugou um apartamento com cinco quartos.'),'Alugaram um apartamento com cinco cômodos.')
 assert.equal(pt('A five-bedroom house.','Casa com cinco quartos.'),'Casa com cinco quartos.')
 assert.equal(pt('A four-room apartment and a five-room house.','Apartamento de quatro quartos e casa de cinco quartos.'),'Apartamento de quatro cômodos e casa de cinco cômodos.')
 assert.equal(pt('A warren of narrow corridors.','Um conjunto de corredores estreitos.'),'Um labirinto de corredores estreitos.')
 assert.equal(pt('The warren of rabbits.','Um conjunto de tocas.'),'Um conjunto de tocas.')
 assert.equal(pt('She looked the word up in a dictionary.','Ela olhou a palavra em um dicionário.'),'Ela procurou a palavra em um dicionário.')
 console.log('Passed: contextual corrections respect bedrooms and literal usage')
}
{
 let painted=0
 const b={id:'one',page:1}
 const v={state:{books:[b],active:'one'},committed:{hash:'content'},baseSnapshot:{content:'immutable'},lastCapture:{content:'immutable'},pending:false,sending:false,conflict:false,book:()=>b,spots:{},pages:()=>10,positionOf:()=>({}),appView:'library',scheduleShelfRefresh(){painted++},syncStatus(){}}
 vm.createContext(v)
 vm.runInContext(piece('function acceptPositionOnly','let positionBus'),v)
 const meta={hash:'content',revision:2,position:{active:'one',pages:{one:4},spots:{one:{offset:72}},changed:{one:10}}}
 assert.equal(v.acceptPositionOnly({...meta,hash:'newVersion'}),false)
 assert.equal(v.acceptPositionOnly({...meta,position:{...meta.position,pages:{one:99}}}),false)
 v.pending=true;assert.equal(v.acceptPositionOnly(meta),false);assert.equal(b.page,1)
 v.pending=false;assert.equal(v.acceptPositionOnly(meta),true);assert.equal(b.page,4)
 assert.equal(v.spots.one.offset,72);assert.equal(painted,1);assert.equal(v.baseSnapshot.content,'immutable')
 console.log('Passed: switching devices preserves word position and ignores conflicting or invalid checkpoints')
}

{
 const oldOwner=owner;owner='worker-test-reader'
 const source='The tenants signed a lease on a flat.'
 const question='Lease é financiamento?'
 const position=JSON.parse(db.prepare('SELECT position FROM library WHERE account=?').get(owner).position)
 const book=Object.keys(position.pages)[0]
 let calls=0
 const AI={run:async(model,opts)=>{
   calls++;assert.equal(model,'@cf/meta/llama-3.1-8b-instruct-fp8-fast')
   assert.equal(JSON.parse(opts.messages[1].content).source,source)
   return {response:'Neste contexto, lease significa contrato de aluguel.',usage:{prompt_tokens:210,completion_tokens:19}}
 }}
 async function ask(extra={},ai=AI){
   const r=await ctx.api(new Request(origin+'/api/charles',{method:'PUT',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({book,question,source,...extra})}),{DB:table,AI:ai,APP_ORIGIN:origin},owner)
   return {status:r.status,...await r.json()}
 }
 const before=db.prepare('SELECT SUM(resume) AS total FROM rf_translation_clock').get().total
 assert.equal((await ask({book:'unavailable'})).status,403)
 assert.equal((await ask({question:'x'.repeat(421)})).status,400)
 const first=await ask()
 assert.match(first.answer,/aluguel/)
 assert.equal((await ask()).saved,true);assert.equal(calls,1)
 assert.equal((await ask({previous:'Outra pergunta'})).saved,false);assert.equal(calls,2)
 const broken={run:async()=>{throw Error('unavailable')}}
 assert.equal((await ask({term:'lease'},broken)).status,503)
 assert.equal((await ask({term:'lease'})).saved,false)
 db.exec('UPDATE rf_charles_day SET used=1950000')
 assert.equal((await ask({term:'new'})).dailyLimit,true)
 assert.equal((await ask()).saved,true)
 assert.equal(calls,3)
 assert.equal(db.prepare('SELECT SUM(resume) AS total FROM rf_translation_clock').get().total,before)
 owner=oldOwner
 console.log('Passed: Charles uses account-scoped passages, separate quota, cached answers, failure recovery and follow-ups')
}

{
 const scene={}
 vm.createContext(scene)
 vm.runInContext(piece('function perchPoint','function installCharlesPerch'),scene)
 const mobile={width:360,height:700,w:68,h:86,top:12,bottom:148,pad:12}
 const root={clientWidth:1007,clientHeight:720}
 for(const viewport of [null,{width:320,height:420,offsetLeft:105,offsetTop:20}]){
  const v=scene.perchViewport(root,viewport)
  const right=viewport?425:1007
  const restored=scene.perchPoint({...mobile,...v,top:14,w:78,pad:18},{x:2,y:1})
  assert.equal(v.left+restored.left+78,right-18)
 }
 const p=scene.perchPoint(mobile,null)
 assert.equal(p.left,280);assert.equal(p.top+mobile.h,552)
 const edge=scene.perchPoint(mobile,{x:-20,y:44})
 assert.equal(edge.left,12);assert.equal(edge.top,p.top)
 const desktop=scene.perchPoint({...mobile,width:1280,height:850,bottom:18},null)
 assert.equal(desktop.left,1200);assert.equal(desktop.top,746)
 const line=(top,bottom,playing=false)=>({getBoundingClientRect:()=>({top,bottom}),classList:{contains:()=>playing}})
 const a=line(-300,0,true),b=line(70,170),c=line(220,440),d=line(450,650,true)
 assert.equal(scene.nearestPassage([a,b,c],68,620),c)
 assert.equal(scene.nearestPassage([a,b,c,d],68,620),d)
 assert.equal(scene.nearestPassage([],68,620),undefined)
 assert.ok(html.includes('Perguntar ao Charles')&&html.includes('charles-mini')&&html.includes('charles-perch'))
 console.log('Passed: floating Charles respects viewport and player bounds, current passage, old shortcuts and speech priority')
}

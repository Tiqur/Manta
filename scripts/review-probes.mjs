// Synthetic, disposable database. No provider or personal files.
import Fastify from 'fastify'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {registerStudy} from '../src/server/study-store.ts'
import {registerLibrary} from '../src/server/library.ts'
import {registerSessions,sanitizeNarrativeOutput} from '../src/server/sessions.ts'
import {access} from '../src/server/access.ts'
import {registerChat} from '../src/server/chat.ts'
import {planningMemory} from '../src/server/memory.ts'

const app=Fastify(), dir=mkdtempSync(join(tmpdir(),'review-'))
const fresh=Fastify(), restoreDir=mkdtempSync(join(tmpdir(),'restore-'))
registerLibrary(fresh,restoreDir,registerStudy(fresh,restoreDir))
let now=new Date(2026,11,15,4,59).getTime()
const store=registerStudy(app,dir,()=>now), {db}=store
const library=registerLibrary(app,dir,store)
registerSessions(app,db,store.clock,store.atomic,store.workspace,{})
let kit
registerChat(app,store,{getModel:()=>({contextWindow:32000}),checkAuth:async()=>true},async(_,chat,signal,emit,s,v,k)=>{kit=k;emit('ok')},library)
const post=(path,payload)=>app.inject({method:'POST',url:'/api/'+path,payload})
const block=async id=>{const r=await post('blocks',{id,title:id,mode:'learn',problem:'',draft:'work'});if(r.statusCode!==200)throw Error(r.body)}
try {
 await block('one')
 const submission={blockId:'one',turnId:'first',revision:0,intent:'message',text:'work',provider:'openrouter',model:'test',effort:'low'}
 store.begin(submission)
 console.log('start while pending', (await post('sessions/start',{id:'two'})).statusCode,store.workspace().activeId)
 store.finish('first','complete','late answer')
 await post('sessions/start',{id:'after'})
 console.log('digest after late finish',db.prepare("SELECT state FROM session_digests WHERE sessionId='one'").get())
 console.log('mismatched source',sanitizeNarrativeOutput({title:'Title',narrative:'Summary',openThreads:[{text:'stuck',blockId:'one',turnId:'other-turn',ordinal:987}]},{blockIds:['one','two'],turnIds:['other-turn'],sources:[{blockId:'two',turnId:'other-turn',ordinal:1}]}).threadSources)
 await block('graded')
 db.prepare(`INSERT INTO targets(id,kind,title,action,countsWhen,createdAt) VALUES('skill','procedure','skill','solve','unaided',?)`).run(now)
 const first={...submission,blockId:'graded',turnId:'attempt',evidence:{targetIds:['skill']}}
 store.begin(first);store.finish('attempt','complete','try again')
 const edit=await app.inject({method:'PATCH',url:'/api/blocks/graded',payload:{revision:1,action:'edit',draft:'repair'}})
 const repair=await post('chat',{...first,turnId:'repair',text:'repair',revision:edit.json().revision,evidence:{repairOf:'attempt'}})
 console.log('graded repair',repair.statusCode,access(db,'graded','repair'),kit?.assessment?.name,kit?.saveMemory?.name,!!kit?.dossier)
 const set=(id,n)=>({id,parent:'graded',parentRevision:store.workspace().active.revision,title:id,parts:Array.from({length:n},(_,i)=>({id:id+i,problem:'problem '+i,targetIds:['skill']}))})
 const small=set('small',2)
 const a=await post('assignments',small)
 console.log('assignment',a.statusCode,'different parent replay',(await post('assignments',{...small,parent:'one'})).statusCode)
 const paused=await app.inject({method:'PATCH',url:'/api/blocks/small0',payload:{revision:0,action:'pause'}})
 const b=await post('assignments',set('large',3))
 const archive=(await app.inject('/api/export')).json()
 const restore=await fresh.inject({method:'POST',url:'/api/import',payload:archive})
 console.log('2 + 3 part fresh import',paused.statusCode,b.statusCode,restore.statusCode,restore.body.slice(0,100))
 const note=async body=>(await post('study-memory',body)).json()
 const x=await note({revision:'',text:'same',expiresOn:'2026-12-15'})
 const y=await note({revision:x.revision,text:'same'})
 now+=60000
 console.log('stale delete after expiry',await note({revision:y.revision,index:0,expected:'same',text:null}))
 console.log('remaining active',planningMemory(db,now).prompt)
}finally{
 await Promise.all([app.close(),fresh.close()])
 for(const folder of [dir,restoreDir]) rmSync(folder,{recursive:true,force:true})
}

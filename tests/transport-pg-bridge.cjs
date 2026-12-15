const {PGlite}=require('@electric-sql/pglite');
const fs=require('fs'),http=require('http');
(async()=>{
const db=new PGlite(), root=process.argv[2];
const read=p=>fs.readFileSync(root+'/'+p,'utf8');
await db.exec('create role anon; create role authenticated; create role service_role;');
await db.exec(read('sql/schema.sql'));
const m=read('sql/migrations/001_current_schema.sql').split('\n').filter(l=>/^alter table public\.(novels|chapters|fox|sync_runs) add column/i.test(l)).join('\n');
await db.exec(m);
await db.exec("alter table public.chapters alter column source_chapter_no type text using source_chapter_no::text; alter table public.user_chapter_progress add column if not exists novel_id bigint not null;");
for(const f of ['002_atomic_catalog_snapshot.sql','009_chapter_extras.sql','010_crm_schema_v20.sql','011_crm_transport_v1.sql','011_crm_transport_v1.sql']) {
 let sql=read('sql/migrations/'+f);

 await db.exec(sql); console.error('installed',f);
}
await db.exec('grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;');
console.log('READY');
const readline=require('readline');
const rl=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
for await (const line of rl) {
 try {
 const {f,p}=JSON.parse(line); let ret;
 if(f==='sql') ret=(await db.query(p.sql,p.params||[])).rows;
 else {
 if(!/^[a-z0-9_]+$/.test(f))throw Error('bad RPC');
 const keys=Object.keys(p);
 const q='select public.'+f+'('+keys.map((k,i)=>k+' => $'+(i+1)).join(',')+') as result';
 ret=await db.transaction(async(t)=>{await t.exec('set local role service_role');return (await t.query(q,Object.values(p).map(v=>typeof v==='object'?JSON.stringify(v):v))).rows[0].result;});
 }
 console.log(JSON.stringify({ret}));
 } catch(e){console.error(e.message,e.detail||'',e.where||'');console.log(JSON.stringify({error:e.message}));}
}
})().catch(e=>{console.error(e);process.exit(1)});

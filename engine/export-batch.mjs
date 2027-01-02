import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [source,target,mode] = process.argv.slice(2);
if(!source||!target||(mode&&mode!=='--video')) throw new Error('Usage: node export-batch.mjs <local timed score folder> <private output folder> [--video]');
const output=resolve(target);
await mkdir(output,{recursive:true});
const prepare=fileURLToPath(new URL('./prepare-score.mjs',import.meta.url));
const render=fileURLToPath(new URL('../reel-export/scripts/render.mjs',import.meta.url));
const engineHash=createHash('sha256');
for(const file of [prepare,render,fileURLToPath(new URL('../reel-export/src/Reel.tsx',import.meta.url)),fileURLToPath(new URL('../app/src/music/timeline.ts',import.meta.url))])engineHash.update(await readFile(file));
const version=engineHash.digest('hex');
const journal=await open(join(output,'exports.jsonl'),'a');
const entries=(await readdir(source,{withFileTypes:true})).filter(e=>e.isFile()&&/\.(alphatex|gp|gp3|gp4|gp5|gpx|xml|musicxml)$/i.test(e.name));
let success=0,failed=0,skipped=0;
try {
  for(const entry of entries){
    const path=resolve(source,entry.name);
    const id=createHash('sha256').update(version).update(mode||'audio').update(await readFile(path)).digest('hex');
    const dest=join(output,id);
    await mkdir(dest,{recursive:true});
    const resultPath=join(dest,'complete.json');
    try{
      const prior=JSON.parse(await readFile(resultPath,'utf8'));
      if(prior.id===id && (await stat(join(dest,mode==='--video'?'video.mp4':'audio.wav'))).size>44){skipped++;continue;}
    }catch{}
    try{
      const props=join(dest,'score.json'),wav=join(dest,'audio.wav');
      const run=(script,args)=>{const res=spawnSync(process.execPath,[script,...args],{stdio:'inherit'});if(res.error)throw res.error;if(res.status!==0)throw new Error(`Process exited ${res.status}`);};
      run(prepare,[path,props,'',wav]);
      if(mode==='--video')run(render,['full',props,join(dest,'video.mp4')]);
      const status={id,source:entry.name,status:'complete',mode:mode||'audio'};
      await writeFile(resultPath,JSON.stringify(status));
      await journal.appendFile(JSON.stringify(status)+'\n');success++;
    }catch(error){await journal.appendFile(JSON.stringify({id,source:entry.name,status:'failed',error:String(error.message)})+'\n');failed++;}
    await journal.sync();
  }
}finally{await journal.close();}
console.log(JSON.stringify({total:entries.length,success,failed,skipped}));

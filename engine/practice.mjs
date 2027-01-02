import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeGuitarTab } from './src/guitarTab.ts';

const [manifest, output, limitArg = '5', bpmArg = '80'] = process.argv.slice(2);
const limit=Number(limitArg), bpm=Number(bpmArg);
if (!manifest || !output || !Number.isSafeInteger(limit)||limit<1||!Number.isInteger(bpm)||bpm<30||bpm>300) throw new Error('Usage: node practice.mjs <local manifest.json> <private output> [limit] [practice BPM]');
await mkdir(output,{recursive:true});
const items=JSON.parse((await readFile(manifest,'utf8')).replace(/^\uFEFF/,''));
const report=[];
for(const item of items.slice(0,limit)){
  try {
    const tab=normalizeGuitarTab(await readFile(item.file,'utf8'),{maxFret:24});
    const beats=[];
    for(const system of tab.systems){
      const columns=new Map();
      for(const event of system.events){
        if(event.type!=='fret'||event.role!=='fret')continue;
        const notes=columns.get(event.column)||[];
        notes.push(`${event.fret}.${event.string}`);
        columns.set(event.column,notes);
      }
      for(const notes of columns.values()) beats.push(`(${notes.join(' ')}).8`);
    }
    if(!beats.length)throw new Error('No unambiguous fretted positions');
    const sourceEvents=beats.length;
    while(beats.length%8)beats.push('r.8');
    const bars=[];
    for(let i=0;i<beats.length;i+=8)bars.push(beats.slice(i,i+8).join(' '));
    const name=`${item.artist??''} - ${item.song??'Practice'}`.replace(/[<>:"/\\|?*]/g,'_');
    const title=JSON.stringify(`${name} — source positions, timing unknown`);
    // Explicit practice timing only. No inferred repeats, song rhythm, or absent notes.
    const tex=`\\title ${title}\n\\tempo ${bpm}\n\\instrument 27\n.\n${bars.join(' |\n')}\n`;
    await writeFile(join(output,`${name}.alphatex`),tex);
    report.push({song:item.song,filename:`${name}.alphatex`,sourceEvents,unparsed:tab.unparsed.length,practiceBpm:bpm,assumptions:['equal eighth-note spacing','standard tuning','no capo','unparsed rows omitted','written order only; repeats not expanded','technique timing omitted'],status:'practice-only'});
  }catch(error){report.push({song:item.song,status:'failed',error:String(error.message)});}
}
await writeFile(join(output,'README.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report.map(r=>({song:r.song,sourceEvents:r.sourceEvents,status:r.status,unparsed:r.unparsed}))));

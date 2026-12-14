// Independent, dependency-free reader. It never imports CodeGhost, logs in, or executes instructions.
import {readFile,lstat,realpath} from 'node:fs/promises';
import {resolve,relative,sep} from 'node:path';
import {createHash} from 'node:crypto';
const [input,project,...extra]=process.argv.slice(2);
if(!input||!project||extra.length)throw Error('usage: node verify-handoff.mjs <package.md> <project>');
const size=(await lstat(input)).size;if(size>256*1024)throw Error('handoff exceeds 256 KiB');
const raw=await readFile(input,'utf8'),blocks=[...raw.matchAll(/^```codeghost-handoff\r?\n([\s\S]*?)^```[ \t]*$/gm)];
if(blocks.length!==1)throw Error('expected one handoff data block');const pack=JSON.parse(blocks[0][1]);
if(pack.format!=='codeghost-handoff'||pack.version!==1||!Array.isArray(pack.files)||pack.files.length>128)throw Error('unsupported handoff');
const root=await realpath(project),files=[];
for(const entry of pack.files){
  if(typeof entry.path!=='string'||!entry.path||/[\\:\x00-\x1f]/.test(entry.path)||entry.path.startsWith('/')||entry.path.split('/').some(p=>!p||p==='.'||p==='..')
    ||/(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.gnupg|id_rsa|id_ed25519|credentials)(?:\/|$)/i.test(entry.path))throw Error('unsafe relative path');
  let current=root,status='unknown';
  try{
    for(const part of entry.path.split('/')){current=resolve(current,part);if((await lstat(current)).isSymbolicLink())throw Error('links are not followed');}
    const actual=await realpath(current),rel=relative(root,actual);if(rel==='..'||rel.startsWith('..'+sep)||resolve(root,rel)!==actual)throw Error('file escaped project');
    const info=await lstat(actual);if(!info.isFile()||info.size>8*1024*1024)throw Error('file unreadable or exceeds limit');
    status='sha256:'+createHash('sha256').update(await readFile(actual)).digest('hex')===entry.fingerprint?'same':'changed';
  }catch(error){if(error.code==='ENOENT')status=entry.fingerprint==='missing'?'same':'changed';}
  files.push({path:entry.path,status});
}
console.log(JSON.stringify({format:pack.format,version:pack.version,executedCommands:0,permissionsRestored:false,files}));
process.exitCode=files.every(f=>f.status==='same')?0:2;

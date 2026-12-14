import * as fs from 'node:fs';
import path from 'node:path';
import { sha } from '../src-tauri/src/local_tools/library/portable/runtime/schema.mjs';
export function samplePackage() {
  const contract={schemaVersion:1,toolId:'inventory',name:'库存整理',delimiter:'comma',fields:[{name:'sku',kind:'string',required:true},{name:'warehouse',kind:'string',required:true},{name:'quantity',kind:'nonNegativeInteger',required:true}],output:[{from:'sku',to:'sku'},{from:'warehouse',to:'warehouse'},{from:'quantity',to:'quantity'}],filters:[],uniqueKey:['sku','warehouse'],policies:{unknownColumns:'reject',invalidRows:'fail',duplicateKeys:'fail',blankRows:'reject',formulaCells:'reject'}};
  const blobs=new Map();const blob=text=>{const sha256=sha(Buffer.from(text));blobs.set(sha256,{name:sha256+'.csv',sha256,bytes:Buffer.byteLength(text),content:text});return {sha256,bytes:Buffer.byteLength(text)};};
  const training=blob('sku,warehouse,quantity\n0007,A,3\n0010,A,0\n');const holdout=blob('sku,warehouse,quantity\n0099,C,7\n');const error=blob('sku,warehouse,quantity\n0018,B,-1\n');const old=blob('sku,warehouse,quantity\n0020,Z,5\n');
  return {schemaVersion:1,format:'codeghost-open-tool-v1',engine:'csv-rules-v1',runtime:'node-22-or-24-builtins-v1',license:'UNLICENSED',sourceId:'a'.repeat(64),version:2,highWatermark:5,contract,
    lineage:[{sourceId:'a'.repeat(64),parentId:'b'.repeat(64),version:2,payloadIncluded:true},{sourceId:'b'.repeat(64),parentId:null,version:1,payloadIncluded:false}],
    cases:[{id:'training',label:'旧样本',role:'protected',originVersion:'b'.repeat(64),inputs:[training],expected:{kind:'output',blob:training},revisions:[{previous:{kind:'output',blob:old},reason:'用户独立确认旧期望',at:123}]},
      {id:'holdout',label:'独立保留',role:'holdout',originVersion:'a'.repeat(64),inputs:[holdout],expected:{kind:'output',blob:holdout},revisions:[]},
      {id:'error',label:'负数拒绝',role:'historyError',originVersion:'a'.repeat(64),inputs:[error],expected:{kind:'reject'},revisions:[]}],blobs:[...blobs.values()]};
}
export const evidence=path.resolve('../.dgb-local/task-x-20261102/runtime');
fs.mkdirSync(evidence,{recursive:true});
export function temp() {return fs.mkdtempSync(path.join(evidence,'test-'));}
export function cleanup(directory) {const root=fs.realpathSync.native(evidence);const absolute=path.resolve(directory);if(!absolute.startsWith(root+path.sep)||!path.basename(absolute).startsWith('test-'))throw Error('cleanup scope');fs.rmSync(absolute,{recursive:true,force:true});}

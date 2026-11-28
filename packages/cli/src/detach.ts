import { parseArgs } from 'node:util';
import { canonicalProjectRoot, readArtifact } from '../../filesystem/src/project-files.js';
import { applyDetach, reviewDetach } from '../../detach/src/index.js';

const help=`Thoth Detach

  thoth detach review --project <directory> --storage <directory> --request <relative-json> --json
  thoth detach apply --project <directory> --storage <directory> --request-stdin --expected-review <digest> --json

Use exactly one request source. Version1 detach-request binds projectId,
checkoutId, taskId, expectedInstallationDigest, expectedInstalledPinDigest and
expectedExecutorPinDigest. Scope comes from private installed ownership.
Use setup status/resume/rollback for original receipt recovery. Keep this
compatible helper outside the project. Preserved instructions can remain active.
`;
async function stdin():Promise<Buffer>{
  if(process.stdin.isTTY)throw new TypeError('Pipe a detach request through stdin.');
  const parts:Buffer[]=[];let size=0;const timer=setTimeout(()=>process.stdin.destroy(new Error('Detach input timed out.')),10000);
  try{for await(const part of process.stdin){const bytes=Buffer.isBuffer(part)?part:Buffer.from(part);size+=bytes.length;if(size>4096)throw new TypeError('Detach input exceeds 4 KiB.');parts.push(bytes);}return Buffer.concat(parts);}
  finally{clearTimeout(timer);process.stdin.destroy();}
}
export async function detachCommand(args:string[]):Promise<number>{
  const {values,positionals}=parseArgs({args,strict:true,allowPositionals:true,options:{project:{type:'string'},storage:{type:'string'},request:{type:'string'},'request-stdin':{type:'boolean',default:false},'expected-review':{type:'string'},json:{type:'boolean',default:false},help:{type:'boolean',short:'h'}}});
  if(values.help){process.stdout.write(help);return 0;}
  const action=positionals[0];
  if(positionals.length!==1||!['review','apply'].includes(action??'')||!values.project||!values.storage||Boolean(values.request)===values['request-stdin'])throw new TypeError('Detach requires review/apply, project/storage and exactly one request source.');
  if(action==='apply'?!values['expected-review']:values['expected-review']!==undefined)throw new TypeError('--expected-review is required only for apply.');
  const projectRoot=await canonicalProjectRoot(values.project),bytes=values['request-stdin']?await stdin():(await readArtifact(projectRoot,values.request!,{maxBytes:4096}))?.bytes;
  if(!bytes)throw new TypeError('Detach request is missing.');
  let input:unknown;try{input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new TypeError('Detach request is not valid UTF-8 JSON.');}
  const location={projectRoot,storageRoot:values.storage};
  const result=action==='review'?await reviewDetach(location,input):await applyDetach(location,input,values['expected-review']!);
  if(values.json)process.stdout.write(JSON.stringify(result,null,2)+'\n');
  else{process.stdout.write(`Detach ${action}: ${result.status}\n`);if(result.transactionId)process.stdout.write(`Transaction: ${result.transactionId}\n`);process.stdout.write('Use --json for exact review, preservation, residue and recovery details.\n');}
  return ['reviewed','detached','detached-with-residue','no-change'].includes(result.status)?0:1;
}

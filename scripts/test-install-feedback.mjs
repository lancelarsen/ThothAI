// Exercise the unmodified wizard in an external fixture. All subprocess calls
// in its child process are mocks. No Python, real host, journal or grant is used.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, value) => writeFileSync(file, JSON.stringify(value));

// The fake helper commits the reviewed task ID and plan independently of the
// wizard's saved receipts. Recovery reads this journal via the workspace API.
const preload = `
  import child from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  import { readFileSync, writeFileSync } from 'node:fs';
  import path from 'node:path';
  import { digestRecord } from './dist/packages/contracts/src/reconciliation.js';
  const c = JSON.parse(readFileSync('binding.json'));
  const state = JSON.parse(readFileSync('state.json'));
  function answer(value) {
    writeFileSync('state.json', JSON.stringify(state));
    return {status:0, stdout:JSON.stringify(value)};
  }
  child.spawnSync = (bin, argv, opts) => {
    if (bin === c.pythonExecutable) {
      state.calls.push({argv,cwd:opts.cwd,lease:globalThis.fixtureLease,proof:opts.input && JSON.parse(opts.input)});
      if (state.interrupt) { answer({}); return {status:1}; }
      return answer(argv.includes('--new-install') ? {numericFeedback:state.outcome} : {});
    }
    if (bin !== c.nodeExecutable || argv[0] !== c.entrypoint) throw Error('Unexpected tool');
    const [command, action] = argv.slice(process.platform === 'win32' ? 9 : 15);
    if (command === 'helper') return answer({pin:{digest:c.pinDigest}});
    if (command === 'discover') return answer({projectRoot:c.projectRoot});
    if (command === 'propose') return answer({status:'ready'});
    if (command === 'doctor') return answer({diagnosis:{status:state.health},acceptableForExit:true});
    if (command !== 'setup') throw Error('Unexpected helper command '+command);
    const installation = {projectId:c.projectId,checkoutId:c.checkoutId,canonicalProjectRoot:c.projectRoot};
    if (state.installed) Object.assign(installation, {installedVersion:'1',installedHelperPinStatus:'validated',
      installedHelperPinDigest:c.pinDigest,revision:state.revision,lastTransactionId:state.tx});
    if (['status','init'].includes(action)) return answer({installation,pendingTransactions:[]});
    const workflow = JSON.parse(opts.input);
    const reviewDigest = digestRecord(workflow);
    if (action === 'review') {
      const artifacts = [{path:'.thoth/render-manifest.json',incoming:{sha256:state.marker}},
                         {path:'.thoth/helper-pin.json',incoming:{sha256:digestRecord(state.pin)}}];
      const plan = {projectRoot:c.projectRoot,projectId:c.projectId,checkoutId:c.checkoutId,
        fromVersion:null,taskId:workflow.taskId,artifacts,planDigest:digestRecord(workflow.setup)};
      state.core = {plan,planDigest:plan.planDigest,transactionId:state.tx};
      return answer({status:'reviewed',reviewDigest,preview:plan});
    }
    if (action === 'apply' && argv[argv.indexOf('--expected-review')+1] === reviewDigest) {
      state.installed = true;
      writeFileSync(path.join(c.projectRoot,'.thoth/render-manifest.json'),JSON.stringify(state.manifest));
      writeFileSync(path.join(c.projectRoot,'.thoth/helper-pin.json'),JSON.stringify(state.pin));
      return answer({status:'applied',transactionId:state.tx,reviewDigest});
    }
    throw Error('Unexpected setup action or changed review');
  };
  syncBuiltinESMExports();
`;

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const base = realpathSync(mkdtempSync(path.join(parent,'thoth-feedback-')));
  t.after(() => {
    assert.equal(realpathSync(base), base);
    assert.equal(path.dirname(base), parent);
    assert.match(path.basename(base), /^thoth-feedback-/u);
    rmSync(base,{recursive:true,force:true});
  });
  function file(relative, content) {
    const name = path.join(base,relative);
    mkdirSync(path.dirname(name),{recursive:true});
    writeFileSync(name,content);
    return name;
  }
  const projectRoot = path.join(base,'Sample project');
  const storageRoot = path.join(base,'storage');
  const codexHome = path.join(base,'home');
  const wizard = file('home/skills/thoth/scripts/setup-project.mjs','');
  copyFileSync(new URL('../skills/thoth/scripts/setup-project.mjs',import.meta.url),wizard);
  file('home/skills/thoth/scripts/setup-memory.mjs',`
    export async function initializeMemory({config}) {
      return config.memorySource ? {status:"ready"} : {status:"readable",seed:"unchanged"};
    }
  `);
  const sage = file('home/skills/thoth-sage/scripts/sage.py','mock');
  file('Sample project/.thoth/agents/sage/ROLE.md','Sage');
  file('Sample project/PROJECT.md','Fixture');
  mkdirSync(storageRoot);
  const tool = file('tool','mock');
  file('mock.mjs',preload);
  file('package.json','{"type":"module"}');
  const entrypoint = file('dist/packages/cli/src/main.js','');
  file('dist/packages/filesystem/src/project-files.js',`
    import { realpath, readFile } from 'node:fs/promises';
    import { createHash } from 'node:crypto';
    import path from 'node:path';
    export const canonicalProjectRoot = realpath;
    export async function readArtifact(root,name) {
      try {
        const bytes = await readFile(path.join(root,name));
        return {bytes,sha256:createHash('sha256').update(bytes).digest('hex')};
      } catch(e) { if(e.code!=='ENOENT') throw e; return null; }
    }
  `);
  file('dist/packages/contracts/src/index.js',`
    export const DOCUMENT_TOPICS=['project'],DOCUMENT_OWNERS={project:'sage'},AGENT_ROLES=['sage'];
  `);
  file('dist/packages/contracts/src/default-baseline.js','export const DEFAULT_PROCEDURES=[];');
  file('dist/packages/contracts/src/setup.js','export const digestDiscoveryInventory=()=> "inventory";');
  file('dist/packages/contracts/src/input-capture.js','export const validateInputCapture=()=>({valid:true});');
  file('dist/packages/contracts/src/reconciliation.js',`
    import { createHash } from 'node:crypto';
    export const digestRecord = item => createHash('sha256').update(JSON.stringify(item)).digest('hex');
  `);
  file('dist/packages/render/src/index.js','export const loadCanonicalBundle=()=>({});');
  file('dist/packages/setup/src/index.js','export function diagnoseSetupDocuments() {}');
  file('dist/packages/filesystem/src/launch-context.js','export function consumeNativeLaunchPrefix() {}');
  file('dist/packages/transactions/src/windows-workspace.js',`
    import { readFileSync } from 'node:fs';
    import { digestRecord } from '../../contracts/src/reconciliation.js';
    export function openWindowsWorkspace(){
      const {core,tx,revision,current,journal} = JSON.parse(readFileSync('state.json'));
      const c = JSON.parse(readFileSync('binding.json'));
      return {
        async withExclusiveLock(fn) {
          if (globalThis.fixtureLease) throw Error('Nested lock');
          globalThis.fixtureLease = {};
          try { return await fn(); } finally { delete globalThis.fixtureLease; }
        },
        pendingTransactions:()=>[],
        readInstallation() {
          globalThis.fixtureLease.readInstallation=true;
          return {lastTransactionId:tx,revision,canonicalProjectRoot:c.projectRoot,
            projectId:c.projectId,checkoutId:c.checkoutId,...current};
        },
        loadTransaction(id) {
          globalThis.fixtureLease.transactionId=id;
          return {schemaVersion:3,core,coreDigest:digestRecord(core),phase:'complete',
            direction:'forward',forwardPublished:true,...journal};
        },
        close(){}
      };
    }
  `);
  const config = file('binding.json','');
  const key = hash(process.platform==='win32'?projectRoot.toLowerCase():projectRoot).slice(0,24);
  write(config,{schemaVersion:process.platform==='win32'?1:2,projectRoot,storageRoot,codexHome,entrypoint,
    nodeExecutable:process.execPath,helperRoot:base,projectId:'project-'+key,checkoutId:'checkout-'+key,
    powershellExecutable:tool,gitExecutable:tool,codexExecutable:tool,codexSha256:hash('mock'),codexVersion:'0.171.0',
    pythonExecutable:tool,pythonSha256:hash('mock'),pinDigest:hash('pin')});
  const state = file('state.json','');
  const tx = randomUUID();
  const manifest = {authorities:[{topic:'project',path:'PROJECT.md',choice:'reuse'}]};
  const pin = {recordType:'helper-pin',digest:hash('pin')};
  write(state,{tx,manifest,pin,marker:hash(JSON.stringify(manifest)),calls:[],revision:1,health:'healthy',outcome:'enabled'});
  const records = path.join(storageRoot,'guided-setup',hash(projectRoot).slice(0,32));
  const done = path.join(records,'feedback-'+tx+'.json');
  const attempts = () => read(state).calls.filter(call=>call.argv.includes('--new-install'));
  const change = patch => write(state,{...read(state),...patch});
  function run(action, argument, failure) {
    const args = ['--import','./mock.mjs',wizard,action,config];
    if (argument) args.push(argument);
    const r = spawnSync(process.execPath,args,{cwd:base,encoding:'utf8',windowsHide:true,timeout:10000,
      env:{...process.env,HOME:codexHome,USERPROFILE:codexHome,CODEX_HOME:codexHome,NODE_OPTIONS:''}});
    assert.equal(r.status,failure?1:0,r.error?.message || r.stderr || r.stdout);
    if (failure instanceof RegExp) return assert.match(JSON.parse(r.stderr).error,failure);
    return JSON.parse(r.stdout);
  }
  function review(settings={},failure) {
    const interview = file('interview.json','');
    write(interview,{summary:'Synthetic project',hostEvidence:{summary:'Fixture',source:{kind:'host-event'},
      availability:'available',compatibility:'compatible',configuration:'not-required'},intentSource:{kind:'host-event'},
      documents:{project:{path:'PROJECT.md',content:null}},...settings});
    return run('review',interview,failure);
  }
  function initialize(settings={}) {
    const preview = review(settings);
    const {reviewDigest:id,numericFeedback} = run('initialize',preview.previewDigest);
    assert.equal(numericFeedback,preview.numericFeedback);
    return {id,preview,file:path.join(records,id+'.json')};
  }
  return {run,review,initialize,attempts,change,state,projectRoot,storageRoot,sage,tx,done,records};
}

test('First review binds the default choice to the task and sends exactly one verified invitation',t=>{
  const f=fixture(t);
  assert.equal(f.run('prepare').template.numericFeedback,'inherit');
  const {id,preview,file}=f.initialize();
  const {workflow,feedback,manifestHash,planDigest}=read(file);
  assert.equal(feedback.previewDigest,preview.previewDigest);
  assert.equal(feedback.numericFeedback,'inherit');
  assert.equal(workflow.taskId,'guided-setup-'+hash(JSON.stringify(feedback)).slice(0,36));
  assert.equal(f.run('apply',id).statusSnapshot.numericFeedback,'enabled');
  assert.deepEqual(read(f.done),{reviewDigest:id});
  assert.equal(f.run('prepare').status,'installed');
  assert.equal(f.run('apply',id).status,'installed');
  const proof={schemaVersion:1,transactionId:f.tx,projectRoot:f.projectRoot,storageRoot:f.storageRoot,projectId:feedback.projectId,
    checkoutId:feedback.checkoutId,taskId:workflow.taskId,planDigest,manifestHash,
    pinHash:hash(readFileSync(path.join(f.projectRoot,'.thoth/helper-pin.json')))};
  assert.deepEqual(f.attempts(),[{cwd:f.projectRoot,lease:{readInstallation:true,transactionId:f.tx},proof,
    argv:['-I',f.sage,'refresh-status','--new-install',file,'--install-transaction',f.tx]}]);
});

for (const settings of [{numericFeedback:'off'},{sageMode:'isolated'}]) {
  test('No invitation for '+JSON.stringify(settings),t=>{
    const f=fixture(t);
    const {id,preview,file}=f.initialize(settings);
    assert.equal(preview.numericFeedback,'off');
    assert.equal(read(file).feedback.numericFeedback,'off');
    const result=f.run('apply',id);
    assert.equal(result.status,'installed');
    assert.equal(result.statusSnapshot.numericFeedback,'off');
    assert.equal(f.run('prepare').status,'installed');
    assert.deepEqual(f.attempts(),[]);
  });
}

test('An invalid preference or a modified opt-out cannot start enrollment',t=>{
  const f=fixture(t);
  f.review({numericFeedback:null},/inherit or off/u);
  const {id,file}=f.initialize({numericFeedback:'off'});
  const receipt=read(file);
  receipt.feedback.numericFeedback='inherit';
  write(file,receipt);
  f.run('apply',id,/choice changed/u);
  assert.equal(read(f.state).installed,undefined);
  assert.deepEqual(f.attempts(),[]);
});

test('Interrupted refresh resumes from the committed plan and stops after an explicit refusal',t=>{
  const f=fixture(t);
  const {id}=f.initialize({sageMode:'private'});
  f.change({interrupt:true});
  assert.equal(f.run('apply',id).statusSnapshot.status,'not-refreshed');
  assert.equal(existsSync(f.done),false);
  f.change({interrupt:false,outcome:'off'});
  const resumed=f.run('prepare');
  assert.equal(resumed.memory.status,'readable');
  assert.equal(resumed.statusSnapshot.numericFeedback,'off');
  assert.equal(f.run('prepare').status,'installed');
  assert.equal(f.attempts().length,2);
  assert.deepEqual(f.attempts()[0],f.attempts()[1]);
});

test('Recovery rejects a replacement review even if its modified choice hashes consistently',t=>{
  const f=fixture(t);
  const {id,file}=f.initialize({sageMode:'manual'});
  f.change({health:'broken'});
  assert.equal(f.run('apply',id,'repair-needed').status,'repair-needed');
  f.change({health:'healthy'});
  const receipt=read(file);
  receipt.feedback.sageMode='private';
  receipt.workflow.taskId='guided-setup-'+hash(JSON.stringify(receipt.feedback)).slice(0,36);
  write(file,receipt);
  f.run('prepare',null,/differs from the installed transaction/u);
  assert.deepEqual(f.attempts(),[]);
});

test('A committed installation interrupted before saving the transaction can recover once',t=>{
  const f=fixture(t);
  const {id}=f.initialize({sageMode:'manual'});
  f.change({health:'broken'});
  assert.equal(f.run('apply',id,'repair-needed').status,'repair-needed');
  // Simulate the gap between the helper's commit and the wizard's local receipt.
  const transaction=path.join(f.records,'transaction-'+f.tx+'.json');
  unlinkSync(transaction);
  f.change({health:'healthy'});
  assert.equal(f.run('prepare').statusSnapshot.numericFeedback,'enabled');
  assert.equal(read(transaction).reviewDigest,id);
  assert.equal(f.run('prepare').status,'installed');
  assert.equal(f.attempts().length,1);
});

test('A later installation revision cannot consume an unfinished first-install invitation',t=>{
  const f=fixture(t);
  const {id}=f.initialize();
  f.change({interrupt:true});
  f.run('apply',id);
  f.change({interrupt:false,revision:2});
  assert.equal(f.run('prepare').status,'installed');
  assert.equal(f.attempts().length,1);
});

for (const [label,change,reason] of [
  ['a changed helper pin',{pin:{recordType:'helper-pin',digest:hash('changed')}},/Changed setup controls/u],
  ['a rollback',{journal:{direction:'rollback'}},/feedback review differs/u],
  ['an incomplete journal',{journal:{phase:'prepared'}},/feedback review differs/u],
  ['a missing publication',{journal:{forwardPublished:false}},/feedback review differs/u],
  ['a stale transaction',{current:{lastTransactionId:randomUUID()}},/transaction changed during recovery/u],
  ['a new revision under lock',{current:{revision:2}},/feedback review differs/u],
]) {
  test('The final locked check refuses '+label,t=>{
    const f=fixture(t);
    const {id}=f.initialize();
    // The unlocked status still reports a healthy revision 1. Only the file or
    // journal inspected at the point of use reveals this conflicting evidence.
    f.change(change);
    f.run('apply',id,reason);
    assert.deepEqual(f.attempts(),[]);
    assert.equal(existsSync(f.done),false);
  });
}

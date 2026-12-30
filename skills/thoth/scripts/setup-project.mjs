import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [action, configFile, argument] = process.argv.slice(2);
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const json = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/u, ''));
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// The setup plan covers its task ID. Bind the external interview choice and
// wizard timestamp to that plan without putting them in the project guides.
const guidedTask = feedback => 'guided-setup-'+sha(JSON.stringify(feedback)).slice(0,36);
const inheritsFeedback = receipt => receipt.feedback?.numericFeedback==='inherit' &&
  ['suggest','private','manual'].includes(receipt.feedback.sageMode);
const transactionRecord = receipt => ({
  reviewDigest:receipt.reviewDigest,manifestHash:receipt.manifestHash,memorySource:receipt.memorySource,
  ...(inheritsFeedback(receipt)?{feedbackPending:true}:receipt.feedback?{feedbackOff:true}:{})
});
const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return !rel || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
};
async function putOnce(file, record) {
  const content = JSON.stringify(record, null, 2);
  try { await writeFile(file, content, {flag:'wx'}); }
  catch (error) {
    if (error.code !== 'EEXIST' || await readFile(file,'utf8') !== content) throw error;
  }
}

async function main() {
  if (action === '--help') return {usage:'Use the bootstrap-selected Node to run this installed skill script with one action and the absolute bootstrap JSON path from outside the project.',
    prepare:'Inspect without initializing. For new projects, return the external interview directory, candidates and interview template.',
    initialize:'After installation authorization, supply the provisional preview digest to initialize controls, capture evidence and generate the concrete review. This writes to the checkout.',
    review:'Supply your completed external interview file as the third argument. summary describes project intent, optional intentSource points to an actual interview event or inspected project guide; without a locator the helper stores a curated, explicitly attributed summary, hostEvidence binds actual delegation capability to an observed source, documents maps every topic to reviewed existing paths or new Markdown content, and procedureReviews describes the actual compatibility review for each packaged default.',
    apply:'Supply the returned reviewDigest. Keep the original receipt for interruption recovery. The helper rechecks the project and installs the reviewed files before Doctor and managed memory initialization.',
    status:'Read actual installation and pending transaction identities.',resume:'Supply the original transaction ID. After recovery use prepare to verify the installation and initialize any pending memory.',rollback:'Supply the original transaction ID for an explicitly chosen rollback.'};
  requireThat(['prepare','review','initialize','apply','status','resume','rollback'].includes(action) && configFile,
    'Usage: setup-project.mjs prepare|review|initialize|apply|status|resume|rollback <trusted bootstrap JSON file> [interview file, digest, or transaction ID]');
  const c = await json(configFile);
  const unix = process.platform === 'darwin' || process.platform === 'linux';
  const nativeKey = unix ? 'pythonExecutable' : 'powershellExecutable';
  const nativeName = unix ? 'python' : 'powershell';
  requireThat(unix ? c.schemaVersion === 2 : c.schemaVersion === 1, 'Bootstrap binding does not match this platform');
  for (const key of ['nodeExecutable','helperRoot','entrypoint',nativeKey,'gitExecutable','codexExecutable','codexHome','projectRoot','storageRoot'])
    requireThat(path.isAbsolute(c[key]), 'Expected an absolute bootstrap path for ' + key);
  for (const key of ['projectId','checkoutId']) requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(c[key]),'Invalid bootstrap ID ' + key);
  requireThat(/^[0-9a-f]{64}$/.test(c.pinDigest), 'Missing bootstrap helper pin');
  const executablePath = await realpath(process.execPath);
  const selectedNodePath = await realpath(c.nodeExecutable);
  requireThat(unix ? executablePath === selectedNodePath : executablePath.toLowerCase() === selectedNodePath.toLowerCase(), 'Run using the bootstrap-selected Node executable');
  const root = await realpath(c.projectRoot);
  const storage = await realpath(c.storageRoot);
  for (const external of [configFile,storage,c.helperRoot,c.nodeExecutable,c.codexExecutable,c.gitExecutable,c[nativeKey]])
    requireThat(!inside(root, await realpath(external)), 'Bootstrap inputs must live outside the target project');
  requireThat(!inside(storage, root), 'Storage must be separate from the target project');
  requireThat(path.resolve(c.entrypoint) === path.join(c.helperRoot,'dist','packages','cli','src','main.js'), 'Unexpected helper entrypoint');
  const native = ['--native-'+nativeName,c[nativeKey],'--native-'+nativeName+'-sha256',sha(await readFile(c[nativeKey])),
    '--native-git',c.gitExecutable,'--native-git-sha256',sha(await readFile(c.gitExecutable))];
  if (unix) {
    requireThat(c.codexVersion === '0.171.0' && /^[0-9a-f]{64}$/.test(c.codexSha256), 'Missing supported Codex bootstrap identity');
    requireThat(sha(await readFile(c.codexExecutable)) === c.codexSha256, 'The selected Codex executable changed since bootstrap');
    native.push('--native-codex',c.codexExecutable,'--native-codex-sha256',c.codexSha256,'--native-codex-version',c.codexVersion);
  }
  if(c.nativePrefix) requireThat(JSON.stringify(c.nativePrefix)===JSON.stringify(native),'The native tools differ from the bootstrap observation.');
  // Setup evidence belongs to the original checkout, even after a folder rename.
  const origin = c.originalRoot ?? root;
  if (c.originalRoot !== undefined) {
    requireThat(path.isAbsolute(origin) && path.dirname(origin)===path.dirname(root) &&
      path.resolve(origin)===origin, 'Invalid project rename origin');
    const key = sha(unix ? origin : origin.toLowerCase()).slice(0,24);
    requireThat(c.projectId==='project-'+key && c.checkoutId==='checkout-'+key &&
      path.basename(path.dirname(storage))===key,'Project rename differs from bootstrap identity');
  }
  const records = path.join(storage,'guided-setup',sha(origin).slice(0,32));
  let receiptDirectoryVerified=false;
  function runHelper(args, input) {
    const proc = spawnSync(c.nodeExecutable,[c.entrypoint,...native,...args],{
      cwd:c.helperRoot,encoding:'utf8',input:input === undefined ? undefined : JSON.stringify(input),maxBuffer:48*1024*1024,windowsHide:true,
    });
    if (proc.error) throw proc.error;
    let report;
    try { report = JSON.parse(proc.stdout); }
    catch { throw new Error('Helper ' + args[0] + ' failed: '+(proc.stderr || proc.stdout).slice(-3000)); }
    if (proc.status !== 0 && !(args[0]==='doctor' && report.status==='diagnosed' && report.diagnosis)) {
      const error = new Error('Helper refused ' + args.slice(0,2).join(' ') + '. Inspect its result before continuing.');
      error.report = report; if(receiptDirectoryVerified) error.receiptDirectory=records; throw error;
    }
    return report;
  }
  const binding = runHelper(['helper','--json']);
  requireThat(binding.pin.digest === c.pinDigest, 'The selected helper differs from the bootstrap pin');
  const load = async (pkg, name) => import(pathToFileURL(path.join(c.helperRoot,'dist','packages',pkg,'src',name+'.js')));
  const {canonicalProjectRoot,readArtifact,resolveArtifactPath} = await load('filesystem','project-files');
  requireThat((await canonicalProjectRoot(root)) === root, 'Noncanonical project directory');
  const {DOCUMENT_TOPICS,DOCUMENT_OWNERS,AGENT_ROLES} = await load('contracts','index');
  const {DEFAULT_PROCEDURES,procedureSourceDigest} = await load('contracts','default-baseline');
  const {digestDiscoveryInventory,digestSetupProposal} = await load('contracts','setup');
  const {contentOf} = await load('contracts','reconciliation');
  const {loadCanonicalBundle} = await load('render','index');
  const args = ['--project',root,'--storage',storage];
  const host = ['--codex-executable',c.codexExecutable,'--codex-home',c.codexHome];
  await mkdir(records,{recursive:true});
  requireThat(await canonicalProjectRoot(records) === records,'Unsafe setup receipt directory');
  receiptDirectoryVerified=true;
  const status = () => runHelper(['setup','status',...args,'--json']);
  const doctor = () => runHelper(['doctor',...args,'--json']);
  async function refreshStatus(installArgs=[], proof) {
    const skipped = reason => ({status:'not-refreshed',reason});
    try {
      const python=c.pythonExecutable;
      const expected=c.pythonSha256 ?? (unix ? c.nativePrefix?.[3] : null);
      if (!python || !path.isAbsolute(python) || !expected)
        return skipped('Bootstrap has no trusted Python identity. Refresh the binding to enable status snapshots.');
      const interpreter=await realpath(python);
      if (inside(root,interpreter) || sha(await readFile(interpreter))!==expected)
        return skipped('The bootstrap Python identity could not be verified.');
      const skills=path.join(c.codexHome,'skills');
      const relative='thoth-sage/scripts/sage.py';
      if (inside(root,await realpath(skills)) ||
          fileURLToPath(import.meta.url)!==await realpath(path.join(skills,'thoth','scripts','setup-project.mjs')) ||
          !await readArtifact(skills,relative))
        return skipped('The trusted sibling Sage skill is unavailable.');
      const script=await realpath(path.join(skills,relative));
      if (inside(root,script) || !inside(await realpath(skills),script))
        return skipped('The Sage script must reside in the external skill installation.');
      const proc=spawnSync(interpreter,['-I',script,'refresh-status',...installArgs],{
        input:proof ? JSON.stringify(proof) : undefined,
        cwd:root,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:1024*1024,
      });
      if (proc.status!==0) return skipped('Sage could not refresh the local snapshot. Check project protection and Sage status.');
      const result=JSON.parse(proc.stdout);
      requireThat(result && typeof result==='object' && !Array.isArray(result),'Invalid Sage response');
      return result;
    } catch {
      return skipped('Could not verify the installed Sage skill or read its status result.');
    }
  }
  function attached(state) {
    requireThat(!state.pendingTransactions?.length, 'Pending setup transaction: '+JSON.stringify(state.pendingTransactions)+'. Use status and the original transaction identity.');
    requireThat(state.status !== 'detached' && state.installation?.projectId === c.projectId && state.installation?.checkoutId === c.checkoutId,
      'Existing workspace has different IDs or is detached');
    if(state.installation.installedVersion) requireThat(state.installation.installedHelperPinStatus==='validated' && state.installation.installedHelperPinDigest===c.pinDigest,'The existing installation is bound to a different helper. Recover its original bootstrap selection or use the managed update procedure.');
    return Boolean(state.installation.installedVersion);
  }
  const maybeJson=async file=>{
    try { return await json(file); }
    catch(error) { if(error.code==='ENOENT') return null; throw error; }
  };
  let nativeReady=false;
  async function withTransaction(tx, inspect) {
    if (!nativeReady) {
      const {consumeNativeLaunchPrefix}=await load('filesystem','launch-context');
      await consumeNativeLaunchPrefix([...native,'setup']);
      nativeReady=true;
    }
    const {openWindowsWorkspace}=await load('transactions','windows-workspace');
    const {digestRecord}=await load('contracts','reconciliation');
    const ws=await openWindowsWorkspace({projectRoot:root,storageRoot:storage,projectId:c.projectId,checkoutId:c.checkoutId,creationPolicy:'existing-only'});
    try {
      return await ws.withExclusiveLock(async()=>{
        requireThat(!(await ws.pendingTransactions()).length,'A pending transaction requires recovery.');
        const current=await ws.readInstallation();
        requireThat(current.lastTransactionId===tx,'The installed transaction changed during recovery.');
        const journal=await ws.loadTransaction(tx);
        requireThat(journal.coreDigest===digestRecord(journal.core) && journal.core.transactionId===tx,
          'The installed transaction receipt is invalid.');
        return inspect(current,journal);
      });
    } finally { await ws.close(); }
  }
  // A manifest describes routing. Multiple reviews can share that exact routing while
  // preserving different user-owned guide bytes. Only a committed transaction selects a review.
  async function committedIntent(state, marker, verifyPlan=false) {
    const tx=state.installation.lastTransactionId;
    requireThat(/^[a-zA-Z0-9-]{1,128}$/.test(tx),'Invalid installed transaction identity.');
    const identity=path.join(records,'transaction-'+tx+'.json');
    const saved=await maybeJson(identity);
    if(saved) {
      requireThat(saved.manifestHash===marker?.sha256,'Recorded transaction manifest differs from the installed manifest.');
      if (!verifyPlan || !saved.feedbackPending) return saved;
    }
    const {taskId,planDigest}=await withTransaction(tx,(_,journal)=>({
      taskId:journal.core.plan.taskId,planDigest:journal.core.planDigest
    }));
    const reviewFile=async digest=>{
      requireThat(/^[0-9a-f]{64}$/.test(digest),'Invalid stored review digest.');
      return json(path.join(records,digest+'.json'));
    };
    let receipt;
    if(/^guided-setup-[0-9a-f-]{36}$/.test(taskId)) {
      const pending=await json(path.join(records,'intent-'+taskId+'.json'));
      receipt=await reviewFile(pending.reviewDigest);
      requireThat(receipt.workflow.taskId===taskId && receipt.planDigest===planDigest && receipt.manifestHash===marker?.sha256,
        'The reviewed intent differs from the installed transaction.');
    } else if(taskId==='guided-setup' && marker) {
      // Compatibility for already-issued reviews with the old shared task ID.
      const candidates=[];
      for(const name of await readdir(records)) {
        if(!/^[0-9a-f]{64}-preview\.json$/.test(name)) continue;
        const preview=await json(path.join(records,name));
        if(preview.planDigest!==planDigest) continue;
        const old=await reviewFile(name.slice(0,64));
        if(old.manifestHash!==marker.sha256 || old.workflow.taskId!==taskId) continue;
        const inspected=await readArtifact(root,old.memorySource.path);
        if(inspected?.sha256===old.memorySource.sha256) candidates.push(old);
      }
      if(candidates.length!==1) throw new Error('The legacy guided setup has no unique review matching its committed transaction and project authority. Retain original receipts and recover its decision source before seeding memory.');
      receipt=candidates[0];
    } else return null;
    const record=transactionRecord(receipt);
    await putOnce(identity,record);
    return record;
  }
  async function finish(state, memorySource) {
    requireThat(attached(state),'Expected an installed workspace');
    const health=doctor();
    const diagnosis=health.diagnosis;
    const issues=(diagnosis?.findings??[]).filter(item=>!['healthy','preserved'].includes(item.status) || item.code==='project-absent');
    if (diagnosis?.status!=='healthy' || issues.length) return {status:'repair-needed',installation:state.installation,doctor:diagnosis,issues};
    const artifact=await readArtifact(root,'.thoth/render-manifest.json');
    requireThat(artifact,'Managed render manifest is missing.');
    const manifest=JSON.parse(artifact.bytes.toString('utf8'));
    for(const topic of DOCUMENT_TOPICS) {
      const route=manifest.authorities.find(item=>item.topic===topic && ['create','reuse'].includes(item.choice));
      if(!route || !await readArtifact(root,route.path)) issues.push({topic,code:'required-authority-missing',path:route?.path??null});
    }
    for(const role of AGENT_ROLES) {
      if(!await readArtifact(root,'.thoth/agents/'+role+'/ROLE.md')) issues.push({role,code:'required-charter-missing'});
    }
    if(issues.length) return {status:'repair-needed',installation:state.installation,doctor:diagnosis,issues};
    const checkpoint=path.join(records,'memory-'+artifact.sha256+'.json');
    let ready=false;
    try { ready=(await json(checkpoint)).status==='ready'; }
    catch(error) { if(error.code!=='ENOENT') throw error; }
    const {initializeMemory}=await import('./setup-memory.mjs');
    const memory=await initializeMemory({config:{...c,memorySource:ready?undefined:memorySource},runHelper});
    if(!ready && memory.status==='ready') await putOnce(checkpoint,memory);
    // Older pinned helpers remain usable; never invent support from the user skill version.
    const documentSupport=typeof (await load('setup','index')).diagnoseSetupDocuments==='function';
    const documentReport=documentSupport?runHelper(['doctor',...args,'--documents','--json']):null;
    const documents=documentReport?.documents??{status:'not-checked',semanticReview:'not-run',reason:'Selected helper lacks document diagnostics.'};
    if(documentSupport && documentReport.acceptableForExit!==true)
      return {status:'repair-needed',installation:state.installation,doctor:diagnosis.status,memory,documents,issues:documents.findings??[]};
    return {status:'installed',installation:state.installation,doctor:diagnosis.status,memory,documents,semanticReview:'not-run',authorityCount:DOCUMENT_TOPICS.length,roleCount:AGENT_ROLES.length};
  }
  // Only the verified first guided installation can invite Sage to consult
  // Main. Older receipts, existing installations and sync never imply consent.
  async function completeSetup(state, intent, recovering=false) {
    const result=await finish(state,intent?.memorySource);
    if (result.status!=='installed') return result;
    const tx=state.installation.lastTransactionId;
    const done=path.join(records,'feedback-'+tx+'.json');
    // A retry reads the completed memory seed without creating it again.
    const pending=intent?.feedbackPending && state.installation.revision===1 &&
      !c.originalRoot && !await maybeJson(done) &&
      (result.memory?.status==='ready' ||
        (result.memory?.status==='readable' && result.memory.seed==='unchanged' &&
          (await maybeJson(path.join(records,'memory-'+intent.manifestHash+'.json')))?.status==='ready'));
    if (!pending) {
      if (!recovering) {
        result.statusSnapshot=await refreshStatus();
        if (intent?.feedbackOff) result.statusSnapshot.numericFeedback='off';
      }
      return result;
    }
    const file=path.join(records,intent.reviewDigest+'.json');
    const receipt=await json(file);
    const f=receipt.feedback;
    requireThat(inheritsFeedback(receipt) && receipt.workflow.taskId===guidedTask(f) &&
      receipt.reviewDigest===intent.reviewDigest && receipt.manifestHash===intent.manifestHash &&
      f.pinDigest===c.pinDigest && receipt.pinDigest===c.pinDigest &&
      f.projectId===c.projectId && f.checkoutId===c.checkoutId,
      'The numeric feedback preference does not match the installed setup review.');
    // Keep the lease through the local grant. Sage never opens the workspace database.
    await withTransaction(tx,async(current,journal)=>{
      if (await maybeJson(done)) return;
      const {plan,planDigest}=journal.core;
      requireThat(current.revision===1 && current.canonicalProjectRoot===root &&
        current.projectId===c.projectId && current.checkoutId===c.checkoutId &&
        journal.phase==='complete' && journal.direction==='forward' && journal.forwardPublished===true &&
        plan.fromVersion===null && plan.projectRoot===root && plan.projectId===c.projectId &&
        plan.checkoutId===c.checkoutId && plan.taskId===receipt.workflow.taskId &&
        plan.planDigest===planDigest && planDigest===receipt.planDigest,
        'The feedback review differs from the installed transaction.');
      const controlHash=async name=>{
        const items=plan.artifacts.filter(item=>item.path===name);
        const hash=(await readArtifact(root,name))?.sha256;
        requireThat(hash && items.length===1 && items[0].incoming?.sha256===hash,'Changed setup controls.');
        return hash;
      };
      const manifestHash=await controlHash('.thoth/render-manifest.json');
      const pinHash=await controlHash('.thoth/helper-pin.json');
      requireThat(manifestHash===receipt.manifestHash,'Changed setup manifest.');
      const proof={schemaVersion:1,transactionId:tx,projectRoot:root,storageRoot:storage,projectId:c.projectId,
        checkoutId:c.checkoutId,taskId:plan.taskId,planDigest,manifestHash,pinHash};
      const snapshot=await refreshStatus(['--new-install',file,'--install-transaction',tx],proof);
      result.statusSnapshot=snapshot;
      if (['enabled','already-enabled','off','ineligible'].includes(snapshot.numericFeedback)) {
        await putOnce(done,{reviewDigest:intent.reviewDigest});
      }
    });
    return result;
  }
  if (action === 'status') return status();
  if (action === 'resume' || action === 'rollback') {
    requireThat(nonempty(argument),'Supply the original transaction ID');
    const result=runHelper(['setup',action,...args,'--transaction',argument,'--json']);
    if (action==='resume' && result.status==='applied' && result.transactionId===argument &&
        result.installation?.lastTransactionId===argument && result.installation.installedVersion)
      result.statusSnapshot=await refreshStatus();
    return result;
  }
  if (action === 'prepare') {
    const existing = await readArtifact(root,'.thoth/helper-pin.json');
    const marker = await readArtifact(root,'.thoth/render-manifest.json');
    const existingState = existing || marker || await readArtifact(root,'.thoth/local/storage.json') ? status() : null;
    if (existingState && attached(existingState)) {
      // A verified pre-upgrade memory checkpoint needs only readback on repeat.
      const ready=marker && await maybeJson(path.join(records,'memory-'+marker.sha256+'.json'));
      // A moved, installed checkout is read back as-is. Never replay the original
      // guide seeding operation against a newer render manifest.
      const tx=existingState.installation.lastTransactionId;
      const recoverFeedback=!c.originalRoot && existingState.installation.revision===1 &&
        /^[a-zA-Z0-9-]{1,128}$/.test(tx) && !await maybeJson(path.join(records,'feedback-'+tx+'.json')) &&
        (await maybeJson(path.join(records,'transaction-'+tx+'.json')))?.feedbackPending===true;
      const intent=c.originalRoot || (ready?.status==='ready' && !recoverFeedback)
        ? null : await committedIntent(existingState,marker,true);
      return completeSetup(existingState,intent,true);
    }
    requireThat(!existing && !marker,'Existing Thoth project markers lack a matching installation. Recover the original external state.');
    const scan = runHelper(['discover','--project',root,'--json']);
    const defaults = Object.fromEntries(DOCUMENT_TOPICS.map(topic=>[topic,{path:topic.toUpperCase().replace('-','_')+'.md',content:null}]));
    return {status:'interview',existingAuthorities:scan.authorities,commands:scan.commands,instructions:scan.instructions,coverage:scan.coverage,
      interviewFileDirectory:records,template:{sageMode:'suggest',numericFeedback:'inherit',summary:'',intentSource:null,hostEvidence:{source:null,summary:'',availability:'unknown',compatibility:'unknown',configuration:'unknown'},documents:defaults,
      procedureReviews:Object.fromEntries(DEFAULT_PROCEDURES.map(p=>[p.capabilityId,'']))},
      instructions:'Offer Sage isolated, suggest (default), private or manual. Confirm and configure the lesson mode separately after setup. Numeric feedback inherits the owner\'s local Main preference on new installations. Use off to opt out. Isolated projects never enroll. Supply project intent and an actual observation of the current host delegation facility. Include genuine source locators when available. Set availability, compatibility and configuration only from actual observation. Without a locator, authorized initialization saves each agent-authored summary as a curated input capture under .thoth, with unknown original identity and time. Omit secrets and raw transcripts. Map each topic to its current guide, or draft project-specific Markdown in content for a missing path. Leave content null to preserve existing files. Read the packaged defaults and give each an honest compatibility review based on the interview. Save this JSON outside the project and pass its path to review.'};
  }
  if (action === 'apply') {
    requireThat(/^[a-f0-9]{64}$/.test(argument),'Supply the digest returned by review');
    const receipt=await json(path.join(records,argument+'.json'));
    requireThat(receipt.pinDigest === c.pinDigest && receipt.reviewDigest === argument,'Review identity mismatch');
    if (receipt.feedback) requireThat(receipt.workflow.taskId===guidedTask(receipt.feedback),'Setup feedback choice changed after review.');
    const before=status();
    let after=before;
    const installed=attached(before);
    if (!installed) {
      if(receipt.planDigest) await putOnce(path.join(records,'intent-'+receipt.workflow.taskId+'.json'),{reviewDigest:argument});
      const applied=runHelper(['setup','apply',...args,...host,'--request-stdin','--expected-review',argument,'--json'],receipt.workflow);
      after=status();
      requireThat(attached(after) && applied.status==='applied' && applied.reviewDigest===argument && applied.transactionId===after.installation.lastTransactionId,
        'The completed apply does not match the current installed transaction. Inspect its original receipt.');
      await putOnce(path.join(records,'transaction-'+applied.transactionId+'.json'),transactionRecord(receipt));
    }
    const intent=await committedIntent(after,await readArtifact(root,'.thoth/render-manifest.json'),installed);
    requireThat(intent?.reviewDigest===argument,'This review did not produce the installed transaction.');
    return completeSetup(after,intent);
  }
  const initializing=action==='initialize';
  if(initializing) requireThat(/^[a-f0-9]{64}$/.test(argument),'Supply the provisional preview digest');
  else requireThat(nonempty(argument) && !inside(root,await realpath(argument)),'Supply an external interview file');
  const interview=initializing ? (await json(path.join(records,'provisional-'+argument+'.json'))).interview : await json(argument);
  requireThat((interview.sageMode===undefined || ['isolated','suggest','private','manual'].includes(interview.sageMode)),'Unknown Sage mode');
  const numericFeedback=interview.numericFeedback===undefined?'inherit':interview.numericFeedback;
  requireThat(['inherit','off'].includes(numericFeedback),'Use inherit or off for numeric feedback.');
  requireThat(nonempty(interview.summary) && nonempty(interview.hostEvidence?.summary),'Interview summary and observed delegation evidence are required');
  const observedHost=interview.hostEvidence;
  requireThat(observedHost.availability==='available' && observedHost.compatibility==='compatible' &&
    ['configured','not-required'].includes(observedHost.configuration),'Delegated setup requires observed available, compatible delegation and verified configuration. Resolve unknown or unavailable capabilities before continuing.');
  const inventory=runHelper(['discover','--project',root,'--json']);
  const documents=[];
  for(const topic of DOCUMENT_TOPICS){
    const doc=interview.documents?.[topic];
    requireThat(doc && nonempty(doc.path) && doc.path.toLowerCase().endsWith('.md') && (topic!=='agents'||doc.path==='AGENTS.md'),'Invalid guide for '+topic);
    const local=await readArtifact(root,doc.path);
    requireThat(local ? doc.content===null : nonempty(doc.content),'Check draft or existing guide for '+topic);
    documents.push({topic,path:doc.path,prior:local?.sha256??null,action:!local?'create':topic==='agents'?'merge':'preserve'});
  }
  for(const p of DEFAULT_PROCEDURES) requireThat(nonempty(interview.procedureReviews?.[p.capabilityId]),'Review packaged procedure '+p.capabilityId);
  const provisional={root,storage,projectId:c.projectId,checkoutId:c.checkoutId,pin:c.pinDigest,inventory:digestDiscoveryInventory(inventory),documents,interview};
  const previewDigest=sha(JSON.stringify(provisional));
  if(!initializing){
    const previewPath=path.join(records,'provisional-'+previewDigest+'.json');
    await putOnce(previewPath,provisional);
    return {status:'provisional',sagePreference:interview.sageMode ?? 'suggest',numericFeedback:interview.sageMode==='isolated'?'off':numericFeedback,previewDigest,previewPath,documents,roles:AGENT_ROLES,exercise:'not-run',
      next:'Review drafts and mappings. Only when authorized to write setup controls and curated summaries, run initialize with previewDigest. Inspect the resulting concrete review before apply.'};
  }
  requireThat(argument===previewDigest,'The project or interview changed. Repeat review before initialization.');
  const state=await readArtifact(root,'.thoth/local/storage.json') ? status() :
    runHelper(['setup','init',...args,'--project-id',c.projectId,'--checkout-id',c.checkoutId,'--json']);
  requireThat(!attached(state),'Project is already installed. Use prepare to verify it.');
  const {validateInputCapture}=await load('contracts','input-capture');
  const at=new Date().toISOString();
  async function captureSummary(key,text) {
    const id=key+'-'+sha(Buffer.from(text)).slice(0,32);
    const relative='.thoth/'+id+'.json';
    const input={schemaVersion:1,recordType:'input-capture',captureId:id,projectId:c.projectId,scopeDirectory:'.',decisionKey:key,text,
      capturedAt:at,occurredAt:null,origin:'delegated-context',nativeLocator:null,gaps:['Agent-authored summary of accessible context. Original message identity and time are unavailable.']};
    requireThat(validateInputCapture(input).valid,'Invalid curated setup evidence for '+key);
    const destination=await resolveArtifactPath(root,relative,{allowMissingLeaf:true});
    try { await writeFile(destination,JSON.stringify(input,null,2)+'\n',{flag:'wx'}); }
    catch(error) { if(error.code!=='EEXIST') throw error; }
    const captured=await readArtifact(root,relative);
    requireThat(captured,'Could not read curated evidence');
    const existing=JSON.parse(captured.bytes.toString('utf8'));
    requireThat(validateInputCapture(existing).valid && Object.keys(input).every(k=>k==='capturedAt'||JSON.stringify(input[k])===JSON.stringify(existing[k])),'Existing capture differs. Keep it and inspect its provenance.');
    return {kind:'project-file',path:relative,sha256:captured.sha256};
  }
  const source=interview.hostEvidence.source ?? await captureSummary('guided-host-inspection',interview.hostEvidence.summary);
  requireThat(source?.kind==='host-event' || source?.kind==='external-url' && nonempty(source.revision) || source?.kind==='project-file' && !interview.hostEvidence.source,'Supply a real, version-bound host capability source');

  const evidence=[{evidenceId:'host',kind:'inspection',source,observedAt:at,summary:interview.hostEvidence.summary}];
  let intentSource=interview.intentSource ?? await captureSummary('guided-project-intent',interview.summary);
  if(intentSource?.kind==='project-file'){
    const observed=await readArtifact(root,intentSource.path);
    requireThat(observed && (!intentSource.sha256 || observed.sha256===intentSource.sha256),'The interview authority changed or is unavailable.');
    intentSource={kind:'project-file',path:intentSource.path,sha256:observed.sha256};
  }
  requireThat(intentSource?.kind==='host-event' || intentSource?.kind==='project-file','Supply the actual project intent source in intentSource (host-event or inspected project-file).');
  evidence.push({evidenceId:'interview',kind:'inspection',source:intentSource,observedAt:at,summary:'The setup agent identifies this source as the basis of the project intent summary.'});
  const claims=[{id:'setup-intent',decisionKey:'guided-setup',classification:'inferred',summary:interview.summary,confidence:'medium',evidenceIds:['interview']}];
  const authorities=[], drafts=[], files=new Map();
  let memorySource;
  for(const topic of DOCUMENT_TOPICS) {
    const doc=interview.documents?.[topic];
    requireThat(doc && nonempty(doc.path) && doc.path.toLowerCase().endsWith('.md'),'Expected Markdown guide for '+topic);
    if(topic==='agents') requireThat(doc.path==='AGENTS.md','The root routing path must be AGENTS.md');
    const local=await readArtifact(root,doc.path);
    const creating=!local, key='authority-'+topic;
    requireThat(creating ? nonempty(doc.content) : doc.content===null, creating?'Draft required for '+doc.path:'Existing document must be preserved: '+doc.path);
    let claimId='setup-intent';
    if(local) {
      const evidenceId='file-'+topic;
      evidence.push({evidenceId,kind:'inspection',source:{kind:'project-file',path:doc.path,sha256:local.sha256},observedAt:at,summary:'Existing authority inspected for '+topic});
      claims.push({id:key,decisionKey:key,classification:'observed',summary:'Reuse the reviewed project authority '+doc.path,confidence:'high',evidenceIds:[evidenceId]});
      claimId=key;
    }
    if(creating) {
      requireThat(!files.has(doc.path),'Do not generate multiple drafts for a single absent guide');
      drafts.push({path:doc.path,content:contentOf(Buffer.from(doc.content))});
    }
    authorities.push({topic,owner:DOCUMENT_OWNERS[topic],decisionKey:key,choice:creating?'create':'reuse',path:doc.path,claimIds:[claimId],reason:creating?'Seed the missing project guide from the setup interview.':'Preserve the existing authority named during discovery.'});
    if(!files.has(doc.path) || topic==='agents') files.set(doc.path,{path:doc.path,kind:'document',action:creating?'propose-create':topic==='agents'?'propose-merge':'preserve',ownership:topic==='agents'&&!creating?'mixed':'project',sourceState:creating?'absent':'existing',sourceHash:local?.sha256??null,reason:'Use the reviewed authority and preserve existing project text.'});
    if(topic==='project') memorySource={path:doc.path,sha256:local?.sha256??sha(Buffer.from(doc.content)),capturedAt:at};
  }
  const roles=AGENT_ROLES.map(role=>({role,status:'selected',claimIds:['setup-intent'],reason:'Provide the '+role+' charter for applicable project tasks.'}));
  const bindings=AGENT_ROLES.map(role=>({role,capabilityId:role==='coordinator'?'host-delegation':'specialist-'+role,required:true,
    provider:{id:'codex-'+role,kind:'host',name:'Codex delegated '+role,source,version:null,applicability:'applicable',compatibility:observedHost.compatibility,availability:observedHost.availability,configuration:observedHost.configuration,exercise:'not-run',evidenceIds:['host']},
    fallback:null,fallbackLimitations:null,reason:'The observed delegation facility can supply the selected responsibility using its charter.'}));
  const workflows=[{action:'project-coordination',owner:'thoth',providerId:'codex-coordinator',thothAutomaticTrigger:false,claimIds:['setup-intent'],reason:'Use Thoth coordination when requested and preserve existing project process.'}];
  const scan=runHelper(['discover','--project',root,'--json']);
  const assessment={schemaVersion:1,recordType:'setup-assessment',assessmentId:'guided-setup',projectId:c.projectId,scopeDirectory:'.',projectRoot:scan.projectRoot,inventoryDigest:digestDiscoveryInventory(scan),recordedAt:at,
    evidence,claims,conflicts:[],reviewedAnswers:[],questions:[],authorities,roles,bindings,workflows,files:[...files.values()],limitations:['Interview content is an agent-authored synthesis. Deployment, tool execution and raw transcript coverage require separate evidence.']};
  const setup={schemaVersion:1,recordType:'setup-request',assessment,answers:[]};
  const proposal=runHelper(['propose','--project',root,'--request-stdin','--json'],setup);
  requireThat(proposal.status==='ready','Unresolved setup proposal: '+JSON.stringify(proposal.issues));
  const bundle=await loadCanonicalBundle();
  const capabilities=DEFAULT_PROCEDURES.map(p=>{
    const summary=interview.procedureReviews?.[p.capabilityId];
    requireThat(nonempty(summary),'Review packaged procedure '+p.capabilityId);
    const resources=p.requiredPaths.map(file=>({path:file,sha256:bundle.files.find(b=>b.path===file).content.sha256}));
    return {capabilityId:p.capabilityId,selection:{selection:'procedure',procedureId:p.procedureId,review:{proposalDigest:digestSetupProposal(proposal),sourceDigest:procedureSourceDigest(p.procedureId,resources),status:'compatible',summary}}};
  });
  const feedback={schemaVersion:1,issuedAt:at,sageMode:interview.sageMode ?? 'suggest',
    numericFeedback:interview.sageMode==='isolated'?'off':numericFeedback,previewDigest,nonce:randomUUID(),
    projectId:c.projectId,checkoutId:c.checkoutId,pinDigest:c.pinDigest};
  const workflow={schemaVersion:4,recordType:'setup-workflow-request',setup,taskId:guidedTask(feedback),routingPath:'AGENTS.md',roleMode:'delegated',documents:drafts,baseline:{schemaVersion:2,profile:'thoth-defaults',revision:2,capabilities}};
  const review=runHelper(['setup','review',...args,...host,'--request-stdin','--json'],workflow);
  requireThat(review.status==='reviewed' && /^[a-f0-9]{64}$/.test(review.reviewDigest),'Setup review was ineligible');
  const manifestHash=review.preview.artifacts.find(item=>item.path==='.thoth/render-manifest.json')?.incoming?.sha256;
  requireThat(/^[a-f0-9]{64}$/.test(manifestHash),'Expected the reviewed managed manifest.');
  await putOnce(path.join(records,review.reviewDigest+'.json'),{pinDigest:c.pinDigest,reviewDigest:review.reviewDigest,planDigest:review.preview.planDigest,manifestHash,workflow,memorySource,feedback});
  const previewPath=path.join(records,review.reviewDigest+'-preview.json');
  await putOnce(previewPath,review.preview);
  return {status:'reviewed', reviewDigest:review.reviewDigest, previewPath, numericFeedback:feedback.numericFeedback,sagePreference:feedback.sageMode, changes:review.preview.artifacts.map(({path,action,ownership,conflict})=>({path,action,ownership,...(conflict?{conflict}: {})})), roles:AGENT_ROLES,authorities:authorities.map(({topic,path,choice})=>({topic,path,choice})), memorySource};
}
try {const result=await main(); console.log(JSON.stringify(result,null,2)); if(result.status==='repair-needed') process.exitCode=1;}
catch(error) {
  let details=error.report, receipt;
  if(details && error.receiptDirectory) {
    receipt=path.join(error.receiptDirectory,'failed-'+randomUUID()+'.json');
    try { await putOnce(receipt,details); details={status:details.status,errors:details.errors,issues:details.proposal?.issues,renderIssues:details.rendered?.issues,hostIssues:details.hostReview?.issues,transactionId:details.transactionId,pendingTransactions:details.pendingTransactions}; }
    catch { receipt=undefined; }
  }
  console.error(JSON.stringify({status:'failed',error:error.message,helper:details,receipt},null,2)); process.exitCode=1;
}

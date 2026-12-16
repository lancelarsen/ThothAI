import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { digestInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { digestRecord, type ReconciliationRequestV2, type ReconciliationRequestV3 } from "../../contracts/src/reconciliation.js";
import { reconcileArtifact, type ReconciliationPreview } from "../../reconcile/src/preview.js";
import { createRoutingBlock } from "../../reconcile/src/routing-block.js";
import { prepareUpdate, resumeUpdate, rollbackUpdate, type MutationEdge, type TransactionRecord } from "../src/index.js";
import { openTransactionStore, readTransactionBinding, TRANSACTION_STORE_FILENAME, type OpenTransactionStoreOptions, type TransactionStore } from "../src/store.js";
import { clone, content, model, plan, prepared } from "./model.js";

async function fixture(t: test.TestContext, stateOnly = false) {
  const directory = await mkdtemp(join(tmpdir(),"thoth-store-"));
  const stores: TransactionStore[] = [];
  t.after(async () => { for (const store of stores) store.close(); await rm(directory,{recursive:true,force:true}); });
  const project = join(directory,"project"), storageRoot = join(directory,"private-store");
  await mkdir(project); await mkdir(storageRoot, {mode:0o700});
  const workspace = model("store-test");
  workspace.canonicalProjectRoot = project; workspace.durable.state.canonicalProjectRoot = project;
  let transactionId: string;
  if (stateOnly) {
    const state = workspace.durable.state;
    const preview = await plan(workspace,{schemaVersion:1,recordType:"reconciliation-request",projectId:state.projectId,checkoutId:state.checkoutId,taskId:"state-only",fromVersion:state.installedVersion,toVersion:"v2",artifacts:state.artifacts.filter(item => item.ownership === "managed").map(item => ({path:item.path,ownership:item.ownership,baseline:item.baseline,incoming:item.baseline}))});
    const result = await prepareUpdate(workspace,preview); assert.equal(result.status,"prepared");
    transactionId = result.status === "prepared" ? result.transactionId : "";
  } else transactionId = await prepared(workspace);
  const record = clone(workspace.durable.journals.get(transactionId)!);
  const options: OpenTransactionStoreOptions = {storageRoot,binding:{canonicalProjectRoot:project,rootIdentity:workspace.rootIdentity,storageRootIdentity:"private-root-object"},assertLease:() => {},initialInstallation:clone(workspace.durable.state)};
  const store = openTransactionStore(options); stores.push(store);
  for (const intent of record.core.mutations) store.registerMutation(transactionId,intent);
  store.saveTransaction(record);
  return {directory,workspace,options,store,stores,record,transactionId,path:join(storageRoot,TRANSACTION_STORE_FILENAME)};
}

function raw(path: string, operation: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(path,{defensive:true,allowExtension:false});
  try { operation(db); } finally { db.close(); }
}

async function worker(options: OpenTransactionStoreOptions, transactionId: string, action: string, kill = false): Promise<Record<string,unknown>> {
  const {assertLease:_lease,...plainOptions} = options;
  const child = fork(fileURLToPath(new URL("./store-worker.js",import.meta.url)),[JSON.stringify({options:plainOptions,transactionId,action})],{stdio:["ignore","ignore","pipe","ipc"],execArgv:[]});
  let stderr = ""; child.stderr!.on("data",chunk => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(),15000);
  const exit = once(child,"exit");
  try {
    const [message] = await Promise.race([once(child,"message"),exit.then(() => { throw new Error(`Worker exited before its report: ${stderr}`); })]);
    if (kill) child.kill();
    const [code] = await exit;
    if (!kill) assert.equal(code,0,JSON.stringify(message)+stderr);
    return message as Record<string,unknown>;
  } finally { clearTimeout(timer); if (child.exitCode === null && child.signalCode === null) child.kill(); }
}

/** Stored-record fixtures exercise serialization, not coordinator derivation or native moves. */
async function routingFixture(t: test.TestContext, state: "untracked" | "installed" | "removed") {
  const directory = await mkdtemp(join(tmpdir(),"thoth-routing-store-"));
  const stores: TransactionStore[] = [];
  t.after(async () => { for (const store of stores) store.close(); await rm(directory,{recursive:true,force:true}); });
  const project = join(directory,"project"), storageRoot = join(directory,"private-store");
  await mkdir(project); await mkdir(storageRoot);
  const baseBlock = createRoutingBlock("Read the project design.","\r\n");
  const nextBlock = state === "removed" ? baseBlock : createRoutingBlock("Read the project design and current handoff.","\r\n");
  const prefix = "\ufeff# Project Rules\r\nKeep all project rules.\r\n", suffix = "\r\nLocal footer without a final newline";
  const local = content(prefix + (state === "installed" ? Buffer.from(baseBlock.contentBase64,"base64").toString() : "") + suffix);
  const identity = {recordType:"installation-state" as const,projectId:"routing-project",checkoutId:"routing-checkout",canonicalProjectRoot:project,rootIdentity:"routing-root",revision:0,lastTransactionId:null,installedVersion:"v1"};
  const before: InstallationState = state === "untracked"
    ? {...identity,schemaVersion:1,artifacts:[]}
    : {...identity,schemaVersion:2,artifacts:[{path:"AGENTS.md",ownership:"mixed",baseline:baseBlock,routing:{formatVersion:1,state}}]};
  const request: ReconciliationRequestV2 = {schemaVersion:2,recordType:"reconciliation-request",projectId:before.projectId,checkoutId:before.checkoutId,taskId:"routing-store",fromVersion:"v1",toVersion:"v2",artifacts:[{path:"AGENTS.md",ownership:"mixed",baseline:state === "untracked" ? null : baseBlock,incoming:nextBlock,routing:{formatVersion:1,state}}]};
  const artifact = await reconcileArtifact(request.artifacts[0]!,local,project);
  assert.notEqual(artifact.action,"blocked");
  const body = {schemaVersion:2 as const,recordType:"reconciliation-preview" as const,projectRoot:project,projectId:request.projectId,checkoutId:request.checkoutId,taskId:request.taskId,fromVersion:request.fromVersion,toVersion:request.toVersion,requestDigest:digestRecord(request),status:"clean" as const,artifacts:[artifact],limitations:["Store-only fixture; no native file movement or coordinator derivation is exercised."]};
  const plan: ReconciliationPreview = {...body,planDigest:digestRecord(body)};
  const transactionId = "routing-transaction";
  const after: InstallationState = {...before,schemaVersion:2,revision:1,lastTransactionId:transactionId,installedVersion:"v2",artifacts:[{path:"AGENTS.md",ownership:"mixed",baseline:nextBlock,routing:{formatVersion:1,state:state === "removed" ? "removed" : "installed"}}]};
  const rollback: InstallationState = {...before,revision:2,lastTransactionId:transactionId};
  const observation = {content:local,identity:"original-routing-file"};
  const mutations = artifact.action === "none" ? [] : [{path:"AGENTS.md",before:observation,after:{content:artifact.proposal,identity:"staged-routing-file"},token:"routing-stage"}];
  const core = {transactionId,planDigest:plan.planDigest,plan,readSet:[{path:"AGENTS.md",before:observation}],before,after,rollback,mutations};
  const record: TransactionRecord = {schemaVersion:2,recordType:"update-transaction",core,coreDigest:digestRecord(core),progress:mutations.map(item=>({path:item.path,position:"before",pending:null})),direction:"forward",phase:"prepared",conflict:null};
  const options: OpenTransactionStoreOptions = {storageRoot,binding:{canonicalProjectRoot:project,rootIdentity:before.rootIdentity,storageRootIdentity:"routing-store-root"},assertLease:()=>{},initialInstallation:before};
  const store = openTransactionStore(options); stores.push(store);
  for (const intent of mutations) store.registerMutation(transactionId,intent);
  store.saveTransaction(record);
  return {directory,options,store,stores,record,transactionId,path:join(storageRoot,TRANSACTION_STORE_FILENAME)};
}

function acknowledgeStoredMoves(store: TransactionStore, input: TransactionRecord, direction: "forward" | "rollback"): TransactionRecord {
  let record: TransactionRecord = {...clone(input),phase:"running",direction};
  store.saveTransaction(record);
  const edges: MutationEdge[] = direction === "forward" ? ["retain-original","publish-replacement"] : ["retain-replacement","restore-original"];
  for (const [index] of record.core.mutations.entries()) for (const edge of edges) {
    record.progress[index]!.pending = edge; store.saveTransaction(record);
    record.progress[index]!.position = edge === "publish-replacement" ? "after" : edge === "restore-original" ? "before" : "gap";
    record.progress[index]!.pending = null; store.saveTransaction(record);
  }
  return record;
}

function rehashRecord(record: TransactionRecord): void {
  const plan = record.core.plan;
  const request = {schemaVersion:plan.schemaVersion,recordType:"reconciliation-request",projectId:plan.projectId,checkoutId:plan.checkoutId,taskId:plan.taskId,fromVersion:plan.fromVersion,toVersion:plan.toVersion,artifacts:plan.artifacts.map(({path,ownership,baseline,incoming,...rest})=>({path,ownership,baseline,incoming,...(Object.hasOwn(rest,"routing")?{routing:rest.routing}:{}),...(Object.hasOwn(rest,"seed")?{seed:rest.seed}:{})}))};
  plan.requestDigest = digestRecord(request);
  const {planDigest:_old,...body} = plan;
  plan.planDigest = digestRecord(body); record.core.planDigest = plan.planDigest; record.coreDigest = digestRecord(record.core);
}

/** Independently authored V3 snapshots test storage boundaries, not preview semantics. */
async function seedFixture(t:test.TestContext,kind:"new"|"retained"|"routing") {
  const directory=await mkdtemp(join(tmpdir(),"thoth-seed-store-")),project=join(directory,"project"),storageRoot=join(directory,"store");
  await mkdir(project);await mkdir(storageRoot);const stores:TransactionStore[]=[];
  t.after(async()=>{for(const store of stores)store.close();await rm(directory,{recursive:true,force:true});});
  const path=kind==="routing"?"AGENTS.md":"PROJECT.md",projectContent=content("\ufeff# Project\r\nKeep these project-owned decisions.");
  const routingBlock=createRoutingBlock("Read the existing authorities.","\r\n");
  const spec:ReconciliationRequestV3["artifacts"][number]=kind==="routing"
    ?{path,ownership:"mixed",baseline:null,incoming:routingBlock,routing:{formatVersion:1,state:"untracked"},seed:{formatVersion:1,projectContent}}
    :{path,ownership:"project",baseline:null,incoming:projectContent,seed:{formatVersion:1,state:kind}};
  const request:ReconciliationRequestV3={schemaVersion:3,recordType:"reconciliation-request",projectId:"seed-project",checkoutId:"seed-checkout",taskId:"seed-store",fromVersion:"v1",toVersion:"v2",artifacts:[spec]};
  const before:InstallationState={schemaVersion:1,recordType:"installation-state",projectId:request.projectId,checkoutId:request.checkoutId,canonicalProjectRoot:project,rootIdentity:"seed-root",revision:0,lastTransactionId:null,installedVersion:"v1",artifacts:kind==="retained"?[{path,ownership:"project",baseline:null}]:[]};
  const local=kind==="retained"?content("The user's later edits are authoritative.\n"):null;
  const proposed=kind==="retained"?null:kind==="routing"?content(Buffer.from(projectContent.contentBase64,"base64").toString()+"\r\n\r\n"+Buffer.from(routingBlock.contentBase64,"base64").toString()+"\r\n"):projectContent;
  const artifact={...spec,local,action:kind==="retained"?"none" as const:"write" as const,status:kind==="retained"?"preserve-project" as const:"create" as const,proposal:proposed,conflict:null,reason:"Independently constructed store fixture; no native execution is asserted."};
  const body={schemaVersion:3 as const,recordType:"reconciliation-preview" as const,projectRoot:project,projectId:request.projectId,checkoutId:request.checkoutId,taskId:request.taskId,fromVersion:request.fromVersion,toVersion:request.toVersion,requestDigest:digestRecord(request),status:"clean" as const,artifacts:[artifact],limitations:["Store serialization fixture only."]};
  const plan:ReconciliationPreview={...body,planDigest:digestRecord(body)},transactionId="seed-transaction";
  const after:InstallationState=kind==="routing"
    ?{...before,schemaVersion:2,revision:1,lastTransactionId:transactionId,installedVersion:"v2",artifacts:[{path,ownership:"mixed",baseline:routingBlock,routing:{formatVersion:1,state:"installed"}}]}
    :{...before,revision:1,lastTransactionId:transactionId,installedVersion:"v2",artifacts:[{path,ownership:"project",baseline:null}]};
  const observation={content:local,identity:local===null?null:"original-project-object"};
  const mutations=proposed===null?[]:[{path,before:observation,after:{content:proposed,identity:"staged-seed-object"},token:"seed-stage"}];
  const core={transactionId,planDigest:plan.planDigest,plan,readSet:[{path,before:observation}],before,after,rollback:{...before,revision:2,lastTransactionId:transactionId},mutations};
  const record:TransactionRecord={schemaVersion:2,recordType:"update-transaction",core,coreDigest:digestRecord(core),progress:mutations.map(item=>({path:item.path,position:"before",pending:null})),direction:"forward",phase:"prepared",conflict:null};
  const options:OpenTransactionStoreOptions={storageRoot,binding:{canonicalProjectRoot:project,rootIdentity:before.rootIdentity,storageRootIdentity:"seed-store-root"},assertLease:()=>{},initialInstallation:before};
  const store=openTransactionStore(options);stores.push(store);for(const intent of mutations)store.registerMutation(transactionId,intent);store.saveTransaction(record);
  return {store,stores,options,record,transactionId,path:join(storageRoot,TRANSACTION_STORE_FILENAME),projectContent};
}

test("private store reopens with original IDs and ignores a create-only replacement candidate",async t => {
  const f = await fixture(t); const before = f.store.readInstallation();
  f.store.close();
  const reopened = openTransactionStore({...f.options,initialInstallation:{not:"an installation"}}); f.stores.push(reopened);
  assert.deepEqual(reopened.readInstallation(),before);
  assert.deepEqual(reopened.loadTransaction(f.transactionId),f.record);
  assert.deepEqual(reopened.pendingTransactions(),[f.transactionId]);
  const copy = reopened.loadTransaction(f.transactionId); copy.core.before.projectId = "caller-edit";
  assert.equal(reopened.loadTransaction(f.transactionId).core.before.projectId,before.projectId);
});

test("store binding rejects different checkout, project, project root, root object, and storage object",async t => {
  const f = await fixture(t); f.store.close();
  for (const change of [{projectId:"other"},{checkoutId:"other"},{rootIdentity:"other"},{storageRootIdentity:"other"},{canonicalProjectRoot:join(f.directory,"other-project")}]) {
    assert.throws(() => openTransactionStore({...f.options,binding:{...f.options.binding,...change}}),/another project|checkout|filesystem root/);
  }
  const reopened = openTransactionStore({...f.options,binding:{...f.options.binding,projectId:f.record.core.before.projectId,checkoutId:f.record.core.before.checkoutId}}); reopened.close();
});

test("storage overlap and lost caller lease fail before creating or mutating storage",async t => {
  const f = await fixture(t); f.store.close();
  assert.throws(() => openTransactionStore({...f.options,storageRoot:f.options.binding.canonicalProjectRoot}),/disjoint/);
  let alive = true;
  const options = {...f.options,assertLease:() => { if (!alive) throw new Error("lease-lost"); }};
  const store = openTransactionStore(options); alive = false; options.assertLease = () => {};
  assert.throws(() => store.readInstallation(),/lease-lost/);
  assert.throws(() => store.saveTransaction({...f.record,phase:"running"}),/lease-lost/);
  store.close();
});

test("staged tokens and prepared cores remain immutable snapshots",async t => {
  const f = await fixture(t), intent = f.record.core.mutations[0]!;
  f.store.registerMutation(f.transactionId,clone(intent));
  assert.throws(() => f.store.registerMutation(f.transactionId,{...intent,after:{content:content("forged"),identity:"other"}}),/cannot be rebound/);
  assert.throws(() => f.store.registerMutation("other-transaction",intent),/cannot be rebound/);
  assert.throws(() => f.store.registerMutation(f.transactionId,{...intent,token:"new-token",path:"c.md"}),/cannot be extended/);
  const changed = clone(f.record); changed.core.plan.limitations.push("changed after preparation");
  const {planDigest:_old,...body} = changed.core.plan; changed.core.plan.planDigest = digestRecord(body); changed.core.planDigest = changed.core.plan.planDigest; changed.coreDigest = digestRecord(changed.core);
  assert.throws(() => f.store.saveTransaction(changed),/core cannot be replaced/);
  assert.deepEqual(f.store.loadMutation(intent.token),{transactionId:f.transactionId,intent});
});

test("store and coordinator preserve all acknowledged edges, publication, rollback, and terminal receipts",async t => {
  const f = await fixture(t), w = f.workspace;
  w.readInstallation = async () => f.store.readInstallation();
  w.pendingTransactions = async () => f.store.pendingTransactions();
  w.loadTransaction = async id => f.store.loadTransaction(id);
  w.saveTransaction = async record => { f.store.saveTransaction(record); w.durable.journals.set(record.core.transactionId,clone(record)); };
  w.commitInstallation = async (expected,state) => { f.store.commitInstallation(expected,state); w.durable.state = clone(state); };
  assert.equal((await resumeUpdate(w,f.transactionId)).status,"applied");
  assert.deepEqual(f.store.pendingTransactions(),[]);
  const receipt = f.store.loadTransaction(f.transactionId);
  assert.throws(() => f.store.saveTransaction({...receipt,phase:"conflict",conflict:"rewritten"}),/Completed receipts/);
  assert.equal((await rollbackUpdate(w,f.transactionId)).status,"rolled-back");
  assert.equal(f.store.readInstallation().installedVersion,"v1");
  assert.equal(f.store.readInstallation().revision,2);
  assert.deepEqual(f.store.pendingTransactions(),[]);
});

test("generation CAS and pending-edge checks prevent premature publication",async t => {
  const f = await fixture(t), expected = digestInstallationState(f.record.core.before);
  f.store.saveTransaction({...f.record,phase:"running"});
  assert.throws(() => f.store.commitInstallation("0".repeat(64),f.record.core.after),/generation changed/);
  assert.throws(() => f.store.commitInstallation(expected,f.record.core.after),/acknowledged final progress/);
  const jump = clone(f.record); jump.phase = "running"; jump.progress[0]!.position = "after";
  assert.throws(() => f.store.saveTransaction(jump),/new pending edge/);
  assert.deepEqual(f.store.readInstallation(),f.record.core.before);
});

test("state-only generation publication is conditional and cannot be repeated as a new write",async t => {
  const f = await fixture(t,true); f.store.saveTransaction({...f.record,phase:"running"});
  f.store.commitInstallation(digestInstallationState(f.record.core.before),f.record.core.after);
  const published=f.store.loadTransaction(f.record.core.transactionId);
  assert.equal(published.schemaVersion,3);assert.equal(published.schemaVersion===3&&published.forwardPublished,true);
  assert.throws(()=>f.store.saveTransaction({...f.record,phase:'complete'}),/publication provenance/,'A stale pre-publication receipt cannot erase the atomic fact.');
  assert.throws(() => f.store.commitInstallation(digestInstallationState(f.record.core.before),f.record.core.after),/generation changed/);
  f.store.saveTransaction({...f.store.loadTransaction(f.record.core.transactionId),phase:"complete"});
  assert.deepEqual(f.store.pendingTransactions(),[]);
});

test('publication provenance survives rollback and distinguishes abort before publication',async t=>{
  const published=await fixture(t,true),unpublished=await fixture(t,true);
  for(const f of [published,unpublished]){
    f.store.saveTransaction({...f.record,phase:'running'});
    assert.throws(()=>f.store.saveTransaction({...f.record,schemaVersion:3,forwardPublished:true,phase:'running'}),/publication/);
  }
  published.store.commitInstallation(digestInstallationState(published.record.core.before),published.record.core.after);
  for(const f of [published,unpublished]){
    const saved=f.store.loadTransaction(f.transactionId);
    f.store.saveTransaction({...saved,direction:'rollback',phase:'running'});
    f.store.commitInstallation(digestInstallationState(f.store.readInstallation()),f.record.core.rollback);
    const terminal=f.store.loadTransaction(f.transactionId);assert.equal(terminal.schemaVersion,3);assert.equal(terminal.schemaVersion===3&&terminal.forwardPublished,f===published);
    f.store.saveTransaction({...terminal,phase:'complete'});
    const history=f.store.publicationHistory();assert.equal(history.accepted.some(state=>digestInstallationState(state)===digestInstallationState(f.record.core.after)),f===published);assert.deepEqual(history.ambiguous,[]);
    if(terminal.schemaVersion===3){const {forwardPublished:_published,...rest}=terminal;assert.throws(()=>f.store.saveTransaction({...rest,schemaVersion:2,phase:'complete'}),/publication/);}
  }
});

test('V3 forward completion without publication is invalid even when envelope hashes match',async t=>{
  const f=await fixture(t,true);
  assert.throws(()=>f.store.saveTransaction({...f.record,schemaVersion:3,forwardPublished:false,phase:'complete'}),/publication provenance/);
});

test("existing empty, malformed, missing-state, and unknown-version databases are never reseeded",async t => {
  for (const corruption of ["empty","garbage","missing-state","version","metadata-version","state-version"] as const) {
    const f = await fixture(t); f.store.close();
    if (corruption === "empty") await writeFile(f.path,"");
    else if (corruption === "garbage") await writeFile(f.path,"not a database");
    else raw(f.path,db => {
      if (corruption === "missing-state") db.exec("DELETE FROM installation;");
      if (corruption === "version") db.exec("PRAGMA user_version=999;");
      if (corruption === "metadata-version") db.exec("UPDATE metadata SET schema_version=999;");
      if (corruption === "state-version") db.prepare("UPDATE installation SET record_json=?").run(JSON.stringify({...f.record.core.before,schemaVersion:999}));
    });
    const bytes = await readFile(f.path);
    assert.throws(() => openTransactionStore(f.options));
    assert.deepEqual(await readFile(f.path),bytes,corruption);
  }
});

test("unexpected SQL triggers, views, indexes, and virtual tables are rejected",async t => {
  for (const sql of ["CREATE TRIGGER unexpected AFTER UPDATE ON installation BEGIN DELETE FROM transactions; END;","CREATE VIEW unexpected AS SELECT * FROM installation;","CREATE INDEX unexpected ON transactions(phase);","CREATE VIRTUAL TABLE unexpected USING fts5(text);"]) {
    const f = await fixture(t); f.store.close(); raw(f.path,db => db.exec(sql));
    assert.throws(() => openTransactionStore(f.options),/schema is missing, changed/);
  }
});

test("corrupted journal JSON, unknown versions, and phase indexes fail closed",async t => {
  for (const corruption of ["json","version","phase","fingerprint"] as const) {
    const f = await fixture(t); f.store.close();
    raw(f.path,db => {
      if (corruption === "json") db.prepare("UPDATE transactions SET record_json=?").run("{");
      if (corruption === "version") db.prepare("UPDATE transactions SET record_json=?").run(JSON.stringify({...f.record,schemaVersion:999}));
      if (corruption === "phase") db.exec("UPDATE transactions SET phase='complete';");
      if (corruption === "fingerprint") db.exec("UPDATE transactions SET record_digest='changed';");
    });
    assert.throws(() => openTransactionStore(f.options),/malformed|unsupported|fingerprints/);
  }
});

test("existing WAL database is rejected without journal-mode conversion or file changes",async t => {
  const f = await fixture(t); f.store.close();
  raw(f.path,db => { assert.equal(db.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode,"wal"); });
  const before = await readFile(f.path);
  assert.throws(() => openTransactionStore(f.options),/unsupported journal mode|Unexpected SQLite recovery/);
  assert.deepEqual(await readFile(f.path),before);
  raw(f.path,db => assert.equal(db.prepare("PRAGMA journal_mode").get()?.journal_mode,"wal"));
});

test("oversized artifact bytes and unbounded conflict text cannot enter private storage",async t => {
  const f = await fixture(t), intent = f.record.core.mutations[0]!;
  assert.throws(() => f.store.registerMutation("new-transaction",{...intent,token:"oversized",after:{content:content("x".repeat(1024*1024+1)),identity:"oversized"}}),/exact bytes are invalid/);
  assert.throws(() => f.store.saveTransaction({...f.record,phase:"conflict",conflict:"x".repeat(8193)}),/invalid or unsupported/);
  assert.deepEqual(f.store.loadTransaction(f.transactionId),f.record);
});

test("fresh process sees committed generation after the writer exits without closing or saving completion",async t => {
  const f = await fixture(t,true); f.store.close();
  assert.deepEqual(await worker(f.options,f.transactionId,"commit-exit"),{committed:true});
  const result = await worker(f.options,f.transactionId,"inspect");
  assert.deepEqual(result.state,f.record.core.after);
  assert.equal((result.record as TransactionRecord).phase,"running");
  assert.deepEqual(result.pending,[f.transactionId]);
});

test("abruptly killed SQLite writer recovers the whole prior installation and journal in a fresh process",async t => {
  const f = await fixture(t,true); f.store.close();
  const ready = await worker(f.options,f.transactionId,"uncommitted",true);
  assert.equal(ready.ready,true); assert.ok(Number(ready.journalBytes) > 0,"A real rollback journal must exist before termination.");
  const result = await worker(f.options,f.transactionId,"inspect");
  assert.deepEqual(result.state,f.record.core.before);
  assert.deepEqual(result.record,f.record);
  assert.deepEqual(result.pending,[f.transactionId]);
});

test("nested V2 installed and removed routing records round trip through a fresh store process",async t => {
  for (const state of ["installed","removed"] as const) {
    const f = await routingFixture(t,state), before = clone(f.record.core.before);
    assert.equal(f.record.schemaVersion,2);
    assert.equal(f.record.core.plan.schemaVersion,2);
    assert.equal(f.record.core.before.schemaVersion,2);
    assert.equal(f.record.core.before.artifacts[0]!.routing?.state,state);
    f.store.close();
    raw(f.path,db=>{
      assert.equal(db.prepare("PRAGMA user_version").get()?.user_version,1,"Nested record versions do not migrate the SQLite table schema.");
      assert.equal(db.prepare("SELECT schema_version FROM metadata WHERE id=1").get()?.schema_version,1);
    });
    const reopened = await worker(f.options,f.transactionId,"inspect");
    assert.deepEqual(reopened.state,before);
    assert.deepEqual(reopened.record,f.record);
    assert.deepEqual(reopened.pending,[f.transactionId]);
    const inspected = reopened.record as TransactionRecord;
    assert.deepEqual(inspected.core.plan.artifacts[0]!.routing,{formatVersion:1,state});
    assert.deepEqual(inspected.core.before.artifacts[0]!.baseline,f.record.core.plan.artifacts[0]!.baseline);
    assert.notDeepEqual(inspected.core.readSet[0]!.before.content,inspected.core.plan.artifacts[0]!.baseline,"Block ownership baseline must stay distinct from full-file observations.");
    if (state === "removed") assert.deepEqual(inspected.core.mutations,[],"A retained removal marker can be a state-only record.");
  }
});

test("store publication can upgrade to V2 and rollback restores the exact V1 state shape and whole-file intent",async t => {
  const f = await routingFixture(t,"untracked");
  const original = clone(f.record.core.before), intent = clone(f.record.core.mutations[0]!);
  assert.equal(original.schemaVersion,1);
  assert.equal(f.record.core.after.schemaVersion,2);
  assert.equal(f.record.core.rollback.schemaVersion,1);
  assert.ok(Buffer.from(intent.before.content!.contentBase64,"base64").includes(Buffer.from("Keep all project rules.")));
  assert.ok(Buffer.from(intent.after.content!.contentBase64,"base64").includes(Buffer.from("Keep all project rules.")));
  let record = acknowledgeStoredMoves(f.store,f.record,"forward");
  f.store.commitInstallation(digestInstallationState(original),record.core.after);
  record = {...f.store.loadTransaction(record.core.transactionId),phase:"complete"}; f.store.saveTransaction(record);
  f.store.close();
  const reopened = openTransactionStore(f.options); f.stores.push(reopened);
  assert.deepEqual(reopened.readInstallation(),f.record.core.after);
  assert.deepEqual(reopened.loadMutation(intent.token).intent,intent);
  assert.deepEqual(reopened.loadTransaction(f.transactionId).core.before,original);
  record = acknowledgeStoredMoves(reopened,reopened.loadTransaction(f.transactionId),"rollback");
  reopened.commitInstallation(digestInstallationState(record.core.after),record.core.rollback);
  reopened.saveTransaction({...reopened.loadTransaction(record.core.transactionId),phase:"complete"}); reopened.close();
  const fresh = await worker(f.options,f.transactionId,"inspect");
  assert.deepEqual(fresh.state,{...original,revision:2,lastTransactionId:f.transactionId});
  assert.equal((fresh.state as InstallationState).schemaVersion,1);
  assert.deepEqual(fresh.pending,[]);
  assert.deepEqual((fresh.record as TransactionRecord).core.mutations[0],intent);
});

test("rehashing cannot hide invalid nested V2 routing fields or downgrade them into a V1 preview",async t => {
  const mutations: Array<[string,(record:TransactionRecord)=>void]> = [
    ["V1 preview carrying routing",record=>{record.core.plan.schemaVersion=1;}],
    ["unsupported routing format",record=>{(record.core.plan.artifacts[0]!.routing as unknown as {formatVersion:number}).formatVersion=2;}],
    ["unexpected artifact field",record=>{(record.core.plan.artifacts[0] as unknown as Record<string,unknown>).unexpected=true;}],
    ["invalid stored routing state",record=>{(record.core.after.artifacts[0]!.routing as unknown as {state:string}).state="untracked";}],
  ];
  for (const [name,mutate] of mutations) {
    const f = await routingFixture(t,"installed"); f.store.close();
    const damaged = clone(f.record); mutate(damaged); rehashRecord(damaged);
    raw(f.path,db=>db.prepare("UPDATE transactions SET core_digest=?,record_json=?,record_digest=? WHERE transaction_id=?").run(damaged.coreDigest,JSON.stringify(damaged),digestRecord(damaged),f.transactionId));
    const before = await readFile(f.path);
    assert.throws(()=>openTransactionStore(f.options),/Retained|Installation|installation|routing|invalid|inconsistent/,name);
    assert.deepEqual(await readFile(f.path),before,name);
  }
});

test("routing metadata is fingerprinted and corrupted V2 installation records cannot be silently reseeded",async t => {
  for (const corruption of ["descriptor","baseline-hash","missing-routing"] as const) {
    const f = await routingFixture(t,"installed"); f.store.close();
    if (corruption === "descriptor") {
      const damaged = clone(f.record); damaged.core.plan.artifacts[0]!.routing!.state="removed";
      raw(f.path,db=>db.prepare("UPDATE transactions SET record_json=? WHERE transaction_id=?").run(JSON.stringify(damaged),f.transactionId));
    } else {
      const damaged = clone(f.record.core.before);
      if (corruption === "baseline-hash") damaged.artifacts[0]!.baseline!.sha256="0".repeat(64);
      else delete (damaged.artifacts[0] as unknown as Record<string,unknown>).routing;
      raw(f.path,db=>db.prepare("UPDATE installation SET record_json=?").run(JSON.stringify(damaged)));
    }
    const before = await readFile(f.path);
    assert.throws(()=>openTransactionStore(f.options),/fingerprint|inconsistent|invalid|malformed|unsupported/i,corruption);
    assert.deepEqual(await readFile(f.path),before,corruption);
  }
});

test("V3 project new, retained, and combined instruction seeds survive fresh-process storage without losing metadata",async t=>{
  for(const kind of ["new","retained","routing"] as const){
    const f=await seedFixture(t,kind);f.store.close();
    const fresh=await worker(f.options,f.transactionId,"inspect");
    assert.deepEqual(fresh.record,f.record);assert.deepEqual(fresh.state,f.record.core.before);assert.deepEqual(fresh.pending,[f.transactionId]);
    const record=fresh.record as TransactionRecord;assert.equal(record.schemaVersion,2);assert.equal(record.core.plan.schemaVersion,3);
    assert.deepEqual(record.core.plan.artifacts[0]!.seed,f.record.core.plan.artifacts[0]!.seed);
    if(kind==="routing"){
      const seed=record.core.plan.artifacts[0]!.seed as {formatVersion:1;projectContent:ReturnType<typeof content>};
      assert.deepEqual(seed.projectContent,f.projectContent);assert.equal(record.core.after.schemaVersion,2);
      assert.notDeepEqual(record.core.mutations[0]!.after.content,record.core.plan.artifacts[0]!.incoming,"The staged whole file contains both project prose and the routing block.");
    } else {assert.equal(record.core.after.schemaVersion,1);assert.deepEqual(record.core.after.artifacts,[{path:"PROJECT.md",ownership:"project",baseline:null}]);}
    if(kind==="retained"){assert.deepEqual(record.core.mutations,[]);assert.notDeepEqual(record.core.readSet[0]!.before.content,record.core.plan.artifacts[0]!.incoming);}
    raw(f.path,db=>assert.equal(db.prepare("PRAGMA user_version").get()?.user_version,1));
  }
});

test("V3 seed publication keeps installation schemas unchanged and rollback retains the pre-seed V1 generation",async t=>{
  for(const kind of ["new","routing"] as const){
    const f=await seedFixture(t,kind),before=clone(f.record.core.before);
    let record=acknowledgeStoredMoves(f.store,f.record,"forward");
    f.store.commitInstallation(digestInstallationState(before),record.core.after);record={...f.store.loadTransaction(record.core.transactionId),phase:"complete"};f.store.saveTransaction(record);f.store.close();
    const reopened=openTransactionStore(f.options);f.stores.push(reopened);
    assert.deepEqual(reopened.readInstallation(),f.record.core.after);assert.equal(Object.hasOwn(reopened.readInstallation().artifacts[0]!,"seed"),false);
    record=acknowledgeStoredMoves(reopened,reopened.loadTransaction(f.transactionId),"rollback");
    reopened.commitInstallation(digestInstallationState(record.core.after),record.core.rollback);reopened.saveTransaction({...reopened.loadTransaction(record.core.transactionId),phase:"complete"});reopened.close();
    const fresh=await worker(f.options,f.transactionId,"inspect");assert.deepEqual(fresh.state,{...before,revision:2,lastTransactionId:f.transactionId});assert.deepEqual(fresh.pending,[]);
    assert.deepEqual((fresh.record as TransactionRecord).core.plan.artifacts[0]!.seed,f.record.core.plan.artifacts[0]!.seed);
  }
});

test("V3 seed metadata cannot be downgraded into a V1 or V2 retained preview even with recomputed fingerprints",async t=>{
  for(const kind of ["new","retained","routing"] as const)for(const version of [1,2] as const){
    const f=await seedFixture(t,kind);f.store.close();const damaged=clone(f.record);damaged.core.plan.schemaVersion=version;rehashRecord(damaged);
    raw(f.path,db=>db.prepare("UPDATE transactions SET core_digest=?,record_json=?,record_digest=? WHERE transaction_id=?").run(damaged.coreDigest,JSON.stringify(damaged),digestRecord(damaged),f.transactionId));
    const before=await readFile(f.path);assert.throws(()=>openTransactionStore(f.options),/artifact fields|invalid|inconsistent/i);assert.deepEqual(await readFile(f.path),before);
  }
});

test("corrupt seed descriptors and projectContent hashes or byte budgets fail before a store can expose a usable journal",async t=>{
  const cases:Array<["new"|"routing",(record:TransactionRecord)=>void]>=[
    ["new",record=>{(record.core.plan.artifacts[0]!.seed as unknown as {formatVersion:number}).formatVersion=2;}],
    ["new",record=>{(record.core.plan.artifacts[0]!.seed as unknown as {state:string}).state="installed";}],
    ["routing",record=>{(record.core.plan.artifacts[0]!.seed as {projectContent:ReturnType<typeof content>}).projectContent.sha256="0".repeat(64);}],
    ["routing",record=>{(record.core.plan.artifacts[0]!.seed as {projectContent:ReturnType<typeof content>}).projectContent=content("x".repeat(1024*1024+1));}],
    ["routing",record=>{
      const original=record.core.plan.artifacts[0]!;
      if(original.ownership!=="mixed"||!original.seed||!("projectContent" in original.seed))throw new Error("Expected the combined routing seed fixture.");
      record.core.plan.artifacts=Array.from({length:9},(_,index)=>({...clone(original),path:`seed-${index}.md`,seed:{formatVersion:1,projectContent:content("x".repeat(1024*1024))}}));
      record.core.readSet=record.core.plan.artifacts.map(item=>({path:item.path,before:{content:null,identity:null}}));
    }],
  ];
  for(const [kind,mutate] of cases){
    const f=await seedFixture(t,kind);f.store.close();const damaged=clone(f.record);mutate(damaged);rehashRecord(damaged);
    raw(f.path,db=>db.prepare("UPDATE transactions SET core_digest=?,record_json=?,record_digest=? WHERE transaction_id=?").run(damaged.coreDigest,JSON.stringify(damaged),digestRecord(damaged),f.transactionId));
    const before=await readFile(f.path);assert.throws(()=>openTransactionStore(f.options),/request|invalid|inconsistent|limit/i);assert.deepEqual(await readFile(f.path),before);
  }
});

test("large receipt inventories retain pending work, publication history and integrity checks", async t => {
  const f = await fixture(t, true);
  f.store.close();
  // JSON whitespace leaves all fingerprints intact while crossing the former aggregate limit.
  raw(f.path, db => db.prepare("UPDATE transactions SET record_json = printf('%*s', ?, '') || record_json").run(64 * 1024 * 1024));
  const before = await readFile(f.path);
  assert.deepEqual(readTransactionBinding(f.options).pendingTransactionIds, [f.transactionId]);
  assert.deepEqual(await readFile(f.path), before);
  const store = openTransactionStore(f.options);
  try {
    assert.deepEqual(store.publicationHistory().accepted, [f.record.core.before]);
  } finally { store.close(); }
  raw(f.path, db => db.exec("UPDATE transactions SET phase='complete'"));
  assert.throws(() => readTransactionBinding(f.options), /indexes\/fingerprints differ/);
});

test("near capacity refuses new staging and preparation while keeping existing receipts readable", async t => {
  const f = await fixture(t);
  f.store.close();
  raw(f.path, db => db.exec("DELETE FROM transactions"));
  // Trailing bytes exercise the physical file bound without generating hundreds of real updates.
  await truncate(f.path, 224 * 1024 * 1024 + 1);
  const store = openTransactionStore(f.options);
  try {
    const intent = {...f.record.core.mutations[0]!, token: "unused-token"};
    assert.throws(() => store.registerMutation("new-task", intent), /reserve/);
    assert.throws(() => store.loadMutation(intent.token), /not registered/);
    assert.throws(() => store.saveTransaction(f.record), /reserve/);
    assert.deepEqual(store.pendingTransactions(), []);
  } finally { store.close(); }
  assert.deepEqual(readTransactionBinding(f.options).pendingTransactionIds, []);
  await truncate(f.path, 256 * 1024 * 1024 + 1);
  assert.throws(() => readTransactionBinding(f.options), /256 MiB/);
});

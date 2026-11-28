import { randomUUID } from "node:crypto";
import { digestInstallationState, validateInstallationState, type InstallationState, type InstallationArtifact } from "../../contracts/src/installation.js";
import { digestRecord, MAX_PREVIEW_INPUT_BYTES, validateReconciliationRequest, type FileContent, type ReconciliationRequest } from "../../contracts/src/reconciliation.js";
import { reconcileArtifact, reconcileRoutingArtifact, reconcileSeedArtifact, reconcileDetachArtifact, type ReconciliationPreview } from "../../reconcile/src/preview.js";
import { inspectRoutingBlock } from "../../reconcile/src/routing-block.js";
import { validateDetachPublication } from './detach.js';

export interface ObservedFile {
  content: FileContent | null;
  /** Backend-observed object identity; null only when the path is absent. */
  identity: string | null;
}
export interface MutationIntent {
  path: string;
  before: ObservedFile;
  after: ObservedFile;
  /** Backend-owned durable staging/backup reference, never a caller-selected path. */
  token: string;
}
export type MutationPosition = "before" | "gap" | "after";
export type MutationEdge = "retain-original" | "publish-replacement" | "retain-replacement" | "restore-original";
export interface MutationSlots {
  target: ObservedFile;
  originalSlot: ObservedFile;
  replacementSlot: ObservedFile;
}
export interface MutationProgress {
  path: string;
  /** Last durably acknowledged position, including journal-only absence transitions. */
  position: MutationPosition;
  /** Reconcile this edge's own pre/post slot states before any later move. */
  pending: MutationEdge | null;
}
export interface ReadObservation {
  path: string;
  before: ObservedFile;
}
export interface TransactionCore {
  transactionId: string;
  planDigest: string;
  plan: ReconciliationPreview;
  /** Every preview input, including preserved/project-owned and action-none paths. */
  readSet: ReadObservation[];
  before: InstallationState;
  after: InstallationState;
  rollback: InstallationState;
  mutations: MutationIntent[];
}
export interface TransactionRecordV2 {
  schemaVersion: 2;
  recordType: "update-transaction";
  core: TransactionCore;
  coreDigest: string;
  progress: MutationProgress[];
  /** Durable requested outcome; rollback may retain one unresolved forward edge. */
  direction: "forward" | "rollback";
  phase: "prepared" | "running" | "conflict" | "complete";
  conflict: string | null;
}
export interface TransactionRecordV3 extends Omit<TransactionRecordV2,'schemaVersion'> {schemaVersion:3;forwardPublished:boolean}
export type TransactionRecord=TransactionRecordV2|TransactionRecordV3;

/**
 * A physical adapter must implement these durability and identity guarantees.
 * The coordinator does not manufacture them from path checks or simulated tests.
 * Journals must come from trusted storage or be integrity-authenticated by the
 * adapter. An unkeyed coreDigest is NOT authenticity. Protect the complete record,
 * including progress/phase/direction, from untrusted replacement and replay.
 */
export interface TransactionWorkspace {
  canonicalProjectRoot: string;
  rootIdentity: string;
  withExclusiveLock<T>(operation: () => Promise<T>): Promise<T>;
  readInstallation(): Promise<unknown>;
  pendingTransactions(): Promise<string[]>;
  inspect(path: string): Promise<ObservedFile>;
  /** Stage exact bytes durably, without changing the active target. */
  prepareMutation(transactionId: string, path: string, before: ObservedFile, after: FileContent | null): Promise<MutationIntent>;
  /** Observe the target and both backend-owned retained slots by identity AND exact bytes. */
  inspectMutation(intent: MutationIntent): Promise<MutationSlots>;
  /**
   * Perform exactly one conditional, no-replace move after verifying the durable
   * pending edge, requested direction, and complete expected slot state. Never
   * execute a forward edge retained only for reconciliation after rollback.
   * Only present objects reach this method; absent sources use journal-only steps.
   */
  moveMutation(intent: MutationIntent, edge: MutationEdge): Promise<void>;
  /** Atomically persist/flush the whole journal in its trusted/integrity-authenticated store. */
  saveTransaction(record: TransactionRecord): Promise<void>;
  /** Return only a trusted/integrity-verified whole record, including phase and direction. */
  loadTransaction(transactionId: string): Promise<unknown>;
  /** Atomically compare/publish the generation and issue the journal's V3
   * forwardPublished fact. The coordinator reloads that receipt before saving
   * completion; ordinary progress saves cannot manufacture or erase the fact. */
  commitInstallation(expectedDigest: string, state: InstallationState): Promise<void>;
}

export class TransactionConflict extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "TransactionConflict"; }
}
const fail = (code: string, message: string): never => { throw new TransactionConflict(code,message); };
const equal = (a: unknown, b: unknown): boolean => digestRecord(a) === digestRecord(b);
const keysExactly = (value: object, keys: string[]): boolean => equal(Object.keys(value).sort(),keys.sort());

function installation(input: unknown, workspace: TransactionWorkspace): InstallationState {
  const checked = validateInstallationState(input);
  if (!checked.valid) return fail("invalid-installation", "Installation state is invalid or unsupported.");
  const state = checked.value;
  if (state.canonicalProjectRoot !== workspace.canonicalProjectRoot || state.rootIdentity !== workspace.rootIdentity) {
    return fail("checkout-mismatch", "Installation state does not match the selected filesystem root.");
  }
  return state;
}

function observation(value: ObservedFile): ObservedFile {
  const copy = structuredClone(value);
  if (!copy || !keysExactly(copy,["content","identity"]) || (copy.content === null ? copy.identity !== null : typeof copy.identity !== "string" || copy.identity.length === 0 || copy.identity.length > 256)) {
    return fail("invalid-observation", "The filesystem adapter returned inconsistent object identity.");
  }
  const checked = validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"check",checkoutId:"check",taskId:"check",fromVersion:null,toVersion:"check",artifacts:[{path:"file",ownership:"managed",baseline:copy.content,incoming:null}]});
  if (!checked.valid) return fail("invalid-observation", "The filesystem adapter returned invalid content.");
  return copy;
}

const edges: Record<MutationEdge,{from:MutationPosition;to:MutationPosition;direction:TransactionRecord["direction"];source:keyof MutationSlots}> = {
  "retain-original": {from:"before",to:"gap",direction:"forward",source:"target"},
  "publish-replacement": {from:"gap",to:"after",direction:"forward",source:"replacementSlot"},
  "retain-replacement": {from:"after",to:"gap",direction:"rollback",source:"target"},
  "restore-original": {from:"gap",to:"before",direction:"rollback",source:"originalSlot"},
};
const absent = (): ObservedFile => ({content:null,identity:null});

function expectedSlots(intent: MutationIntent, position: MutationPosition): MutationSlots {
  if (position === "before") return {target:intent.before,originalSlot:absent(),replacementSlot:intent.after};
  if (position === "gap") return {target:absent(),originalSlot:intent.before,replacementSlot:intent.after};
  return {target:intent.after,originalSlot:intent.before,replacementSlot:absent()};
}

async function mutationSlots(workspace: TransactionWorkspace, intent: MutationIntent): Promise<MutationSlots> {
  const value = structuredClone(await workspace.inspectMutation(intent));
  if (!value || !keysExactly(value,["target","originalSlot","replacementSlot"])) return fail("invalid-observation", "The adapter returned incomplete mutation slots.");
  return {target:observation(value.target),originalSlot:observation(value.originalSlot),replacementSlot:observation(value.replacementSlot)};
}

function requestFrom(plan: ReconciliationPreview): ReconciliationRequest {
  const checked = validateReconciliationRequest({
    schemaVersion:plan.schemaVersion,recordType:"reconciliation-request",projectId:plan.projectId,checkoutId:plan.checkoutId,taskId:plan.taskId,
    fromVersion:plan.fromVersion,toVersion:plan.toVersion,
    artifacts:plan.artifacts.map(({path,ownership,baseline,incoming,routing,seed,detach}) => ({path,ownership,baseline,incoming,...(routing?{routing}: {}),...(seed?{seed}:{}),...(detach?{detach}:{})})),
  });
  if (!checked.valid) return fail("invalid-preview", "Preview contains an invalid reconciliation request.");
  return checked.value;
}

function preview(input: unknown): ReconciliationPreview {
  let plan: ReconciliationPreview;
  try {
    plan = structuredClone(input) as ReconciliationPreview;
    if (!plan || !keysExactly(plan,["schemaVersion","recordType","projectRoot","projectId","checkoutId","taskId","fromVersion","toVersion","requestDigest","planDigest","status","artifacts","limitations"])) throw new Error();
    if (![1,2,3,4].includes(plan.schemaVersion) || plan.recordType !== "reconciliation-preview" || !Array.isArray(plan.artifacts) || !Array.isArray(plan.limitations) || !plan.limitations.every(item => typeof item === "string")) throw new Error();
    const {planDigest,...body} = plan;
    if (planDigest !== digestRecord(body)) throw new Error();
    if (plan.requestDigest !== digestRecord(requestFrom(plan))) throw new Error();
  } catch { return fail("invalid-preview", "Preview is malformed, unsupported, or its fingerprints do not match."); }
  if (plan.status !== "clean") return fail("unresolved-preview", "Resolve every blocked artifact before preparing an update.");
  return plan;
}

function matchScope(state: InstallationState, plan: ReconciliationPreview): void {
  if (state.canonicalProjectRoot !== plan.projectRoot || state.projectId !== plan.projectId || state.checkoutId !== plan.checkoutId || state.installedVersion !== plan.fromVersion) {
    fail("preview-scope-mismatch", "Preview scope/version does not match the current installation.");
  }
}

function utf8Text(content: FileContent): boolean {
  const bytes = Buffer.from(content.contentBase64,"base64");
  if (bytes.includes(0)) return false;
  try { new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes); return true; }
  catch { return false; }
}

/**
 * Check retained action/byte coherence without re-running an external merge.
 * Divergent merge semantics were checked during preparation; their exact result
 * is trusted only because the whole prepared journal has store integrity.
 */
function retainedAction(spec: ReconciliationRequest["artifacts"][number], local: FileContent | null, candidate: ReconciliationPreview["artifacts"][number]): void {
  if(spec.detach){
    const expected=reconcileDetachArtifact(spec,local);
    if(expected.action==='blocked'||!equal(expected,candidate))fail('invalid-retained-action','Retained release differs from its exact preservation derivation.');
    return;
  }
  if(spec.seed){
    const expected=reconcileSeedArtifact(spec,local);
    if(expected.action==="blocked"||!equal(expected,candidate))fail("invalid-retained-action","Retained seed differs from its create-only derivation.");
    return;
  }
  if(spec.routing){
    const expected=reconcileRoutingArtifact(spec,local);
    if(expected.action==="blocked"||!equal(expected,candidate))fail("invalid-retained-action","Retained routing action differs from its scoped derivation.");
    return;
  }
  if (!candidate || !keysExactly(candidate,["path","ownership","baseline","incoming","local","action","status","proposal","conflict","reason"])
    || !equal(candidate.local,local) || !equal({path:candidate.path,ownership:candidate.ownership,baseline:candidate.baseline,incoming:candidate.incoming},spec)
    || candidate.conflict !== null || typeof candidate.reason !== "string" || !candidate.reason) {
    return fail("invalid-retained-action", "Retained preview action does not match its request and input observation.");
  }
  observation({content:candidate.proposal,identity:candidate.proposal === null ? null : "retained-proposal"});
  const matches = (action: string, status: string, proposal: FileContent | null = null) => {
    if (candidate.action !== action || candidate.status !== status || !equal(candidate.proposal,proposal)) fail("invalid-retained-action", `Retained preview action/proposal is inconsistent: ${spec.path}`);
  };
  if (equal(local,spec.incoming)) return matches("none","unchanged");
  if (equal(spec.incoming,spec.baseline)) return matches("none","preserve-local");
  if (spec.ownership === "project") return matches("none","preserve-project");
  if (spec.ownership !== "managed") return fail("invalid-retained-action", "Unresolved mixed ownership cannot enter a prepared transaction.");
  if (equal(local,spec.baseline)) {
    return spec.incoming === null ? matches("remove","delete") : matches("write",local === null ? "create" : "replace",spec.incoming);
  }
  if (local === null || spec.baseline === null || spec.incoming === null || ![local,spec.baseline,spec.incoming].every(utf8Text)) {
    return fail("invalid-retained-action", "Conflicting missing or binary input cannot enter a prepared transaction.");
  }
  if (candidate.action === "none") return matches("none","preserve-local");
  if (candidate.action !== "write" || candidate.status !== "merged" || candidate.proposal === null || !utf8Text(candidate.proposal) || equal(candidate.proposal,local)) {
    return fail("invalid-retained-action", "Prepared divergent text must retain its exact clean merge result.");
  }
}

async function noOtherPending(workspace: TransactionWorkspace, allowed?: string): Promise<void> {
  const pending = await workspace.pendingTransactions();
  if (pending.some(id => id !== allowed)) fail("pending-transaction", "Resolve the existing unfinished transaction before starting another.");
}

/** Derive both generations from the full plan and its retained input observations. */
async function deriveStates(workspace: TransactionWorkspace, before: InstallationState, plan: ReconciliationPreview, readSet: ReadObservation[], transactionId: string, recomputePreview: boolean): Promise<{after: InstallationState; rollback: InstallationState}> {
  matchScope(before,plan);
  if (before.revision > Number.MAX_SAFE_INTEGER - 2) fail("revision-exhausted", "Installation revision cannot advance safely.");
  const request = requestFrom(plan);
  if (!Array.isArray(readSet) || readSet.length !== request.artifacts.length) fail("invalid-read-set", "The read-set must cover every preview artifact exactly once.");
  const owned = new Map<string,InstallationArtifact>(before.artifacts.map(item => [item.path,item]));
  let bytes = 0;
  for (const [index,spec] of request.artifacts.entries()) {
    const input = readSet[index];
    if (!input || !keysExactly(input,["path","before"]) || input.path !== spec.path) return fail("invalid-read-set", "The read-set does not match preview artifact scope/order.");
    const current = observation(input.before);
    for (const content of [spec.baseline,current.content,spec.incoming]) bytes += content === null ? 0 : Buffer.from(content.contentBase64,"base64").length;
    if(spec.seed&&"projectContent" in spec.seed)bytes+=Buffer.from(spec.seed.projectContent.contentBase64,"base64").length;
    if (bytes > MAX_PREVIEW_INPUT_BYTES) fail("invalid-read-set", "Prepared input bytes exceed the preview budget.");
    const existing = owned.get(spec.path);
    if(spec.detach&&(!existing||existing.ownership!==spec.ownership||!equal(existing.baseline,spec.baseline)||!equal(existing.routing??null,spec.routing??null)))fail('ownership-mismatch',`Release requires exact prior private ownership: ${spec.path}`);
    if(spec.seed){
      if(spec.routing||spec.seed.state==="new"){
        if(existing||current.content!==null)fail("unmanaged-adoption",`Project seeding requires an untracked absent file: ${spec.path}`);
      }else if(!existing||existing.ownership!=="project"||existing.routing||existing.baseline!==null){
        fail("ownership-mismatch",`Retained project seeding requires existing project ownership: ${spec.path}`);
      }
    }
    if(spec.routing){
      if(spec.routing.state==="untracked"){
        if(existing&&(existing.routing||existing.ownership!=="project"||existing.baseline!==null))fail("unmanaged-adoption",`This path already has incompatible tracked ownership: ${spec.path}`);
      }else if(!existing||!existing.routing||existing.ownership!=="mixed"||!equal(existing.routing,spec.routing)||!equal(existing.baseline,spec.baseline)){
        fail("ownership-mismatch",`Routing ownership or baseline differs from installation state: ${spec.path}`);
      }
    }else if (existing) {
      if(existing.routing)fail("ownership-mismatch",`A whole-file operation cannot replace tracked routing scope: ${spec.path}`);
      if (existing.ownership !== spec.ownership || !equal(existing.baseline,spec.baseline)) fail("ownership-mismatch", `Ownership or baseline differs from installation state: ${spec.path}`);
    } else if (spec.baseline !== null || (spec.ownership !== "project" && (spec.ownership !== "managed" || current.content !== null || spec.incoming === null))) {
      fail("unmanaged-adoption", `Existing or mixed content cannot be silently adopted: ${spec.path}`);
    }
    if (recomputePreview) {
      const expected = await reconcileArtifact(spec,current.content,workspace.canonicalProjectRoot);
      if (!equal(expected,plan.artifacts[index])) fail("stale-or-forged-preview", `Preview no longer matches the observed file or derived action: ${spec.path}`);
    } else retainedAction(spec,current.content,plan.artifacts[index]!);
    if(spec.detach){
      owned.set(spec.path,{path:spec.path,ownership:'project',baseline:null});
    }else if(spec.routing){
      const action=plan.artifacts[index]!;
      const resultingBlock=inspectRoutingBlock(action.action==="write"?action.proposal:current.content);
      if(resultingBlock===null){
        // Fresh no-op insertion owns nothing. Existing block history survives
        // explicit removal, local section deletion, and whole-file deletion.
        if(spec.baseline!==null)owned.set(spec.path,{path:spec.path,ownership:"mixed",baseline:spec.baseline,routing:{formatVersion:1,state:"removed"}});
      }else{
        const retainedBaseline=equal(resultingBlock,spec.incoming)?spec.incoming:spec.baseline;
        if(retainedBaseline===null)return fail("ownership-mismatch","A routing installation needs an exact owned baseline.");
        owned.set(spec.path,{path:spec.path,ownership:"mixed",baseline:retainedBaseline,routing:{formatVersion:1,state:"installed"}});
      }
    }else if (spec.ownership === "managed") owned.set(spec.path,{path:spec.path,ownership:spec.ownership,baseline:spec.incoming});
    else if (!existing) owned.set(spec.path,{path:spec.path,ownership:spec.ownership,baseline:null});
  }
  const after=installation({...before,schemaVersion:before.schemaVersion===2||plan.schemaVersion>=2?2:1,revision:before.revision+1,lastTransactionId:transactionId,installedVersion:plan.toVersion,artifacts:[...owned.values()]},workspace);
  validateDetachPublication(before,after,plan,readSet);
  return {
    after,
    rollback:installation({...before,revision:before.revision+2,lastTransactionId:transactionId},workspace),
  };
}

export async function prepareUpdate(workspace: TransactionWorkspace, input: unknown): Promise<{status:"no-change"} | {status:"prepared"; transactionId:string}> {
  const plan = preview(input);
  return workspace.withExclusiveLock(async () => {
    await noOtherPending(workspace);
    const before = installation(await workspace.readInstallation(),workspace);
    matchScope(before,plan);
    const readSet: ReadObservation[] = [];
    const request = requestFrom(plan);
    for (const spec of request.artifacts) readSet.push({path:spec.path,before:observation(await workspace.inspect(spec.path))});
    const transactionId = randomUUID();
    const {after,rollback} = await deriveStates(workspace,before,plan,readSet,transactionId,true);
    const snapshots = new Map(readSet.map(item => [item.path,item.before]));
    const actions = plan.artifacts.filter(item => item.action !== "none");
    if (!actions.length && equal({...after,revision:before.revision,lastTransactionId:before.lastTransactionId},before)) return {status:"no-change"};
    const mutations: MutationIntent[] = [];
    for (const action of actions) {
      if (!["write","remove"].includes(action.action)) fail("unresolved-preview", "Blocked actions cannot enter a transaction.");
      const expectedBefore = snapshots.get(action.path)!;
      const expectedAfter = action.action === "remove" ? null : action.proposal;
      const intent = structuredClone(await workspace.prepareMutation(transactionId,action.path,expectedBefore,expectedAfter));
      if (!intent || !keysExactly(intent,["path","before","after","token"]) || intent.path !== action.path || !equal(observation(intent.before),expectedBefore) || !equal(observation(intent.after).content,expectedAfter) || typeof intent.token !== "string" || !intent.token) {
        fail("invalid-intent", "The adapter did not stage the exact requested mutation.");
      }
      mutations.push(intent);
    }
    if (new Set(mutations.map(item => item.token)).size !== mutations.length) fail("invalid-intent", "Each mutation needs distinct backend-owned staging storage.");
    // Staging may take time; do not publish a usable transaction from changed inputs.
    for (const [path,snapshot] of snapshots) if (!equal(observation(await workspace.inspect(path)),snapshot)) fail("source-changed", `Source changed during preparation: ${path}`);
    for (const intent of mutations) if (!equal(await mutationSlots(workspace,intent),expectedSlots(intent,"before"))) fail("invalid-intent", `Staged objects do not match the initial mutation position: ${intent.path}`);
    if (digestInstallationState(installation(await workspace.readInstallation(),workspace)) !== digestInstallationState(before)) fail("state-changed", "Installation state changed during preparation.");
    const core: TransactionCore = {transactionId,planDigest:plan.planDigest,plan,readSet,before,after,rollback,mutations};
    const progress: MutationProgress[] = mutations.map(item => ({path:item.path,position:"before",pending:null}));
    await workspace.saveTransaction({schemaVersion:3,forwardPublished:false,recordType:"update-transaction",core,coreDigest:digestRecord(core),progress,direction:"forward",phase:"prepared",conflict:null});
    return {status:"prepared",transactionId};
  });
}

async function journal(input: unknown, workspace: TransactionWorkspace, transactionId: string): Promise<TransactionRecord> {
  let record: TransactionRecord;
  try {
    record = structuredClone(input) as TransactionRecord;
    if (!record || !keysExactly(record,["schemaVersion","recordType","core","coreDigest","progress","direction","phase","conflict",...(record.schemaVersion===3?['forwardPublished']:[])]) || ![2,3].includes(record.schemaVersion) || record.recordType !== "update-transaction") throw new Error();
    if(record.schemaVersion===3&&(typeof record.forwardPublished!=='boolean'||record.phase==='prepared'&&record.forwardPublished||record.phase==='complete'&&record.direction==='forward'&&!record.forwardPublished))throw new Error();
    if (!["forward","rollback"].includes(record.direction) || !["prepared","running","conflict","complete"].includes(record.phase) || !(record.conflict === null || typeof record.conflict === "string")) throw new Error();
    const core = record.core;
    if (!core || !keysExactly(core,["transactionId","planDigest","plan","readSet","before","after","rollback","mutations"]) || core.transactionId !== transactionId || !/^[a-f0-9]{64}$/.test(core.planDigest) || record.coreDigest !== digestRecord(core)) throw new Error();
    const plan = preview(core.plan);
    if (core.planDigest !== plan.planDigest) throw new Error();
    const before = installation(core.before,workspace), after = installation(core.after,workspace), rollback = installation(core.rollback,workspace);
    const derived = await deriveStates(workspace,before,plan,core.readSet,transactionId,false);
    if (!equal(after,derived.after) || !equal(rollback,derived.rollback)) throw new Error();
    const actions = plan.artifacts.filter(item => item.action !== "none");
    if (!Array.isArray(core.mutations) || core.mutations.length !== actions.length) throw new Error();
    const snapshots = new Map(core.readSet.map(item => [item.path,item.before]));
    for (const [index,mutation] of core.mutations.entries()) {
      const action = actions[index]!;
      if (!["write","remove"].includes(action.action) || !mutation || !keysExactly(mutation,["path","before","after","token"]) || typeof mutation.token !== "string" || !mutation.token || mutation.path !== action.path) throw new Error();
      if (!equal(observation(mutation.before),snapshots.get(action.path)) || !equal(observation(mutation.after).content,action.action === "remove" ? null : action.proposal)) throw new Error();
    }
    if (new Set(core.mutations.map(item => item.token)).size !== core.mutations.length || !Array.isArray(record.progress) || record.progress.length !== core.mutations.length) throw new Error();
    let pendingCount = 0;
    for (const [index,item] of record.progress.entries()) {
      if (!item || !keysExactly(item,["path","position","pending"]) || item.path !== core.mutations[index]!.path || !["before","gap","after"].includes(item.position)) throw new Error();
      if (item.pending !== null) {
        if (typeof item.pending !== "string" || !Object.hasOwn(edges,item.pending)) throw new Error();
        const edge = edges[item.pending];
        // Rollback is durable before resolving an earlier forward edge. Its own
        // edge identity still defines the physical pre/post states to recognize.
        if (edge.from !== item.position || (edge.direction === "rollback" && record.direction !== "rollback") || ++pendingCount > 1) throw new Error();
      }
      if (record.phase === "prepared" && (record.direction !== "forward" || item.position !== "before" || item.pending !== null)) throw new Error();
      if (record.phase === "complete" && (item.position !== (record.direction === "forward" ? "after" : "before") || item.pending !== null)) throw new Error();
    }
    if (record.phase === "prepared" && record.direction !== "forward") throw new Error();
  } catch { return fail("invalid-journal", "The transaction journal is invalid, changed, or belongs to another checkout."); }
  return record;
}

async function saveConflict(workspace: TransactionWorkspace, record: TransactionRecord, message: string): Promise<never> {
  // Historical completion receipts are immutable even when a later replay is stale.
  if (record.phase !== "complete") await workspace.saveTransaction({...record,phase:"conflict",conflict:message});
  return fail("recovery-conflict",message);
}

function directionTarget(record: TransactionRecord): InstallationState { return record.direction === "forward" ? record.core.after : record.core.rollback; }

/** Check all dependencies, including untouched inputs and every retained slot. */
async function checkReadSet(workspace: TransactionWorkspace, record: TransactionRecord, requireFinal: boolean): Promise<void> {
  const finalPosition = record.direction === "forward" ? "after" : "before";
  for (const input of record.core.readSet) {
    const index = record.core.mutations.findIndex(item => item.path === input.path);
    if (index < 0) {
      if (!equal(observation(await workspace.inspect(input.path)),input.before)) return saveConflict(workspace,record,`Current bytes or object identity differ from the journal: ${input.path}`);
      continue;
    }
    const intent = record.core.mutations[index]!, progress = record.progress[index]!;
    if (requireFinal && (progress.pending !== null || progress.position !== finalPosition)) return saveConflict(workspace,record,`Installation publication requires fully acknowledged file transitions: ${input.path}`);
    const actual = await mutationSlots(workspace,intent);
    const expected = expectedSlots(intent,progress.position);
    const pendingEnd = progress.pending === null ? null : expectedSlots(intent,edges[progress.pending].to);
    if (!equal(actual,expected) && !(pendingEnd && equal(actual,pendingEnd))) return saveConflict(workspace,record,`Current bytes or object identity differ in target or retained slots: ${input.path}`);
  }
}

async function generationPreflight(workspace: TransactionWorkspace, record: TransactionRecord): Promise<{currentDigest: string; target: InstallationState; targetDigest: string}> {
  const {before,after,rollback} = record.core;
  const current = installation(await workspace.readInstallation(),workspace);
  const currentDigest = digestInstallationState(current), beforeDigest = digestInstallationState(before), afterDigest = digestInstallationState(after), rollbackDigest = digestInstallationState(rollback);
  const target = directionTarget(record), targetDigest = digestInstallationState(target);
  const allowed = record.direction === "forward" ? [beforeDigest,afterDigest] : [beforeDigest,afterDigest,rollbackDigest];
  if (!allowed.includes(currentDigest)) return saveConflict(workspace,record,"Installation generation changed; this transaction cannot overwrite it.");
  if (record.phase === "complete" && currentDigest !== targetDigest) return saveConflict(workspace,record,"Completed journal does not match the published installation generation.");
  return {currentDigest,target,targetDigest};
}

async function preflight(workspace: TransactionWorkspace, record: TransactionRecord): Promise<{currentDigest: string; target: InstallationState; targetDigest: string}> {
  const generation = await generationPreflight(workspace,record);
  await checkReadSet(workspace,record,generation.currentDigest === generation.targetDigest);
  return generation;
}

async function saveProgress(workspace: TransactionWorkspace, record: TransactionRecord, index: number, progress: MutationProgress): Promise<TransactionRecord> {
  const next: TransactionRecord = {...record,progress:record.progress.map((item,i) => i === index ? progress : item)};
  await workspace.saveTransaction(next);
  return next;
}

/**
 * Resolve exactly the durable pending edge. A failed/missing acknowledgement
 * never authorizes another move until target AND retained slots are recognized.
 * A durably requested rollback cancels a proven-unexecuted forward edge instead
 * of finishing it. Every restart must make the same decision from the journal.
 */
async function settlePending(workspace: TransactionWorkspace, record: TransactionRecord, index: number): Promise<TransactionRecord> {
  const intent = record.core.mutations[index]!, progress = record.progress[index]!;
  if (progress.pending === null) return record;
  const edge = edges[progress.pending];
  const cancelUnexecuted = record.direction === "rollback" && edge.direction === "forward";
  const start = expectedSlots(intent,edge.from), end = expectedSlots(intent,edge.to);
  const actual = await mutationSlots(workspace,intent);
  // With an absent source, start and end coincide physically. The journal still
  // advances the logical position; no nonexistent object is passed to a move.
  if (!equal(actual,end)) {
    if (!equal(actual,start)) return saveConflict(workspace,record,`Cannot reconcile pending ${progress.pending}; target or retained object changed: ${intent.path}`);
    if (cancelUnexecuted) return saveProgress(workspace,record,index,{...progress,pending:null});
    if (start[edge.source].content !== null) await workspace.moveMutation(intent,progress.pending);
    if (!equal(await mutationSlots(workspace,intent),end)) return saveConflict(workspace,record,`Pending ${progress.pending} did not produce its exact retained slot state: ${intent.path}`);
  }
  return saveProgress(workspace,record,index,{...progress,position:edge.to,pending:null});
}

async function advanceMutation(workspace: TransactionWorkspace, record: TransactionRecord, index: number): Promise<TransactionRecord> {
  const intent = record.core.mutations[index]!;
  const finalPosition = record.direction === "forward" ? "after" : "before";
  while (record.progress[index]!.pending !== null || record.progress[index]!.position !== finalPosition) {
    const progress = record.progress[index]!;
    if (progress.pending !== null) {
      record = await settlePending(workspace,record,index);
      continue;
    }
    if (!equal(await mutationSlots(workspace,intent),expectedSlots(intent,progress.position))) return saveConflict(workspace,record,`File or retained object changed before its next move: ${intent.path}`);
    const pending: MutationEdge = record.direction === "forward"
      ? progress.position === "before" ? "retain-original" : "publish-replacement"
      : progress.position === "after" ? "retain-replacement" : "restore-original";
    // This durable write must precede every possible native move, including retries.
    record = await saveProgress(workspace,record,index,{...progress,pending});
  }
  return record;
}

async function advance(workspace: TransactionWorkspace, record: TransactionRecord): Promise<{status:"applied" | "rolled-back"; transactionId:string}> {
  const {mutations} = record.core;
  const {currentDigest,target,targetDigest} = await preflight(workspace,record);
  if (record.phase === "complete") {
    return {status:record.direction === "forward" ? "applied" : "rolled-back",transactionId:record.core.transactionId};
  }
  record = {...record,phase:"running",conflict:null};
  await workspace.saveTransaction(record);
  if (currentDigest !== targetDigest) {
    const pendingIndex = record.progress.findIndex(item => item.pending !== null);
    if (pendingIndex >= 0) record = await settlePending(workspace,record,pendingIndex);
    const ordered = mutations.map((_,index) => index);
    if (record.direction === "rollback") ordered.reverse();
    for (const index of ordered) record = await advanceMutation(workspace,record,index);
    // Preserved/project-owned inputs and retained slots remain dependencies.
    // No pending edge or unacknowledged logical absence may cross publication.
    await checkReadSet(workspace,record,true);
    await workspace.commitInstallation(currentDigest,target);
    // Publication provenance is atomically issued by the store, not a caller's
    // progress update. Reload it before completing (also after legacy upgrade).
    record=await journal(await workspace.loadTransaction(record.core.transactionId),workspace,record.core.transactionId);
  }
  await workspace.saveTransaction({...record,phase:"complete",conflict:null});
  return {status:record.direction === "forward" ? "applied" : "rolled-back",transactionId:record.core.transactionId};
}

export async function resumeUpdate(workspace: TransactionWorkspace, transactionId: string): Promise<{status:"applied" | "rolled-back"; transactionId:string}> {
  return workspace.withExclusiveLock(async () => {
    await noOtherPending(workspace,transactionId);
    return advance(workspace,await journal(await workspace.loadTransaction(transactionId),workspace,transactionId));
  });
}

export async function rollbackUpdate(workspace: TransactionWorkspace, transactionId: string): Promise<{status:"applied" | "rolled-back"; transactionId:string}> {
  return workspace.withExclusiveLock(async () => {
    await noOtherPending(workspace,transactionId);
    let record = await journal(await workspace.loadTransaction(transactionId),workspace,transactionId);
    if (record.direction !== "rollback") {
      // Stale/drifted terminal receipts remain immutable. For unfinished work,
      // remember a valid rollback request even when a later slot check conflicts.
      if (record.phase === "complete") await preflight(workspace,record);
      else await generationPreflight(workspace,record);
      record = {...record,direction:"rollback",phase:"running",conflict:null};
      // Persist the request before acknowledging/cancelling any unresolved edge.
      // Its edge identity stays intact, so recovery cannot reinterpret its effect
      // or resume forward publication after a lost rollback acknowledgement.
      await workspace.saveTransaction(record);
    }
    return advance(workspace,record);
  });
}

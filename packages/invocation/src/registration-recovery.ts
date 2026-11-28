import {keys,requireInvocation,sha} from './records.js';
const intentFields=['schemaVersion','recordType','operationId','bindingId','requestDigest','bindingDigest','argumentDigest','commandFamily','startedAt','digest'];
const outcomeFields=['schemaVersion','recordType','operationId','intentDigest','finishedAt','facts','digest'];
export function validateRegistrationIntent(value:Record<string,unknown>,bindingId:string,requestDigest:string):void {
 keys(value,intentFields);sha(value.digest);
 requireInvocation(value.schemaVersion===1&&value.recordType==='invocation-intent'&&value.operationId===bindingId&&value.bindingId===bindingId&&value.requestDigest===requestDigest&&value.bindingDigest===null&&value.argumentDigest===null&&value.commandFamily==='registration-self-inspection'&&typeof value.startedAt==='string'&&Number.isFinite(Date.parse(value.startedAt)),'invalid-registration-intent');
}
/** Signed bytes do not establish the record's meaning. Admit the recovery action
 * only after both fixed envelopes match this exact registration operation. */
export async function recoverRegistration<T>(intent:Record<string,unknown>,outcome:Record<string,unknown>,bindingId:string,requestDigest:string,recover:()=>Promise<T>):Promise<T>{
 validateRegistrationIntent(intent,bindingId,requestDigest);keys(outcome,outcomeFields);sha(outcome.digest);
 requireInvocation(outcome.schemaVersion===1&&outcome.recordType==='invocation-outcome'&&outcome.operationId===bindingId&&outcome.intentDigest===intent.digest&&typeof outcome.finishedAt==='string'&&Number.isFinite(Date.parse(outcome.finishedAt)),'invalid-registration-outcome');
 return recover();
}

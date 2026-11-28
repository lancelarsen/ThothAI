import {keys,requireInvocation,type ChildOutcome} from './records.js';
/** A recorded file alone is not evidence that the child completed normally. */
export function resolvedChild(value:unknown,startedPid:unknown):boolean {
 keys(value,['pid','exitObserved','closeObserved','exitCode','signal','terminationRequested','terminationAccepted','outcome']);
 requireInvocation((value.pid===null||Number.isSafeInteger(value.pid)&&(value.pid as number)>0)&&['exitObserved','closeObserved','terminationRequested'].every(k=>typeof value[k]==='boolean')&&(value.exitCode===null||Number.isSafeInteger(value.exitCode))&&(value.signal===null||typeof value.signal==='string')&&(value.terminationAccepted===null||typeof value.terminationAccepted==='boolean')&&['closed','launch-failed','deadline','output-bound','unknown'].includes(value.outcome as string),'invalid-child-outcome');
 const facts=value as unknown as ChildOutcome;
 return Number.isSafeInteger(startedPid)&&startedPid===facts.pid&&facts.exitObserved&&facts.closeObserved&&facts.exitCode!==null&&facts.signal===null&&!facts.terminationRequested&&facts.outcome==='closed';
}

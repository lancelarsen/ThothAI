import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {digestRecord} from '../../packages/contracts/src/reconciliation.js';
import {parseHelperPin} from '../../packages/contracts/src/helper-pin.js';
import {validateNotices,parseNoticeInventory,type NoticeObservations} from '../check-notices.js';
const inventory=parseNoticeInventory(JSON.parse(await readFile('release/notices.json','utf8')));
function fixture(){
 const dependencies=inventory.dependencies.map(dep=>{const body={name:dep.name,version:dep.version,contentDigest:'a'.repeat(64),fileCount:1,totalBytes:1};return {id:digestRecord(body),...body};}).sort((a,b)=>a.id.localeCompare(b.id));
 const body={schemaVersion:1,recordType:'helper-pin',manifestPolicyVersion:1,package:{name:'thoth-workspace',version:'0.1.0-dev.22',entrypoint:'dist/packages/cli/src/main.js',contentDigest:'b'.repeat(64),fileCount:1,totalBytes:1},runtime:{nodeVersion:'24.22.3',platform:'win32',arch:'x64',executableSha256:'c'.repeat(64)},canonicalBundleDigest:'d'.repeat(64),dependencies,resolutions:dependencies.map(dep=>({from:'helper',name:dep.name,to:dep.id})).sort((a,b)=>a.name.localeCompare(b.name))};
 const pin=parseHelperPin({...body,digest:digestRecord(body)});
 const observations:NoticeObservations={files:new Map(inventory.files.map(file=>[file.path,{sha256:file.sha256,bytes:file.bytes}])),dependencies:inventory.dependencies.map(dep=>({...dep}))};
 return {pin,observations};
}
test('matching synthetic measured observations preserve unresolved attribution',()=>{
 const {pin,observations}=fixture(),result=validateNotices(inventory,pin,observations);
 assert.equal(result.mechanicalStatus,'passed');assert.equal(result.clearance,'not-established');assert.ok(result.unresolvedFindings.length>=1);
});
test('notice and attributed asset missing or changed bytes fail mechanical checks',()=>{
 for(const file of inventory.files){const {pin,observations}=fixture();observations.files.delete(file.path);assert.equal(validateNotices(inventory,pin,observations).mechanicalStatus,'failed');observations.files.set(file.path,{sha256:'0'.repeat(64),bytes:file.bytes});assert.equal(validateNotices(inventory,pin,observations).mechanicalStatus,'failed');}
});
test('omitted production dependency, version and license metadata drift fail',()=>{
 const {pin,observations}=fixture();
 const omitted=structuredClone(inventory);omitted.dependencies.pop();assert.match(validateNotices(omitted,pin,observations).issues.join('\n'),/lacks a matching notice/);
 const version=structuredClone(inventory);version.dependencies[0]!.version='0.0.0';assert.match(validateNotices(version,pin,observations).issues.join('\n'),/production closure/);
 for(const field of ['license','packageMetadataSha256','licenseSha256'] as const){const changed=structuredClone(observations);changed.dependencies[0]![field]='changed';assert.match(validateNotices(inventory,pin,changed).issues.join('\n'),/metadata or license differs/);}
 observations.dependencies=[];assert.equal(validateNotices(inventory,pin,observations).mechanicalStatus,'failed');
});
test('distinct measured components sharing a name/version cannot pass with only one observation',()=>{
 const {pin,observations}=fixture(),original=pin.dependencies[0]!;
 const {id:_id,...component}=original;
 const changed={...component,contentDigest:'e'.repeat(64)};
 const duplicate={...changed,id:digestRecord(changed)};
 const {digest:_digest,...body}=structuredClone(pin);
 body.dependencies.push(duplicate);body.dependencies.sort((a,b)=>a.id.localeCompare(b.id));
 // The second copy resolves transitively, so this remains a valid measured
 // graph with distinct IDs; the observations still contain only the first copy.
 body.resolutions.push({from:original.id,name:duplicate.name,to:duplicate.id});
 body.resolutions.sort((a,b)=>`${a.from}\0${a.name}`<`${b.from}\0${b.name}`?-1:1);
 const measured=parseHelperPin({...body,digest:digestRecord(body)});
 const result=validateNotices(inventory,measured,observations);
 assert.equal(result.mechanicalStatus,'failed');assert.match(result.issues.join('\n'),/Ambiguous measured components/);
 assert.deepEqual(result.unresolvedFindings,inventory.unresolvedFindings);
});
test('inventory rejects duplicate paths, traversal and detached dependency notice',()=>{
 const duplicate=structuredClone(inventory);duplicate.files.push(duplicate.files[0]!);assert.throws(()=>parseNoticeInventory(duplicate),/duplicate/);
 const unsafe=structuredClone(inventory);unsafe.files[0]!.path='../outside';assert.throws(()=>parseNoticeInventory(unsafe),/Invalid/);
 const missing=structuredClone(inventory);missing.dependencies[0]!.noticePath='absent';assert.throws(()=>parseNoticeInventory(missing),/Invalid/);
});

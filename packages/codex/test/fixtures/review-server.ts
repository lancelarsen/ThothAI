import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { openCodexReviewTransport, type CodexReviewLaunch } from "../../src/review-transport.js";

interface Configuration {scenario:string;logPath:string;limit?:number;variant?:string;launch?:CodexReviewLaunch;envRace?:"remove"|"inject"}
const config=JSON.parse(process.argv[2]??"null") as Configuration;
if(config.scenario==="launcher-refusal"){
  try{
    if(config.envRace==="remove")process.env.CODEX_EXEC_SERVER_URL="synthetic-initial-value";
    else if(config.envRace==="inject")delete process.env.CODEX_EXEC_SERVER_URL;
    const opening=openCodexReviewTransport(config.launch!);
    // Deliberately change the child-local environment after the async function
    // has started, before waiting for its first filesystem operation to finish.
    if(config.envRace==="remove")delete process.env.CODEX_EXEC_SERVER_URL;
    else if(config.envRace==="inject")process.env.CODEX_EXEC_SERVER_URL="synthetic-later-value";
    const transport=await opening;await transport.close();process.stdout.write(JSON.stringify({status:"unexpected-success"})+"\n");process.exitCode=1;
  }
  catch(error){process.stdout.write(JSON.stringify({status:"refused",message:(error as Error).message,race:config.envRace??null})+"\n");}
}else{
const log=(value:unknown):void=>appendFileSync(config.logPath,JSON.stringify(value)+"\n");
const delay=(ms:number):Promise<void>=>new Promise(accept=>setTimeout(accept,ms));
const send=(value:unknown):void=>{process.stdout.write(JSON.stringify(value)+"\n");};
let acknowledged=false;
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
process.stdout.on("error",()=>process.exit(0));
input.on("line",line=>{void receive(JSON.parse(line) as {id?:number;method:string;params?:unknown});});
input.on("close",()=>{
  log({event:"eof"});process.send?.({event:"eof"});
  if(config.scenario==="ignore-eof"){setInterval(()=>{},1000);return;}
  if(config.scenario==="delayed-eof"){setTimeout(()=>{log({event:"graceful-drain-complete"});if(process.connected)process.disconnect();},150);return;}
  if(config.scenario==="partial-eof"){process.stdout.write('{"unfinished":',()=>{if(process.connected)process.disconnect();});return;}
  if(config.scenario==="nonzero-eof")process.exitCode=7;
  if(process.connected)process.disconnect();
});

async function receive(message:{id?:number;method:string;params?:unknown}):Promise<void>{
  log(message);process.send?.({event:"received",method:message.method});
  if(message.method==="initialized"){acknowledged=true;return;}
  if(message.method==="initialize"){send({id:message.id,result:{initialized:false}});return;}
  const normal={id:message.id,result:{acknowledged,method:message.method,text:"A😀é中B"}};
  switch(config.scenario){
    case "fragmented":{
      const encoded=Buffer.from(JSON.stringify(normal)+"\r\n"),start=encoded.indexOf(Buffer.from("😀"));
      for(const chunk of [encoded.subarray(0,start+1),encoded.subarray(start+1,start+3),encoded.subarray(start+3,encoded.length-1),encoded.subarray(encoded.length-1)]){process.stdout.write(chunk);await delay(8);}return;
    }
    case "malformed":process.stdout.write('{"id":broken}\n');return;
    case "invalid-utf8":process.stdout.write(Buffer.from([0xff,10]));return;
    case "bad-envelope":send({jsonrpc:"1.0",...normal});return;
    case "extra-response-field":send({...normal,privateExtra:"PRIVATE_RESPONSE_CANARY"});return;
    case "wrong-id":send({...normal,id:(message.id??0)+100});return;
    case "string-id":send({...normal,id:String(message.id)});return;
    case "duplicate":process.stdout.write(JSON.stringify(normal)+"\n"+JSON.stringify(normal)+"\n");return;
    case "valid-then-malformed":process.stdout.write(JSON.stringify(normal)+'\n{"broken":\n');return;
    case "server-request":send({id:999,method:"item/commandExecution/requestApproval",params:{private:"PRIVATE_EXECUTION_CANARY"}});return;
    case "execution-notification":send({method:"turn/started",params:{private:"PRIVATE_EXECUTION_CANARY"}});return;
    case "notification":send({method:"remoteControl/status/changed",emittedAtMs:123,params:{private:"PRIVATE_NOTIFICATION_CANARY"}});send(normal);return;
    case "bad-notification":send({method:"remoteControl/status/changed",emittedAtMs:config.variant==="negative"?-1:config.variant==="fractional"?0.5:"123",params:{private:"PRIVATE_NOTIFICATION_CANARY"}});return;
    case "remote-error":send({id:message.id,error:{code:-32000,message:"PRIVATE_REMOTE_CANARY",data:{secret:"PRIVATE_ERROR_DATA"}}});return;
    case "line-exact":case "line-over":{
      const value={id:message.id,result:{padding:""}},size=Buffer.byteLength(JSON.stringify(value));value.result.padding="p".repeat(config.limit!-size+(config.scenario==="line-over"?1:0));send(value);return;
    }
    case "unterminated-over":process.stdout.write("x".repeat(config.limit!+1));return;
    case "lifetime":for(let i=0;i<20;i++){send({method:"status",params:{padding:"p".repeat(40)}});await delay(8);}return;
    case "stderr-exact":process.stderr.write("s".repeat(config.limit!),()=>send(normal));return;
    case "stderr-over":process.stderr.write("PRIVATE_STDERR_CANARY"+"s".repeat(config.limit!));return;
    case "hang":return;
    case "delayed":await delay(60);send(normal);return;
    case "early-exit":process.exit(0);
    default:send(normal);
  }
}
process.send?.({event:"ready"});
}

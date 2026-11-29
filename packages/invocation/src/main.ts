#!/usr/bin/env node
import {supportsNodeVersion,SUPPORTED_NODE_MESSAGE} from '../../binding/src/runtime-policy.js';
import {parseInvocationCommand} from './command.js';
import {registerInvocation,invocationStatus,runInvocation} from './index.js';
import {InvocationError,supportedInvocationPlatform} from './records.js';
try{
 if(!supportsNodeVersion(process.versions.node))throw new Error(SUPPORTED_NODE_MESSAGE);
 if(!supportedInvocationPlatform(process.platform,process.arch))throw new InvocationError('unsupported-platform');
 const command=parseInvocationCommand(process.argv.slice(2));
 if(command.action==='run')process.exitCode=await runInvocation(command);
 else{const result=command.action==='register'?await registerInvocation(command):await invocationStatus(command);process.stdout.write(JSON.stringify(result,null,2)+'\n');process.exitCode='status' in result?0:result.identity==='matching'?0:1;}
}catch(error){process.stderr.write(JSON.stringify({schemaVersion:1,error:{code:error instanceof InvocationError?error.code:'invocation-unavailable'}})+'\n');process.exitCode=2;}

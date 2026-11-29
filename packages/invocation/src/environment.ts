import {dirname,join} from 'node:path';
import {localPath,requireInvocation} from './records.js';
export type HostEnvironmentMode='none'|'codex-local';
/** Named finite host channel; never forward Node, .NET, proxy, gateway or API keys. */
export function invocationEnvironment(source:NodeJS.ProcessEnv,nodeExecutable:string,powershellExecutable:string,mode:HostEnvironmentMode='none'):NodeJS.ProcessEnv{
 if(process.platform!=='win32')return posixInvocationEnvironment(source,nodeExecutable,powershellExecutable,mode);
 const values=new Map<string,string>(),seen=new Set<string>();
 for(const [key,value] of Object.entries(source)){
  const folded=key.toUpperCase();requireInvocation(!seen.has(folded),'ambiguous-environment');seen.add(folded);if(value!==undefined)values.set(folded,value);
 }
 for(const name of ['NODE_OPTIONS','NODE_PATH','NODE_PRESERVE_SYMLINKS','NODE_PRESERVE_SYMLINKS_MAIN'])requireInvocation(!values.get(name),'unsupported-environment');
 const systemRoot=values.get('SYSTEMROOT');localPath(systemRoot);const windir=values.get('WINDIR');requireInvocation(!windir||windir.toLowerCase()===systemRoot.toLowerCase(),'ambiguous-windows-root');
 const env:NodeJS.ProcessEnv={SystemRoot:systemRoot,WINDIR:systemRoot,PATH:[dirname(nodeExecutable),dirname(powershellExecutable),join(systemRoot,'System32')].join(';'),PSModulePath:join(dirname(powershellExecutable),'Modules')};
 for(const key of ['TEMP','TMP']){const value=values.get(key);requireInvocation(value,'missing-temporary-root');localPath(value);env[key]=value;}
 if(mode==='codex-local')for(const key of ['USERPROFILE','APPDATA','LOCALAPPDATA']){const value=values.get(key);requireInvocation(value,'missing-host-profile');localPath(value);env[key]=value;}
 return Object.freeze(env);
}

export function posixInvocationEnvironment(source:NodeJS.ProcessEnv,nodeExecutable:string,pythonExecutable:string,mode:HostEnvironmentMode):NodeJS.ProcessEnv{
 for(const name of ['NODE_OPTIONS','NODE_PATH','NODE_PRESERVE_SYMLINKS','NODE_PRESERVE_SYMLINKS_MAIN'])requireInvocation(!source[name],'unsupported-environment');
 const temporary=source.TMPDIR??'/tmp';localPath(temporary);
 const env:NodeJS.ProcessEnv={PATH:[dirname(nodeExecutable),dirname(pythonExecutable),'/usr/bin','/bin'].join(':'),TMPDIR:temporary,LANG:'C.UTF-8'};
 if(mode==='codex-local'){
  localPath(source.HOME);env.HOME=source.HOME;
  for(const key of ['XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])if(source[key]){localPath(source[key]);env[key]=source[key];}
 }
 return Object.freeze(env);
}

/** These roots can receive native temporary files or host startup state. */
export function environmentDestinations(env:NodeJS.ProcessEnv):readonly string[]{
 const roots=[];
 for(const key of ['TEMP','TMP','TMPDIR','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_STATE_HOME','XDG_CACHE_HOME'])if(env[key]!==undefined){localPath(env[key]);roots.push(env[key]);}
 return Object.freeze([...new Set(roots)]);
}

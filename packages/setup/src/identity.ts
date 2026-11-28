import type { InstallationState } from '../../contracts/src/installation.js';
import { parseHelperPin } from '../../contracts/src/helper-pin.js';

/** This is retained private identity, not publisher trust or executor equality. */
export function installedHelperIdentity(installation:InstallationState):{installedHelperPinDigest:string|null;installedHelperPinStatus:'validated'|'missing'|'invalid'} {
  const owned=installation.artifacts.find(item=>item.path.toLowerCase()==='.thoth/helper-pin.json');
  if(!owned)return {installedHelperPinDigest:null,installedHelperPinStatus:'missing'};
  try{
    if(owned.path!=='.thoth/helper-pin.json'||owned.ownership!=='managed'||owned.baseline===null||owned.routing)throw new TypeError();
    const bytes=Buffer.from(owned.baseline.contentBase64,'base64');
    const pin=parseHelperPin(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
    if(pin.package.version!==installation.installedVersion)throw new TypeError();
    return {installedHelperPinDigest:pin.digest,installedHelperPinStatus:'validated'};
  }catch{return {installedHelperPinDigest:null,installedHelperPinStatus:'invalid'};}
}

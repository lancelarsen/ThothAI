using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Security.Cryptography;

namespace Thoth.Native {
  public sealed partial class RootLease {
    const int ProposalCapacity=1024, ProposalTotalBytes=64*1024*1024;
    const string ProposalCapabilityKey="capability.core-proposals-v1";
    public sealed class ProposalEntry {
      public string OperationKey; public string Kind; public string StageToken;
      public string Identity; public string Sha256; public string SecuritySha256;
      public uint Attributes; public int Bytes;
    }
    public sealed class ProposalInventory {public ProposalEntry[] Entries;public int TotalBytes;public int Capacity=ProposalCapacity;}
    static string ProposalHash(byte[] bytes) {return Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();}
    static void ProposalToken(string value) {Require(Regex.IsMatch(value??"",@"\A[a-f0-9]{64}\z"),"Invalid proposal token.");}
    static int ProposalBound(string kind) {
      switch(kind){case "registration":return 128*1024;case "draft":return 128*1024;case "dossier":return 512*1024;case "manifest":return 16*1024;default:throw new InvalidOperationException("Invalid proposal kind.");}
    }
    static string ProposalPath(string operationKey,string kind,string stageToken) {
      ProposalToken(operationKey);ProposalBound(kind);
      if(stageToken!=null){ProposalToken(stageToken);return "vault/core-proposal-stage."+operationKey+"."+kind+"."+stageToken+".tmp";}
      return "vault/core-proposal."+operationKey+"."+kind+(kind=="draft"?".md":".json");
    }
    static void ProposalKeys(JsonElement value,params string[] keys) {
      Require(value.ValueKind==JsonValueKind.Object,"Invalid proposal metadata object.");var seen=new HashSet<string>(StringComparer.Ordinal);
      foreach(var property in value.EnumerateObject())Require(Array.IndexOf(keys,property.Name)>=0&&seen.Add(property.Name),"Unexpected or duplicate proposal metadata field.");
      Require(seen.Count==keys.Length,"Missing proposal metadata field.");
    }
    static string ProposalString(JsonElement value,string field) {var item=value.GetProperty(field);Require(item.ValueKind==JsonValueKind.String,"Invalid proposal string.");return item.GetString();}
    static void ProposalHashField(JsonElement value,string field) {ProposalToken(ProposalString(value,field));}
    string ProposalBinding(string projectIdentity) {
      Require(Regex.IsMatch(projectIdentity??"",@"\Awindows:[a-f0-9]{48}\z"),"Invalid proposal project binding.");
      return ProposalHash(Encoding.UTF8.GetBytes("{\"rootIdentity\":\""+projectIdentity+"\",\"storageRootIdentity\":\""+Identity(directories["vault"])+"\"}"));
    }
    JsonDocument ProposalRegistration(byte[] bytes,string operationKey,string projectIdentity) {
      Require(bytes.Length>0&&bytes.Length<=ProposalBound("registration"),"Proposal registration exceeds its bound.");
      var document=JsonDocument.Parse(new UTF8Encoding(false,true).GetString(bytes));
      try{
        var value=document.RootElement;
        ProposalKeys(value,"schemaVersion","recordType","operationKey","bindingDigest","requestDigest","reviewDigest","sourceSnapshotDigest","capabilityPlan","preparedAt","roots","objects");
        Require(value.GetProperty("schemaVersion").GetInt32()==1&&ProposalString(value,"recordType")=="core-proposal-registration"&&ProposalString(value,"operationKey")==operationKey,"Invalid proposal registration identity.");
        foreach(string field in new[]{"operationKey","bindingDigest","requestDigest","reviewDigest","sourceSnapshotDigest"})ProposalHashField(value,field);
        Require(ProposalString(value,"bindingDigest")==ProposalBinding(projectIdentity),"Proposal registration differs from held project/vault binding.");
        Require(Regex.IsMatch(ProposalString(value,"preparedAt"),@"\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\z"),"Invalid proposal preparation time.");
        var plan=value.GetProperty("capabilityPlan");ProposalKeys(plan,"capability","action","beforeDigest","afterDigest");ProposalHashField(plan,"beforeDigest");ProposalHashField(plan,"afterDigest");
        string action=ProposalString(plan,"action");Require(ProposalString(plan,"capability")=="core-proposals-v1"&&(action=="enable"||action=="retain"),"Invalid proposal capability plan.");
        Require((ProposalString(plan,"beforeDigest")==ProposalString(plan,"afterDigest"))==(action=="retain"),"Invalid proposal capability transition.");
        var roots=value.GetProperty("roots");Require(roots.ValueKind==JsonValueKind.Array&&roots.GetArrayLength()>0&&roots.GetArrayLength()<=16,"Invalid proposal root membership.");var rootTokens=new HashSet<string>();
        foreach(var root in roots.EnumerateArray()){
          ProposalKeys(root,"recordToken","decisionToken","supportTokens");ProposalHashField(root,"recordToken");ProposalHashField(root,"decisionToken");Require(rootTokens.Add(ProposalString(root,"recordToken")),"Duplicate proposal root.");
          var support=root.GetProperty("supportTokens");ProposalKeys(support,"paths","records","requests","decisions","content","operations");
          foreach(var field in support.EnumerateObject()){
            Require(field.Value.ValueKind==JsonValueKind.Array&&field.Value.GetArrayLength()<=4096,"Invalid proposal support token bound.");var tokens=new HashSet<string>();
            foreach(var token in field.Value.EnumerateArray()){Require(token.ValueKind==JsonValueKind.String,"Invalid proposal support token.");ProposalToken(token.GetString());Require(tokens.Add(token.GetString()),"Duplicate proposal support token.");}
          }
        }
        var objects=value.GetProperty("objects");Require(objects.ValueKind==JsonValueKind.Array&&objects.GetArrayLength()==3,"Invalid proposal object membership.");int index=0;
        foreach(var item in objects.EnumerateArray()){
          ProposalKeys(item,"kind","sha256","bytes");string kind=new[]{"draft","dossier","manifest"}[index++];Require(ProposalString(item,"kind")==kind,"Invalid proposal object order.");ProposalHashField(item,"sha256");int length=item.GetProperty("bytes").GetInt32();Require(length>0&&length<=ProposalBound(kind),"Invalid proposal object size.");
        }
        return document;
      }catch{document.Dispose();throw;}
    }
    Snapshot ProposalSnapshot(string path,bool allowMissing) {
      using(var file=OpenFile(path,allowMissing)){if(file==null)return null;PrivateAnchor(file);return file.Read();}
    }
    public ProposalInventory ProposalCatalog() {lock(gate){
      VerifyPrivateVault();var entries=new List<ProposalEntry>();long total=0;
      foreach(string path in System.IO.Directory.EnumerateFileSystemEntries(Path.Combine(RootPath,"vault"),"core-proposal*")){
        Require(entries.Count<ProposalCapacity,"Proposal catalog exceeds its bound.");string name=Path.GetFileName(path);
        var match=Regex.Match(name,@"\Acore-proposal\.([a-f0-9]{64})\.(registration|draft|dossier|manifest)\.(md|json)\z");string stageToken=null;
        if(!match.Success){match=Regex.Match(name,@"\Acore-proposal-stage\.([a-f0-9]{64})\.(registration|draft|dossier|manifest)\.([a-f0-9]{64})\.tmp\z");Require(match.Success,"Unknown proposal namespace occupant.");stageToken=match.Groups[3].Value;}
        string operationKey=match.Groups[1].Value,kind=match.Groups[2].Value;
        if(stageToken==null)Require(name==Path.GetFileName(ProposalPath(operationKey,kind,null)),"Unexpected proposal extension.");
        var snapshot=ProposalSnapshot("vault/"+name,false);int length=Convert.FromBase64String(snapshot.ContentBase64).Length;Require(length<=ProposalBound(kind),"Proposal object exceeds its bound.");total+=length;Require(total<=ProposalTotalBytes,"Proposal catalog byte limit reached.");
        entries.Add(new ProposalEntry {OperationKey=operationKey,Kind=kind,StageToken=stageToken,Identity=snapshot.Identity,Sha256=snapshot.Sha256,SecuritySha256=snapshot.SecuritySha256,Attributes=snapshot.Attributes,Bytes=length});
      }
      entries.Sort((a,b)=>StringComparer.Ordinal.Compare(ProposalPath(a.OperationKey,a.Kind,a.StageToken),ProposalPath(b.OperationKey,b.Kind,b.StageToken)));
      return new ProposalInventory {Entries=entries.ToArray(),TotalBytes=(int)total};
    }}
    public Snapshot ProposalRead(string operationKey,string kind,string stageToken) {lock(gate){VerifyPrivateVault();return ProposalSnapshot(ProposalPath(operationKey,kind,stageToken),true);}}
    JsonDocument ProposalAuthority(string operationKey,string projectIdentity,bool payload) {
      var registration=ProposalRead(operationKey,"registration",null);Require(registration!=null,"Proposal registration is missing.");
      var parsed=ProposalRegistration(Convert.FromBase64String(registration.ContentBase64),operationKey,projectIdentity);
      try{if(payload)Require(RemovalAnchorRead(ProposalCapabilityKey)!=null,"Proposal capability barrier is missing.");return parsed;}catch{parsed.Dispose();throw;}
    }
    static void ProposalPayload(JsonElement registration,string kind,byte[] bytes) {
      Require(kind!="registration","Payload cannot replace registration.");bool found=false;
      foreach(var item in registration.GetProperty("objects").EnumerateArray())if(ProposalString(item,"kind")==kind){Require(item.GetProperty("bytes").GetInt32()==bytes.Length&&ProposalString(item,"sha256")==ProposalHash(bytes),"Proposal payload differs from registration.");found=true;}
      Require(found,"Proposal payload kind is unregistered.");
    }
    Snapshot ProposalStageCore(string operationKey,string kind,byte[] bytes,int reservedEntries,long reservedBytes) {
      var catalog=ProposalCatalog();string digest=ProposalHash(bytes);
      foreach(var entry in catalog.Entries)if(entry.OperationKey==operationKey&&entry.Kind==kind&&entry.StageToken!=null&&entry.Sha256==digest&&entry.Bytes==bytes.Length){
        var retained=ProposalRead(operationKey,kind,entry.StageToken);Require(retained.ContentBase64==Convert.ToBase64String(bytes),"Proposal stage content changed.");retained.Path=entry.StageToken;return retained;
      }
      Require(catalog.Entries.Length+reservedEntries<=ProposalCapacity&&catalog.TotalBytes+reservedBytes<=ProposalTotalBytes,"Insufficient proposal publication capacity.");
      string token=Guid.NewGuid().ToString("N")+Guid.NewGuid().ToString("N"),path=ProposalPath(operationKey,kind,token);
      var staged=CreateFile(path,bytes,InheritedFileSecurity(directories["vault"]),0x20);staged.Path=token;return staged;
    }
    public Snapshot ProposalRegisterStage(string operationKey,string contentBase64,string projectIdentity) {lock(gate){
      VerifyPrivateVault();ProposalToken(operationKey);var bytes=Convert.FromBase64String(contentBase64);Require(Convert.ToBase64String(bytes)==contentBase64,"Invalid registration encoding.");
      using(var parsed=ProposalRegistration(bytes,operationKey,projectIdentity)){
        var existing=ProposalRead(operationKey,"registration",null);if(existing!=null)Require(existing.ContentBase64==contentBase64,"Proposal operation is already registered differently.");
        var catalog=ProposalCatalog();int registrations=0;foreach(var entry in catalog.Entries)if(entry.Kind=="registration"&&entry.StageToken==null)registrations++;
        Require(existing!=null||registrations<128,"Proposal operation retention limit reached.");
        long reserve=bytes.Length;foreach(var item in parsed.RootElement.GetProperty("objects").EnumerateArray())reserve+=item.GetProperty("bytes").GetInt32();
        return ProposalStageCore(operationKey,"registration",bytes,4,reserve);
      }
    }}
    public Snapshot ProposalStage(string operationKey,string kind,string contentBase64,string projectIdentity) {lock(gate){
      VerifyPrivateVault();ProposalToken(operationKey);ProposalBound(kind);var bytes=Convert.FromBase64String(contentBase64);Require(Convert.ToBase64String(bytes)==contentBase64,"Invalid proposal payload encoding.");
      using(var registration=ProposalAuthority(operationKey,projectIdentity,true)){ProposalPayload(registration.RootElement,kind,bytes);return ProposalStageCore(operationKey,kind,bytes,1,bytes.Length);}
    }}
    public Snapshot ProposalCommit(string operationKey,string kind,string stageToken,string expectedIdentity,string expectedSha256,string expectedSecuritySha256,uint expectedAttributes,string projectIdentity) {lock(gate){
      VerifyPrivateVault();var path=ProposalPath(operationKey,kind,stageToken);Require(stageToken!=null,"Proposal commit requires a stage.");
      var stage=ProposalRead(operationKey,kind,stageToken);Require(stage!=null&&stage.Identity==expectedIdentity&&stage.Sha256==expectedSha256&&stage.SecuritySha256==expectedSecuritySha256&&stage.Attributes==expectedAttributes,"Proposal stage observation changed.");
      var bytes=Convert.FromBase64String(stage.ContentBase64);
      if(kind=="registration"){using(var registration=ProposalRegistration(bytes,operationKey,projectIdentity)){} }
      else {using(var registration=ProposalAuthority(operationKey,projectIdentity,true))ProposalPayload(registration.RootElement,kind,bytes);}
      var existing=ProposalRead(operationKey,kind,null);if(existing!=null){Require(existing.ContentBase64==stage.ContentBase64,"Proposal destination conflicts.");return existing;}
      var moved=Move(path,ProposalPath(operationKey,kind,null),stage.Identity,stage.Sha256,stage.SecuritySha256,stage.Attributes);var after=ProposalRead(operationKey,kind,null);
      Require(after!=null&&after.Identity==moved.Identity&&after.Sha256==stage.Sha256&&after.SecuritySha256==stage.SecuritySha256&&after.Attributes==stage.Attributes,"Proposal publication not confirmed.");return after;
    }}
    // Called only after the bridge verifies an issued V2 item and exact checkpoint membership.
    public RemovalReceipt RemoveProposalExact(string operationKey,string kind,string stageToken,string expectedIdentity,string expectedSha256,string expectedSecuritySha256,uint expectedAttributes,string projectIdentity) {lock(gate){
      VerifyPrivateVault();Require(kind!="registration","Proposal registration is permanent metadata.");string path=ProposalPath(operationKey,kind,stageToken);
      using(var registration=ProposalAuthority(operationKey,projectIdentity,true)){
        bool known=false;foreach(var item in registration.RootElement.GetProperty("objects").EnumerateArray())if(ProposalString(item,"kind")==kind&&ProposalString(item,"sha256")==expectedSha256)known=true;
        Require(known,"Issued removal does not match registered proposal content.");
      }
      return RemoveExactLeaf(path,expectedIdentity,expectedSha256,expectedSecuritySha256,expectedAttributes,true);
    }}
  }
}

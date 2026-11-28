using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Thoth.Native {
  public sealed partial class RootLease {
    SafeFileHandle captureOwnerLock;
    string captureKey;
    uint captureParentPid;
    RootLease captureProject;
    RootLease captureArchive;
    bool capturePayloadLease;
    const int CaptureCapacity=1024;
    const int CaptureObjectBytes=512*1024;
    const long CaptureTotalBytes=64*1024*1024;
    public bool CaptureLockCreated {get;private set;}

    static void CaptureKey(string key) { Require(Regex.IsMatch(key??"",@"\A[a-f0-9]{64}\z"),"Invalid capture key."); }
    static void CaptureName(string name) {
      Require(Regex.IsMatch(name??"",@"\Acapture\.[a-f0-9]{64}\.(?:header|terminal|(?:segment|commit)\.[0-9]{5})\.json\z"),"Invalid capture object name.");
    }
    static bool CaptureStageName(string name) { return Regex.IsMatch(name??"",@"\Acapture-stage\.[a-f0-9]{64}\.[a-f0-9]{64}\.json\z"); }
    public void OpenCaptureOwner(string key,uint parentPid,bool createLock) { lock(gate) {
      VerifyArchive(); CaptureKey(key); Require(captureOwnerLock==null&&captureArchive==null&&guardProcess!=IntPtr.Zero,"Capture owner already initialized.");
      captureKey=key;captureParentPid=parentPid;
      // Capacity and binding are checked under the archive lease before creating a new lock.
      using(var archive=new RootLease(RootPath)) {
        archive.AttachParentGuard(parentPid);archive.OpenArchiveVault();archive.AcquireArchiveLock(false);
        Require(archive.HistoryRead("history-binding.json")!=null,"Existing archive binding is required.");
        var catalog=archive.CaptureCatalogInternal();
        bool exists=System.IO.File.Exists(Path.Combine(RootPath,"vault","capture-lock."+key));
        Require(exists||createLock&&catalog.Entries<CaptureCapacity,"Capture lock cannot be created.");
        if(!exists) {
          int open=0;foreach(string lockName in catalog.Locks) {
            string otherKey=lockName.Substring("capture-lock.".Length);
            if(Array.IndexOf(catalog.Names,"capture."+otherKey+".terminal.json")<0)open++;
          }
          // Include the newly retained lock and all pending owners, even before their header exists.
          Require(open<8&&catalog.Entries+1+(open+1)*2<=CaptureCapacity&&catalog.TotalBytes+(open+1)*128L*1024<=CaptureTotalBytes,"Capture closure reserve prevents new ownership admission.");
        }
        bool created;
        var handle=Child(directories["vault"],"capture-lock."+key,false,0x12019fu,0,createLock?3u:1u,0x20,createLock?InheritedFileSecurity(directories["vault"]):null,out created);
        Remember(handle);captureOwnerLock=handle;CaptureLockCreated=created;CheckCaptureLock(handle,"capture-lock."+key);
      }
    } }
    void CheckCaptureLock(SafeFileHandle handle,string name) {
      var info=Metadata(handle);Require((info.Attributes&(Directory|Reparse))==0&&info.Links==1&&info.SizeHigh==0&&info.SizeLow==0,"Capture lock must be an ordinary empty file.");
      CheckStreams(handle);Require(FinalName(handle)==Path.Combine(RootPath,"vault",name),"Capture lock path is aliased.");
      PrivateAnchor(new FileLease(this,handle,"vault/"+name));
    }
    public bool CaptureLockAvailable(string key) { lock(gate) {
      VerifyArchive();CaptureKey(key);bool created;SafeFileHandle handle=null;
      try {handle=Child(directories["vault"],"capture-lock."+key,false,0x12019fu,0,1,0x20,null,out created);CheckCaptureLock(handle,"capture-lock."+key);return true;}
      catch(System.ComponentModel.Win32Exception ex) {if(ex.NativeErrorCode==32)return false;throw;}
      finally {if(handle!=null)handle.Dispose();}
    } }
    public sealed class CaptureBatchBinding { public string ProjectRoot;public string RootIdentity;public string StorageRoot;public string StorageRootIdentity;public string VaultIdentity; }
    public CaptureBatchBinding BeginCaptureBatch(string projectRoot,string expectedRootIdentity) { lock(gate) {
      VerifyArchive();Require(captureOwnerLock!=null&&!captureOwnerLock.IsClosed&&captureArchive==null,"Capture ownership/batch state differs.");
      try {
        captureProject=new RootLease(projectRoot);captureProject.AcquireCheckoutLock(captureParentPid,false);
        Require(String.IsNullOrEmpty(expectedRootIdentity)||captureProject.RootIdentity==expectedRootIdentity,"Capture checkout identity changed.");
        var route=captureProject.Hold(".thoth/local/storage.json").Read();
        using(var json=JsonDocument.Parse(Convert.FromBase64String(route.ContentBase64))) {
          var value=json.RootElement;CaptureJsonKeys(value,new[]{"schemaVersion","storagePath","storageRootIdentity"});
          Require(value.GetProperty("schemaVersion").GetInt32()==1&&value.GetProperty("storagePath").GetString()==Path.Combine(RootPath,"vault")&&value.GetProperty("storageRootIdentity").GetString()==Identity(directories["vault"]),"Capture routing binding differs.");
        }
        captureArchive=new RootLease(RootPath);captureArchive.AttachParentGuard(captureParentPid);var vault=captureArchive.OpenArchiveVault();captureArchive.AcquireArchiveLock(false);
        Require(captureArchive.RootIdentity==RootIdentity&&vault.Identity==Identity(directories["vault"])&&captureArchive.HistoryRead("history-binding.json")!=null,"Capture archive binding changed.");
        capturePayloadLease=true;
        return new CaptureBatchBinding {ProjectRoot=captureProject.RootPath,RootIdentity=captureProject.RootIdentity,StorageRoot=Path.Combine(RootPath,"vault"),StorageRootIdentity=RootIdentity,VaultIdentity=vault.Identity};
      } catch(System.ComponentModel.Win32Exception ex) {EndCaptureBatch();if(ex.NativeErrorCode==32||ex.NativeErrorCode==33)throw new InvalidOperationException("capture-lease-busy");throw;}
      catch {EndCaptureBatch();throw;}
    } }
    public void BeginCaptureRead(uint parentPid) { lock(gate) {
      VerifyArchive();Require(captureArchive==null,"Capture batch already held.");
      try {captureArchive=new RootLease(RootPath);captureArchive.AttachParentGuard(parentPid);var vault=captureArchive.OpenArchiveVault();captureArchive.AcquireArchiveLock(false);
        Require(captureArchive.RootIdentity==RootIdentity&&vault.Identity==Identity(directories["vault"])&&captureArchive.HistoryRead("history-binding.json")!=null,"Capture archive binding changed.");
        capturePayloadLease=false;
      }catch(System.ComponentModel.Win32Exception ex){EndCaptureBatch();if(ex.NativeErrorCode==32||ex.NativeErrorCode==33)throw new InvalidOperationException("capture-lease-busy");throw;}
      catch{EndCaptureBatch();throw;}
    } }
    public void EndCaptureBatch() { lock(gate) {
      try {if(captureArchive!=null)captureArchive.Dispose();}finally{captureArchive=null;capturePayloadLease=false;try{if(captureProject!=null)captureProject.Dispose();}finally{captureProject=null;}}
    } }
    partial void DisposeAdditional() { EndCaptureBatch(); }
    void CaptureReady(bool payload) {
      VerifyArchive();Require(captureArchive!=null,"Capture publication/read lease is missing.");captureArchive.HistoryReady();
      if(payload){Require(capturePayloadLease&&captureProject!=null&&captureOwnerLock!=null,"Capture payload requires live checkout admission.");captureProject.Verify();}
    }
    public sealed class CaptureCatalogValue { public string[] Names;public string[] Stages;public string[] Locks;public int Entries;public long TotalBytes;public int Capacity=CaptureCapacity; }
    CaptureCatalogValue CaptureCatalogInternal() {
      HistoryReady();var names=new List<string>();var stages=new List<string>();var locks=new List<string>();long bytes=0;int entries=0;
      foreach(string path in System.IO.Directory.EnumerateFileSystemEntries(Path.Combine(RootPath,"vault"),"capture*")) {
        Require(++entries<=CaptureCapacity,"Capture catalog entry bound exceeded.");string name=Path.GetFileName(path);
        if(Regex.IsMatch(name,@"\Acapture-lock\.[a-f0-9]{64}\z")) {
          bool created;using(var handle=Child(directories["vault"],name,false,0x120080u,7,1,0x20,null,out created)){CheckCaptureLock(handle,name);}locks.Add(name);continue;
        }
        bool stage=CaptureStageName(name);if(!stage)CaptureName(name);
        using(var file=OpenFile("vault/"+name,false)){PrivateAnchor(file);var snapshot=file.Read();int size=Convert.FromBase64String(snapshot.ContentBase64).Length;Require(size<=CaptureObjectBytes,"Capture object bound exceeded.");bytes+=size;Require(bytes<=CaptureTotalBytes,"Capture byte bound exceeded.");}
        if(stage)stages.Add(name);else names.Add(name);
      }
      names.Sort(StringComparer.Ordinal);stages.Sort(StringComparer.Ordinal);locks.Sort(StringComparer.Ordinal);
      return new CaptureCatalogValue {Names=names.ToArray(),Stages=stages.ToArray(),Locks=locks.ToArray(),Entries=entries,TotalBytes=bytes};
    }
    public CaptureCatalogValue CaptureCatalog() {lock(gate){CaptureReady(false);return captureArchive.CaptureCatalogInternal();}}
    Snapshot CaptureReadInternal(string name) {
      HistoryReady();if(!CaptureStageName(name))CaptureName(name);
      using(var file=OpenFile("vault/"+name,true)){if(file==null)return null;PrivateAnchor(file);var value=file.Read();Require(Convert.FromBase64String(value.ContentBase64).Length<=CaptureObjectBytes,"Capture object bound exceeded.");return value;}
    }
    public Snapshot CaptureRead(string name) {lock(gate){CaptureReady(false);return captureArchive.CaptureReadInternal(name);}}
    public Snapshot CaptureBinding() {lock(gate){CaptureReady(false);return captureArchive.HistoryRead("history-binding.json");}}
    void CheckOwnedCaptureName(string name) {CaptureName(name);Require(captureKey!=null&&name.StartsWith("capture."+captureKey+".",StringComparison.Ordinal),"Capture object belongs to another owner.");}
    public Snapshot CaptureStage(string name,string contentBase64) {lock(gate){
      CaptureReady(true);CheckOwnedCaptureName(name);Require(!name.EndsWith(".terminal.json",StringComparison.Ordinal),"Terminal publication requires typed closure.");
      return captureArchive.CaptureStageInternal(captureKey,name,contentBase64);
    }}
    Snapshot CaptureStageInternal(string key,string name,string contentBase64) {
      var bytes=Convert.FromBase64String(contentBase64);Require(bytes.Length<=CaptureObjectBytes&&Convert.ToBase64String(bytes)==contentBase64,"Invalid capture payload.");
      string digest=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();string stage="capture-stage."+key+"."+digest+".json";
      var existing=CaptureReadInternal(stage);if(existing!=null){Require(existing.ContentBase64==contentBase64,"Partial capture stage preserved.");existing.Path="vault/"+stage;return existing;}
      var catalog=CaptureCatalogInternal();Require(catalog.Entries<CaptureCapacity&&catalog.TotalBytes+bytes.Length<=CaptureTotalBytes,"Capture capacity exhausted.");
      var result=CreateFile("vault/"+stage,bytes,InheritedFileSecurity(directories["vault"]),0x20);result.Path="vault/"+stage;return result;
    }
    public Snapshot CaptureCommit(string name,string digest,string staged) {lock(gate){
      CaptureReady(true);CheckOwnedCaptureName(name);Require(!name.EndsWith(".terminal.json",StringComparison.Ordinal),"Terminal publication requires typed closure.");
      return captureArchive.CaptureCommitInternal(captureKey,name,digest,staged);
    }}
    Snapshot CaptureCommitInternal(string key,string name,string digest,string staged) {
      Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z")&&staged=="vault/capture-stage."+key+"."+digest+".json","Capture stage identity differs.");
      var existing=CaptureReadInternal(name);if(existing!=null){Require(existing.Sha256==digest,"Immutable capture destination conflict.");return existing;}
      var expected=CaptureReadInternal(staged.Substring(6));Require(expected!=null&&expected.Sha256==digest,"Capture stage differs.");
      var moved=Move(staged,"vault/"+name,expected.Identity,expected.Sha256,expected.SecuritySha256,expected.Attributes);var after=CaptureReadInternal(name);
      Require(after!=null&&after.Identity==moved.Identity&&after.Sha256==digest,"Capture publication not confirmed.");return after;
    }
    static void CaptureJsonKeys(JsonElement value,string[] keys) {
      Require(value.ValueKind==JsonValueKind.Object,"Invalid capture record.");var expected=new HashSet<string>(keys,StringComparer.Ordinal);
      foreach(var field in value.EnumerateObject())Require(expected.Remove(field.Name),"Unexpected capture field.");Require(expected.Count==0,"Missing capture field.");
    }
    public Snapshot AppendCaptureClosure(string expectedHead,string captureId,string collector,string transport,string task,string[] gaps,string closedAt,string source,bool loss) {lock(gate){
      CaptureReady(false);Require(captureOwnerLock!=null,"Capture closure requires owner lock.");
      Require(Array.IndexOf(new[]{"closed","interrupted","storage-blocked","admission-lost"},collector)>=0&&Array.IndexOf(new[]{"closed","failed","unknown"},transport)>=0&&Array.IndexOf(new[]{"completed","failed","interrupted","unknown"},task)>=0&&Array.IndexOf(new[]{"owner","recovery"},source)>=0,"Invalid capture closure code.");
      Require(Regex.IsMatch(captureId??"",@"\A[a-z0-9][a-z0-9._-]{0,95}\z")&&Regex.IsMatch(closedAt??"",@"\A[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z\z"),"Invalid capture closure identity/time.");
      DateTimeOffset parsed;Require(DateTimeOffset.TryParse(closedAt,out parsed),"Invalid capture closure time.");
      var allowed=new HashSet<string>(new[]{"stream-content-omitted","unsupported-event-omitted","unsupported-item-content-omitted","in-progress-content-omitted","attachment-content-omitted","command-preview-only","tool-arguments-and-results-omitted","nested-turn-items-omitted","child-input-not-established","out-of-scope","scope-unresolved","oversized-item","uncommitted-tail-unknown","transport-failed","admission-lost","storage-blocked","duration-exceeded","queue-exceeded","user-interrupted","unsupported-server-request","request-acceptance-unknown","connection-initialization-omitted"},StringComparer.Ordinal);
      allowed.Add("late-foreign-scope");allowed.Add("conflicting-turn-completion");
      Require(gaps!=null&&gaps.Length<=allowed.Count,"Invalid capture gaps.");foreach(string gap in gaps)Require(allowed.Remove(gap),"Invalid or duplicate capture gap.");
      Require(source!="recovery"||(collector=="interrupted"&&transport=="unknown"&&task=="unknown"&&loss),"Recovery cannot assert task/transport completion.");
      var archive=captureArchive;var header=archive.CaptureReadInternal("capture."+captureKey+".header.json");Require(header!=null,"Capture header missing.");
      using(var json=JsonDocument.Parse(Convert.FromBase64String(header.ContentBase64)))Require(json.RootElement.GetProperty("captureId").GetString()==captureId,"Capture ID differs.");
      string head=null;long through=0;int ordinal=0;
      foreach(string name in archive.CaptureCatalogInternal().Names) {
        if(!name.StartsWith("capture."+captureKey+".commit.",StringComparison.Ordinal))continue;
        Require(name=="capture."+captureKey+".commit."+ordinal.ToString("D5")+".json","Capture commit chain gap.");
        var commit=archive.CaptureReadInternal(name);
        using(var json=JsonDocument.Parse(Convert.FromBase64String(commit.ContentBase64))){var value=json.RootElement;
          Require(value.GetProperty("captureId").GetString()==captureId&&value.GetProperty("headerSha256").GetString()==header.Sha256&&value.GetProperty("previousCommitSha256").GetString()==head&&value.GetProperty("ordinal").GetInt32()==ordinal,"Capture commit linkage differs.");
          through=value.GetProperty("throughSequence").GetInt64();Require(through>0&&through<=10000,"Capture range differs.");
        }
        head=commit.Sha256;ordinal++;
      }
      Require((String.IsNullOrEmpty(expectedHead)?null:expectedHead)==head,"Capture accepted head changed.");
      string terminalName="capture."+captureKey+".terminal.json";var retained=archive.CaptureReadInternal(terminalName);if(retained!=null)return retained;
      var body=new SortedDictionary<string,object>(StringComparer.Ordinal) { {"schemaVersion",2},{"recordType","history-capture-terminal"},{"captureId",captureId},{"headerSha256",header.Sha256},{"acceptedHeadSha256",head},{"throughSequence",through},{"collector",collector},{"transport",transport},{"task",task},{"gaps",gaps},{"lossAfterSequence",loss?(object)through:null},{"lossEndKnown",!loss},{"closedAt",closedAt},{"closureSource",source} };
      var options=new JsonSerializerOptions {Encoder=System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping};
      string encoded=Convert.ToBase64String(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(body,options)+"\n"));
      var stage=archive.CaptureStageInternal(captureKey,terminalName,encoded);return archive.CaptureCommitInternal(captureKey,terminalName,stage.Sha256,stage.Path);
    }}
  }
}

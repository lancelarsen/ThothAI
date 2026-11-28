using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Principal;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Thoth.Native {
  public sealed partial class RootLease {
    SafeFileHandle archiveLock;
    const int HistoryCapacity=1024;
    const int HistoryBytes=512*1024;

    // Archive retrieval deliberately does not open or validate the installation database.
    public DirectorySnapshot OpenArchiveVault() { lock(gate) {
      Verify(); Require(!directories.ContainsKey("vault"),"Vault already opened."); bool created;
      var handle=Child(directories[""],"vault",true,0x120089,ShareReadWrite,1,Directory,null,out created);
      Remember(handle); string full=Path.Combine(RootPath,"vault");
      directoryNames.Add(handle,full); CheckDirectory(handle,full); directories.Add("vault",handle);
      ValidateVault(handle,WindowsIdentity.GetCurrent().User.Value);
      return new DirectorySnapshot {Path=full,Identity=Identity(handle),Created=false};
    } }
    public void VerifyArchive() { lock(gate) {
      Verify(); Require(directories.ContainsKey("vault"),"Archive vault is not open.");
      ValidateVault(directories["vault"],WindowsIdentity.GetCurrent().User.Value);
    } }
    public void AcquireArchiveLock(bool allowCreate) { lock(gate) {
      VerifyArchive(); Require(guardProcess!=IntPtr.Zero&&archiveLock==null,"Archive requires one parent-guarded lock."); bool created;
      var security=InheritedFileSecurity(directories["vault"]);
      archiveLock=Child(directories["vault"],"history.lock",false,0x12019fu,0,allowCreate?3u:1u,0x20,allowCreate?security:null,out created);
      Remember(archiveLock);
      var info=Metadata(archiveLock);
      Require((info.Attributes & (Directory|Reparse))==0&&info.Links==1&&info.SizeHigh==0&&info.SizeLow==0,"Archive lock must be an empty ordinary single-link file.");
      CheckStreams(archiveLock);
      Require(FinalName(archiveLock)==Path.Combine(RootPath,@"vault\history.lock"),"Archive lock path is aliased.");
      PrivateAnchor(new FileLease(this,archiveLock,"vault/history.lock"));
    } }
    static void HistoryName(string name) {
      Require(Regex.IsMatch(name??"",@"\Ahistory(?:-binding\.json|\.[a-f0-9]{64}\.(?:manifest|[0-9]{4})\.json)\z"),"Invalid fixed archive filename.");
    }
    void HistoryReady() { VerifyArchive(); Require(archiveLock!=null&&!archiveLock.IsClosed,"Archive lock is not held."); }
    public sealed class HistoryCatalog { public string[] Names; public string[] RetainedStages; public int Capacity=HistoryCapacity; }
    public HistoryCatalog HistoryList() { lock(gate) {
      HistoryReady(); var names=new List<string>();var stages=new List<string>();int count=0;
      foreach(string path in System.IO.Directory.EnumerateFileSystemEntries(Path.Combine(RootPath,"vault"),"history*")) {
        Require(++count<=HistoryCapacity,"Archive retention capacity exceeded; explicit maintenance is required.");
        string name=Path.GetFileName(path); if(name=="history.lock")continue;
        bool stage=Regex.IsMatch(name,@"\Ahistory-stage\.[a-f0-9]{64}\.json\z");
        if(!stage)HistoryName(name);
        using(var file=OpenFile("vault/"+name,false)) {PrivateAnchor(file);var snapshot=file.Read();Require(Convert.FromBase64String(snapshot.ContentBase64).Length<=HistoryBytes,"Archive file exceeds 512 KiB.");}
        if(stage)stages.Add(name);else names.Add(name);
      }
      names.Sort(StringComparer.Ordinal);stages.Sort(StringComparer.Ordinal);
      return new HistoryCatalog {Names=names.ToArray(),RetainedStages=stages.ToArray()};
    } }
    public Snapshot HistoryRead(string name) { lock(gate) {
      HistoryReady();if(!Regex.IsMatch(name??"",@"\Ahistory-stage\.[a-f0-9]{64}\.json\z"))HistoryName(name);
      using(var file=OpenFile("vault/"+name,true)) {
        if(file==null)return null;PrivateAnchor(file);var value=file.Read();
        Require(Convert.FromBase64String(value.ContentBase64).Length<=HistoryBytes,"Archive file exceeds 512 KiB.");return value;
      }
    } }
    public Snapshot HistoryStage(string name,string contentBase64) { lock(gate) {
      HistoryReady();HistoryName(name);var bytes=Convert.FromBase64String(contentBase64);
      Require(Convert.ToBase64String(bytes)==contentBase64&&bytes.Length<=HistoryBytes,"Invalid or oversized archive payload.");
      string digest=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(bytes)).ToLowerInvariant();
      string staged="vault/history-stage."+digest+".json";
      using(var previous=OpenFile(staged,true)) {if(previous!=null){PrivateAnchor(previous);var retained=previous.Read();Require(retained.ContentBase64==contentBase64,"Unknown partial archive stage was preserved.");retained.Path=staged;return retained;}}
      var catalog=HistoryList();Require(catalog.Names.Length+catalog.RetainedStages.Length+1<HistoryCapacity,"Archive capacity is exhausted.");
      var result=CreateFile(staged,bytes,InheritedFileSecurity(directories["vault"]),0x20);result.Path=staged;return result;
    } }
    public Snapshot HistoryCommit(string name,string digest,string staged) { lock(gate) {
      HistoryReady();HistoryName(name);Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z")&&staged=="vault/history-stage."+digest+".json","Invalid archive publication stage.");
      var existing=HistoryRead(name);if(existing!=null){Require(existing.Sha256==digest,"Archive destination already binds different content.");return existing;}
      Snapshot expected;using(var file=OpenFile(staged,false)){PrivateAnchor(file);expected=file.Read();Require(expected.Sha256==digest,"Archive stage differs from expected bytes.");}
      var moved=Move(staged,"vault/"+name,expected.Identity,expected.Sha256,expected.SecuritySha256,expected.Attributes);var after=HistoryRead(name);
      Require(after!=null&&after.Identity==moved.Identity&&after.Sha256==digest,"Archive publication readback was not confirmed.");return after;
    } }
  }
}

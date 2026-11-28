using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Collections.Generic;
using System.ComponentModel;
using System.Security.Principal;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Thoth.Native {
 public sealed partial class RootLease {
  const int InvocationMaximum=8*1024*1024;
  bool invocationWrite;
  static byte[] InvocationHeader(string rootIdentity,string lockIdentity){return Encoding.UTF8.GetBytes("{\"schemaVersion\":1,\"recordType\":\"invocation-registry\",\"rootIdentity\":\""+rootIdentity+"\",\"lockIdentity\":\""+lockIdentity+"\"}\n");}
  static void InvocationId(string id){Require(Regex.IsMatch(id??"",@"\A[a-z][a-z0-9-]{0,63}\z")&&!Regex.IsMatch(id,@"\A(con|prn|aux|nul|com[1-9]|lpt[1-9])\z"),"Invalid invocation ID.");}
  static string InvocationName(string kind,string id){InvocationId(id);switch(kind){case "binding":return "binding-"+id+".json";case "registration-intent":return "binding-"+id+".intent.json";case "registration-started":return "binding-"+id+".started.json";case "registration-outcome":return "binding-"+id+".outcome.json";case "measurement":return "binding-"+id+".measurement.json";case "run-intent":return "run-"+id+".intent.json";case "run-started":return "run-"+id+".started.json";case "run-outcome":return "run-"+id+".outcome.json";default:throw new InvalidOperationException("Unsupported invocation record kind.");}}
  static byte[] InvocationDirectorySecurity(){string sid=WindowsIdentity.GetCurrent().User.Value;var descriptor=new RawSecurityDescriptor("O:"+sid+"G:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)");var bytes=new byte[descriptor.BinaryLength];descriptor.GetBinaryForm(bytes,0);return bytes;}
  public static RootLease InvocationOpen(string root,bool write,bool allowCreate){
   bool created=false;string createdIdentity=null;
   if(!System.IO.Directory.Exists(root)){
    Require(write&&allowCreate,"Registry is missing.");
    using(var parent=new RootLease(Path.GetDirectoryName(root))){parent.Verify();bool made;using(var handle=Child(parent.directories[""],Path.GetFileName(root),true,0x120089,ShareReadWrite,2,Directory,InvocationDirectorySecurity(),out made)){Require(made,"Registry create-only admission failed.");CheckDirectory(handle,root);ValidateVault(handle,WindowsIdentity.GetCurrent().User.Value);createdIdentity=Identity(handle);created=true;}}
   }
   var lease=new RootLease(root,createdIdentity);
   try{
    lease.invocationWrite=write;lease.InvocationVerify();
    if(created){var originalLock=lease.InvocationCreate("registry.lock",new byte[]{10});lease.InvocationCreate("registry.json",InvocationHeader(lease.RootIdentity,originalLock.Identity));}
    bool lockCreated;lease.checkoutLock=Child(lease.directories[""],"registry.lock",false,write?0x12019fu:0x120089u,write?ShareRead:ShareReadWrite,1,0,null,out lockCreated);Require(!lockCreated,"Existing registry lock is required.");
    var lockSnapshot=lease.InvocationReadHandle(lease.checkoutLock,"registry.lock");Require(lockSnapshot.ContentBase64==Convert.ToBase64String(new byte[]{10}),"Invalid registry lock.");
    var header=lease.InvocationRead("registry.json",false);Require(header.ContentBase64==Convert.ToBase64String(InvocationHeader(lease.RootIdentity,lockSnapshot.Identity)),"Unknown registry header or replaced root/lock.");
    lease.InvocationList();return lease;
   }catch{lease.Dispose();throw;}
  }
  public void InvocationVerify(){lock(gate){Verify();ValidateVault(directories[""],WindowsIdentity.GetCurrent().User.Value);}}
  Snapshot InvocationReadHandle(SafeFileHandle handle,string name){
   InvocationVerify();using(var wrapper=new FileLease(this,new SafeFileHandle(handle.DangerousGetHandle(),false),name)){PrivateAnchor(wrapper);}
   var before=Metadata(handle);var security=SecurityHash(Security(handle));Require(before.SizeHigh==0&&before.SizeLow<=InvocationMaximum&&before.Links==1&&(before.Attributes&~0xa0u)==0,"Unsupported registry file.");Require(FinalName(handle)==Path.Combine(RootPath,name),"Aliased registry leaf.");CheckStreams(handle);
   long position;Win32(SetFilePointerEx(handle,0,out position,0));var bytes=new byte[before.SizeLow];uint count;Win32(ReadFile(handle,bytes,(uint)bytes.Length,out count,IntPtr.Zero));Require(count==bytes.Length,"Incomplete registry read.");var after=Metadata(handle);
   Require(before.SizeHigh==after.SizeHigh&&before.SizeLow==after.SizeLow&&before.WriteHigh==after.WriteHigh&&before.WriteLow==after.WriteLow&&before.Attributes==after.Attributes&&after.Links==1&&security==SecurityHash(Security(handle)),"Registry leaf changed during read.");
   return new Snapshot{Path=name,Identity=Identity(handle),Sha256=Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(),ContentBase64=Convert.ToBase64String(bytes),SecuritySha256=security,Attributes=after.Attributes};
  }
  SafeFileHandle InvocationLeaf(string name){Segment(name);return OpenChild(directories[""],name,false,true);}
  Snapshot InvocationRead(string name,bool missing){try{using(var handle=InvocationLeaf(name))return InvocationReadHandle(handle,name);}catch(Win32Exception error) when(missing&&error.NativeErrorCode==2){InvocationVerify();return null;}}
  Snapshot InvocationCreate(string name,byte[] bytes){
   Require(invocationWrite&&bytes!=null&&bytes.Length<=InvocationMaximum,"Registry write is not admitted.");InvocationVerify();Segment(name);bool created;var security=InheritedFileSecurity(directories[""]);
   using(var handle=Child(directories[""],name,false,0x13019fu,ShareRead,2,0x20,security,out created)){
    Require(created,"Record already exists.");uint count;Win32(WriteFile(handle,bytes,(uint)bytes.Length,out count,IntPtr.Zero));Require(count==bytes.Length,"Incomplete registry write.");Win32(FlushFileBuffers(handle));return InvocationReadHandle(handle,name);
   }
  }
  public string[] InvocationList(){lock(gate){InvocationVerify();var names=new List<string>();long total=0;foreach(string full in System.IO.Directory.EnumerateFileSystemEntries(RootPath)){
   string name=Path.GetFileName(full);Require(names.Count<4096,"Registry capacity exceeded.");Require(name=="registry.json"||name=="registry.lock"||Regex.IsMatch(name,@"\A(binding-[a-z][a-z0-9-]{0,63}(\.(intent|started|outcome|measurement))?|run-[a-z][a-z0-9-]{0,63}\.(intent|started|outcome))\.json\z")||Regex.IsMatch(name,@"\Astage\.(binding|registration-intent|registration-started|registration-outcome|measurement|run-intent|run-started|run-outcome)\.[a-z][a-z0-9-]{0,63}\.[a-f0-9]{32}\.json\z"),"Unknown registry occupant.");
   if(name!="registry.lock"){var value=InvocationRead(name,false);total+=Convert.FromBase64String(value.ContentBase64).Length;Require(total<=512L*1024*1024,"Registry byte bound exceeded.");}names.Add(name);
  }names.Sort(StringComparer.Ordinal);return names.ToArray();}}
  public void InvocationReserve(int records,long bytes){lock(gate){Require(invocationWrite&&records>=0&&records<=32&&bytes>=0&&bytes<=32L*1024*1024,"Invalid registry reservation.");var names=InvocationList();long current=0;foreach(string name in names)if(name!="registry.lock")current+=Convert.FromBase64String(InvocationRead(name,false).ContentBase64).Length;Require(names.Length+records<=4096&&current+bytes<=512L*1024*1024,"Registry capacity is unavailable.");}}
  public Snapshot InvocationReadStage(string stage){lock(gate){Require(Regex.IsMatch(stage??"",@"\Astage\.(binding|registration-intent|registration-started|registration-outcome|measurement|run-intent|run-started|run-outcome)\.[a-z][a-z0-9-]{0,63}\.[a-f0-9]{32}\.json\z"),"Invalid stage name.");return InvocationRead(stage,false);}}
  public Snapshot InvocationReadRecord(string kind,string id){lock(gate){InvocationVerify();return InvocationRead(InvocationName(kind,id),true);}}
  public Snapshot InvocationStage(string kind,string id,string base64,string expectedHash){lock(gate){InvocationName(kind,id);Require(Regex.IsMatch(expectedHash??"",@"\A[a-f0-9]{64}\z"),"Invalid record hash.");var bytes=Convert.FromBase64String(base64);Require(Convert.ToBase64String(bytes)==base64&&Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()==expectedHash,"Record bytes differ.");InvocationReserve(1,bytes.Length);return InvocationCreate("stage."+kind+"."+id+"."+Guid.NewGuid().ToString("N")+".json",bytes);}}
  public Snapshot InvocationCommit(string kind,string id,string stage,string expectedHash,string expectedIdentity,string expectedSecurity,uint expectedAttributes){lock(gate){
   Require(invocationWrite,"Registry is read-only.");string destination=InvocationName(kind,id);Require(Regex.IsMatch(stage??"",@"\Astage\."+Regex.Escape(kind)+@"\."+Regex.Escape(id)+@"\.[a-f0-9]{32}\.json\z"),"Stage identity differs.");
   var existing=InvocationRead(destination,true);if(existing!=null){Require(existing.Sha256==expectedHash&&existing.Identity==expectedIdentity&&existing.SecuritySha256==expectedSecurity&&existing.Attributes==expectedAttributes,"Final record conflicts.");return existing;}
   using(var handle=InvocationLeaf(stage)){
    var before=InvocationReadHandle(handle,stage);Require(before.Sha256==expectedHash&&before.Identity==expectedIdentity&&before.SecuritySha256==expectedSecurity&&before.Attributes==expectedAttributes,"Stage observation differs.");
    byte[] name=Encoding.Unicode.GetBytes(destination);int size=Marshal.SizeOf<RenameInfo>()+name.Length;IntPtr buffer=Marshal.AllocHGlobal(size);
    try{for(int i=0;i<size;i++)Marshal.WriteByte(buffer,i,0);Marshal.WriteIntPtr(buffer,Marshal.OffsetOf<RenameInfo>("Root").ToInt32(),directories[""].DangerousGetHandle());Marshal.WriteInt32(buffer,Marshal.OffsetOf<RenameInfo>("Length").ToInt32(),name.Length);Marshal.Copy(name,0,IntPtr.Add(buffer,Marshal.OffsetOf<RenameInfo>("First").ToInt32()),name.Length);IoStatus io;Native(NtSetInformationFile(handle,out io,buffer,(uint)size,10));var after=InvocationReadHandle(handle,destination);Require(after.Identity==before.Identity&&after.Sha256==before.Sha256&&after.SecuritySha256==before.SecuritySha256&&after.Attributes==before.Attributes,"Published record differs.");return after;}finally{Marshal.FreeHGlobal(buffer);}
   }
  }}
 }
}

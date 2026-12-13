using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace Thoth.Native {
  // Candidate operation primitives, not a journal store or an installed updater.
  public sealed partial class RootLease : IDisposable {
    const uint Read = 0x80000000, Delete = 0x10000, ShareRead = 1, ShareReadWrite = 3;
    const uint OpenReparse = 0x200000, Backup = 0x2000000;
    const uint Reparse = 0x400, Directory = 0x10;
    const int MaximumBytes = 1024 * 1024;
    readonly object gate = new object();
    readonly List<SafeFileHandle> handles = new List<SafeFileHandle>();
    readonly Dictionary<string, SafeFileHandle> directories = new Dictionary<string, SafeFileHandle>(StringComparer.Ordinal);
    readonly Dictionary<SafeFileHandle, string> directoryNames = new Dictionary<SafeFileHandle, string>();
    readonly List<FileLease> files = new List<FileLease>();
    bool disposed;
    public string RootPath { get; private set; }
    public string RootIdentity { get; private set; }
    SafeFileHandle checkoutLock;
    IntPtr guardProcess;
    readonly List<IntPtr> guardHandles = new List<IntPtr>();

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFileW(string path, uint access, uint sharing, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder buffer, uint length, uint flags);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool GetVolumeInformationByHandleW(SafeFileHandle handle, IntPtr volume, uint volumeLength, out uint serial, out uint maximumComponent, out uint flags, StringBuilder filesystem, uint filesystemLength);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int kind, IntPtr buffer, uint length);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFilePointerEx(SafeFileHandle handle, long distance, out long position, uint method);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool ReadFile(SafeFileHandle handle, byte[] bytes, uint length, out uint count, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool WriteFile(SafeFileHandle handle, byte[] bytes, uint length, out uint count, IntPtr overlapped);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool FlushFileBuffers(SafeFileHandle handle);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,IntPtr buffer,uint length);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr buffer, int length, out int returned);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern uint GetSecurityInfo(SafeFileHandle handle, int objectType, uint information, out IntPtr owner, out IntPtr group, out IntPtr dacl, out IntPtr sacl, out IntPtr descriptor);
    [DllImport("advapi32.dll")]
    static extern uint GetSecurityDescriptorLength(IntPtr descriptor);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool CreatePrivateObjectSecurityEx(IntPtr parent, IntPtr creator, out IntPtr descriptor, IntPtr objectType, bool directory, uint inheritance, IntPtr token, ref GenericMapping mapping);
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool DestroyPrivateObjectSecurity(ref IntPtr descriptor);
    [DllImport("ntdll.dll")]
    static extern int NtCreateFile(out SafeFileHandle handle, uint access, ref ObjectAttributes attributes, out IoStatus status, IntPtr allocation, uint fileAttributes, uint sharing, uint disposition, uint options, IntPtr ea, uint eaLength);
    [DllImport("ntdll.dll")]
    static extern int NtSetInformationFile(SafeFileHandle handle, out IoStatus status, IntPtr info, uint length, int infoClass);
    [DllImport("ntdll.dll")]
    static extern uint RtlNtStatusToDosError(int status);
    [StructLayout(LayoutKind.Sequential)]
    struct UnicodeString { public ushort Length, MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct ObjectAttributes { public int Length; public IntPtr RootDirectory, ObjectName; public uint Attributes; public IntPtr SecurityDescriptor, SecurityQualityOfService; }
    [StructLayout(LayoutKind.Sequential)]
    struct IoStatus { public IntPtr Status; public UIntPtr Information; }
    [StructLayout(LayoutKind.Sequential)]
    struct Info { public uint Attributes, CreateLow, CreateHigh, AccessLow, AccessHigh, WriteLow, WriteHigh, Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct RenameInfo { public uint Flags; public IntPtr Root; public uint Length; public char First; }
    [StructLayout(LayoutKind.Sequential)]
    struct GenericMapping { public uint Read, Write, Execute, All; }

    public sealed class Snapshot {
      public string Path { get; set; }
      public string Identity { get; set; }
      public string Sha256 { get; set; }
      public string ContentBase64 { get; set; }
      public string SecuritySha256 { get; set; }
      public uint Attributes { get; set; }
    }

    public sealed class DirectorySnapshot {
      public string Path { get; set; }
      public string Identity { get; set; }
      public bool Created { get; set; }
    }

    public enum LeafPresence { Absent, Present, Unknown }
    public enum RemovalOutcome { AlreadyAbsent, Removed, Unconfirmed }
    public sealed class RemovalObservation {
      public string Identity { get; set; }
      public string Sha256 { get; set; }
      public string SecuritySha256 { get; set; }
      public uint Attributes { get; set; }
    }
    public sealed class RemovalReceipt {
      public string Path { get; set; }
      public string RootIdentity { get; set; }
      public RemovalObservation Before { get; set; }
      public bool DispositionAccepted { get; set; }
      public LeafPresence After { get; set; }
      public RemovalOutcome Outcome { get; set; }
      public int? ObservationErrorCode { get; set; }
    }

    static void Require(bool valid, string message) { if (!valid) throw new InvalidOperationException(message); }
    static void Win32(bool valid) { if (!valid) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static void Native(int status) { if (status < 0) throw new Win32Exception((int)RtlNtStatusToDosError(status), "Native operation failed: 0x" + unchecked((uint)status).ToString("X8")); }
    static Info Metadata(SafeFileHandle handle) { Info info; Win32(GetFileInformationByHandle(handle, out info)); return info; }
    static string FinalName(SafeFileHandle handle) {
      var buffer = new StringBuilder(32768);
      uint count = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 0);
      Win32(count != 0); Require(count < buffer.Capacity, "Native path exceeds the supported bound.");
      string value = buffer.ToString();
      Require(value.StartsWith(@"\\?\", StringComparison.Ordinal), "Expected a local DOS volume path.");
      return value.Substring(4);
    }
    static string Identity(SafeFileHandle handle) {
      IntPtr buffer = Marshal.AllocHGlobal(24);
      try {
        Win32(GetFileInformationByHandleEx(handle, 18, buffer, 24)); // FileIdInfo: volume + 128-bit file ID.
        byte[] bytes = new byte[24]; Marshal.Copy(buffer, bytes, 0, bytes.Length);
        return "windows:" + Convert.ToHexString(bytes).ToLowerInvariant();
      } finally { Marshal.FreeHGlobal(buffer); }
    }
    static void Segment(string value) {
      Require(!String.IsNullOrEmpty(value) && value.Length <= 255 && value != "." && value != ".."
        && !Regex.IsMatch(value, @"[\x00-\x1f\x7f-\x9f<>:""/\\|?*]") && !value.EndsWith(".") && !value.EndsWith(" ")
        && !Regex.IsMatch(value, @"^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])($|\.)", RegexOptions.IgnoreCase), "Invalid native path component.");
    }
    static string[] Relative(string path) {
      Require(!String.IsNullOrEmpty(path) && path.Length <= 4096, "Expected a bounded relative path.");
      string[] parts = path.Split('/'); foreach (string part in parts) Segment(part); return parts;
    }
    static void CheckDirectory(SafeFileHandle handle, string expectedName) {
      var info = Metadata(handle);
      Require((info.Attributes & Directory) != 0 && (info.Attributes & Reparse) == 0, "Directory is a reparse point or not a directory.");
      Require(String.Equals(FinalName(handle), expectedName, StringComparison.Ordinal), "Directory spelling or location changed.");
      IntPtr buffer = Marshal.AllocHGlobal(4);
      try {
        Win32(GetFileInformationByHandleEx(handle, 23, buffer, 4)); // FileCaseSensitiveInfo.
        Require(Marshal.ReadInt32(buffer) == 0, "Case-sensitive directories are not supported by this candidate.");
      } finally { Marshal.FreeHGlobal(buffer); }
    }
    static byte[] Security(SafeFileHandle handle) {
      IntPtr owner,group,dacl,sacl,descriptor;
      // LABEL_SECURITY_INFORMATION is readable with READ_CONTROL. Full audit SACLs
      // require a separate privilege and are outside this internal pilot's support.
      uint error=GetSecurityInfo(handle,1,0x17,out owner,out group,out dacl,out sacl,out descriptor);
      if (error!=0) throw new Win32Exception((int)error);
      try {
        uint length=GetSecurityDescriptorLength(descriptor); Require(length<=65536,"Security descriptor exceeds the supported bound."); var bytes=new byte[length]; Marshal.Copy(descriptor,bytes,0,bytes.Length);
        var parsed=new RawSecurityDescriptor(bytes,0); Require(parsed.SystemAcl==null || parsed.SystemAcl.Count==0,"Explicit mandatory integrity labels are unsupported."); return bytes;
      }
      finally { LocalFree(descriptor); }
    }
    static string SecurityHash(byte[] bytes) {
      var descriptor=new RawSecurityDescriptor(bytes,0);
      Require(descriptor.Owner!=null && descriptor.Group!=null && descriptor.DiscretionaryAcl!=null,"Missing owner, group, or discretionary ACL is unsupported.");
      // Auto-inheritance bookkeeping is not an access rule; protection and the exact ACE sequence are.
      var canonical=new RawSecurityDescriptor(ControlFlags.DiscretionaryAclPresent | (descriptor.ControlFlags & ControlFlags.DiscretionaryAclProtected),descriptor.Owner,descriptor.Group,null,descriptor.DiscretionaryAcl);
      var normalized=new byte[canonical.BinaryLength]; canonical.GetBinaryForm(normalized,0);
      return Convert.ToHexString(SHA256.HashData(normalized)).ToLowerInvariant();
    }
    static byte[] InheritedFileSecurity(SafeFileHandle parent) {
      byte[] bytes=Security(parent); IntPtr memory=Marshal.AllocHGlobal(bytes.Length), token=IntPtr.Zero, result=IntPtr.Zero;
      try {
        Marshal.Copy(bytes,0,memory,bytes.Length); Win32(OpenProcessToken(GetCurrentProcess(),8,out token));
        var mapping=new GenericMapping { Read=0x120089, Write=0x120116, Execute=0x1200a0, All=0x1f01ff };
        Win32(CreatePrivateObjectSecurityEx(memory,IntPtr.Zero,out result,IntPtr.Zero,false,1,token,ref mapping)); // SEF_DACL_AUTO_INHERIT marks inherited ACEs accurately.
        uint length=GetSecurityDescriptorLength(result); Require(length<=65536,"Inherited security exceeds the supported bound.");
        var inherited=new byte[length]; Marshal.Copy(result,inherited,0,inherited.Length); return inherited;
      } finally { if(result!=IntPtr.Zero) DestroyPrivateObjectSecurity(ref result); if(token!=IntPtr.Zero) CloseHandle(token); Marshal.FreeHGlobal(memory); }
    }
    void Guard(SafeFileHandle handle) {
      if(guardProcess==IntPtr.Zero) return;
      IntPtr duplicate; Win32(DuplicateHandle(GetCurrentProcess(),handle.DangerousGetHandle(),guardProcess,out duplicate,0,false,2)); guardHandles.Add(duplicate);
    }
    void Remember(SafeFileHandle handle) { handles.Add(handle); Guard(handle); }
    public void AttachParentGuard(uint parentPid) {
      lock(gate) {
        Verify(); Require(guardProcess==IntPtr.Zero,"Parent guard already attached.");
        IntPtr info=Marshal.AllocHGlobal(IntPtr.Size*6);
        try { int returned; Native(NtQueryInformationProcess(GetCurrentProcess(),0,info,IntPtr.Size*6,out returned)); Require(Marshal.ReadIntPtr(info,IntPtr.Size*5).ToInt64()==parentPid,"Guard must belong to the actual bridge parent."); }
        finally { Marshal.FreeHGlobal(info); }
        guardProcess=OpenProcess(0x100040,false,parentPid); Win32(guardProcess!=IntPtr.Zero);
        Require(WaitForSingleObject(guardProcess,0)==258,"Bridge parent has already exited.");
        foreach(var handle in handles) Guard(handle);
        if(checkoutLock!=null) Guard(checkoutLock);
      }
    }
    const string LocalIgnore=".thoth/local/.gitignore";
    void ProtectLocalFiles() {
      // Use the same no-follow, create-only operations as other checkout controls.
      // A competing creator or an interrupted write must not be silently overwritten.
      byte[] rule=Encoding.ASCII.GetBytes("*\n");
      var current=Inspect(LocalIgnore) ?? CreateFile(LocalIgnore,rule,null,0x20);
      Require(current.ContentBase64==Convert.ToBase64String(rule),
        "Conflicting .thoth/local/.gitignore. Preserve the file and review local Git exclusions before initialization.");
    }
    public void AcquireCheckoutLock(uint parentPid) { AcquireCheckoutLock(parentPid,true); }
    public void AcquireCheckoutLock(uint parentPid, bool allowCreate) {
      lock(gate) {
        Require(checkoutLock==null,"Checkout lock already acquired.");
        if(allowCreate) {
          EnsureDirectory(".thoth/local");
          ProtectLocalFiles();
        } else PinDirectory(".thoth/local");
        var parts=Relative(".thoth/local/workspace.lock"); bool created;
        checkoutLock=Child(Parent(parts),parts[parts.Length-1],false,0x12019fu,0,allowCreate?3u:1u,0,null,out created);
        var info=Metadata(checkoutLock);
        Require((info.Attributes & (Directory|Reparse))==0 && info.Links==1,"Lock is not an ordinary single-link file."); CheckStreams(checkoutLock);
        Require(FinalName(checkoutLock)==Path.Combine(RootPath,@".thoth\local\workspace.lock"),"Lock path is aliased.");
        AttachParentGuard(parentPid);
      }
    }
    static SafeFileHandle OpenChild(SafeFileHandle parent, string leaf, bool directory, bool movable) {
      bool created;
      return Child(parent,leaf,directory,0x120089u | (movable ? Delete : 0),directory ? ShareReadWrite : ShareRead,1,0,null,out created);
    }
    static SafeFileHandle Child(SafeFileHandle parent, string leaf, bool directory, uint access, uint sharing, uint disposition, uint fileAttributes, byte[] security, out bool created) {
      Segment(leaf);
      IntPtr text = Marshal.StringToHGlobalUni(leaf), name = Marshal.AllocHGlobal(Marshal.SizeOf<UnicodeString>());
      IntPtr descriptor=IntPtr.Zero;
      SafeFileHandle handle = null;
      try {
        if (security != null) { descriptor=Marshal.AllocHGlobal(security.Length); Marshal.Copy(security,0,descriptor,security.Length); }
        var unicode = new UnicodeString { Length=(ushort)(leaf.Length * 2), MaximumLength=(ushort)(leaf.Length * 2 + 2), Buffer=text };
        Marshal.StructureToPtr(unicode, name, false);
        var attributes = new ObjectAttributes { Length=Marshal.SizeOf<ObjectAttributes>(), RootDirectory=parent.DangerousGetHandle(), ObjectName=name, Attributes=0x1040, SecurityDescriptor=descriptor }; // DONT_REPARSE | CASE_INSENSITIVE.
        IoStatus io;
        int status = NtCreateFile(out handle, access, ref attributes, out io, IntPtr.Zero, fileAttributes,
          sharing, disposition, OpenReparse | 0x20u | (directory ? 1u : 0x40u), IntPtr.Zero, 0);
        Native(status); created=io.Information.ToUInt64()==2; return handle;
      } catch { if (handle != null) handle.Dispose(); throw; }
      finally { Marshal.FreeHGlobal(descriptor); Marshal.FreeHGlobal(name); Marshal.FreeHGlobal(text); }
    }

    public RootLease(string canonicalRoot) : this(canonicalRoot, null) {}
    public RootLease(string canonicalRoot, string expectedRootIdentity) {
      Require(RuntimeInformation.IsOSPlatform(OSPlatform.Windows), "Windows is required.");
      Require(canonicalRoot != null && Regex.IsMatch(canonicalRoot, @"^[A-Z]:\\") && canonicalRoot.Length > 3
        && canonicalRoot.Length <= 4096 && !canonicalRoot.EndsWith("\\"), "Expected a canonical local drive directory, not a volume root or UNC path.");
      string[] parts = canonicalRoot.Substring(3).Split('\\'); foreach (string part in parts) Segment(part);
      RootPath = canonicalRoot;
      try {
        string currentName = canonicalRoot.Substring(0, 3);
        var current = CreateFileW(currentName, Read, ShareReadWrite, IntPtr.Zero, 3, Backup | OpenReparse, IntPtr.Zero);
        if (current.IsInvalid) { int error=Marshal.GetLastWin32Error(); current.Dispose(); throw new Win32Exception(error); }
        Remember(current); directoryNames.Add(current, currentName); CheckDirectory(current, currentName);
        uint serial, maximum, flags; var filesystem = new StringBuilder(32);
        Win32(GetVolumeInformationByHandleW(current, IntPtr.Zero, 0, out serial, out maximum, out flags, filesystem, 32));
        Require(filesystem.ToString() == "NTFS", "Only local NTFS has candidate support.");
        foreach (string part in parts) {
          current = OpenChild(current, part, true, false); Remember(current);
          currentName = Path.Combine(currentName, part); directoryNames.Add(current, currentName); CheckDirectory(current, currentName);
        }
        directories.Add("", current); RootIdentity = Identity(current);
        Require(expectedRootIdentity == null || RootIdentity == expectedRootIdentity, "Root object identity does not match the expected checkout.");
      } catch { Dispose(); throw; }
    }
    void CheckAlive() { if (disposed) throw new ObjectDisposedException("RootLease"); }
    public void Verify() {
      lock (gate) {
      CheckAlive(); foreach (var entry in directoryNames) CheckDirectory(entry.Key, entry.Value);
      Require(Identity(directories[""]) == RootIdentity, "Root identity changed.");
      }
    }
    SafeFileHandle Parent(string[] parts, bool allowMissing = false) {
      Verify(); string relative="", full=RootPath; var current=directories[""];
      for (int index=0; index < parts.Length-1; index++) {
        relative = relative.Length == 0 ? parts[index] : relative + "/" + parts[index]; full=Path.Combine(full,parts[index]);
        SafeFileHandle next;
        if (!directories.TryGetValue(relative, out next)) {
          try { next=OpenChild(current,parts[index],true,false); }
          catch (Win32Exception error) when (allowMissing && error.NativeErrorCode == 2) { Verify(); return null; }
          Remember(next);
          directoryNames.Add(next,full); CheckDirectory(next,full); directories.Add(relative,next);
        }
        current=next;
      }
      Verify(); return current;
    }
    public void PinDirectory(string relative) { lock (gate) { var parts=Relative(relative + "/probe"); Parent(parts); } }
    public DirectorySnapshot EnsureDirectory(string relative) {
      lock(gate) {
        Verify(); string[] parts=Relative(relative); var current=directories[""]; string path="",full=RootPath; bool created=false;
        foreach(string part in parts) {
          path=path.Length==0?part:path+"/"+part; full=Path.Combine(full,part); SafeFileHandle next;
          if(!directories.TryGetValue(path,out next)) {
            next=Child(current,part,true,0x120089,ShareReadWrite,3,Directory,null,out created); Remember(next); directoryNames.Add(next,full); CheckDirectory(next,full); directories.Add(path,next);
          } else created=false;
          current=next;
        }
        Verify(); return new DirectorySnapshot { Path=full,Identity=Identity(current),Created=created };
      }
    }
    public DirectorySnapshot PrivateVault(bool allowCreate) { return PrivateVault(allowCreate,false); }
    public DirectorySnapshot PrivateVault(bool allowCreate, bool requireDatabase) {
      lock(gate) {
        Verify(); Require(!directories.ContainsKey("vault"),"Vault already opened.");
        Require(!allowCreate || !requireDatabase,"Existing database policy cannot create a vault.");
        string sid=WindowsIdentity.GetCurrent().User.Value;
        var required=new RawSecurityDescriptor("O:"+sid+"G:"+sid+"D:P(A;OICI;FA;;;"+sid+")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)");
        var bytes=new byte[required.BinaryLength]; required.GetBinaryForm(bytes,0); bool created;
        var handle=Child(directories[""],"vault",true,0x120089,ShareReadWrite,allowCreate?3u:1u,Directory,bytes,out created);
        Remember(handle); string full=Path.Combine(RootPath,"vault"); directoryNames.Add(handle,full); CheckDirectory(handle,full); directories.Add("vault",handle);
        ValidateVault(handle,sid);
        if(requireDatabase) {
          // Keep the existing database object in place until SQLite closes. Read
          // and write sharing preserve normal SQLite access; omitting delete
          // sharing prevents a missing-file race from becoming a new database.
          bool databaseCreated;
          var database=Child(handle,"state.sqlite3",false,0x120089,ShareReadWrite,1,0,null,out databaseCreated);
          Remember(database);
        }
        ValidateStoreFiles(handle,full,sid); return new DirectorySnapshot { Path=full,Identity=Identity(handle),Created=created };
      }
    }
    static void ValidateVault(SafeFileHandle handle,string sid) {
      var descriptor=new RawSecurityDescriptor(Security(handle),0); var acl=descriptor.DiscretionaryAcl;
      Require(descriptor.Owner!=null && descriptor.Owner.Value==sid && (descriptor.ControlFlags & ControlFlags.DiscretionaryAclProtected)!=0 && acl!=null && acl.Count==3,"Vault must have the current owner and a protected private DACL.");
      var expected=new HashSet<string>(StringComparer.Ordinal) { sid,"S-1-5-18","S-1-5-32-544" };
      foreach(GenericAce entry in acl) {
        var ace=entry as CommonAce;
        Require(ace!=null && !ace.IsCallback && ace.AceQualifier==AceQualifier.AccessAllowed && ace.AceFlags==(AceFlags.ObjectInherit|AceFlags.ContainerInherit) && ace.AccessMask==0x1f01ff && expected.Remove(ace.SecurityIdentifier.Value),"Vault has unsupported access rules.");
      }
      Require(expected.Count==0,"Vault access rules are incomplete.");
    }
    static void ValidateStoreFiles(SafeFileHandle vault,string full,string sid) {
      foreach(string name in new [] { "state.sqlite3","state.sqlite3-journal","state.sqlite3-wal","state.sqlite3-shm" }) {
        SafeFileHandle handle; bool created;
        try { handle=Child(vault,name,false,0x120089,7,1,0,null,out created); }
        catch(Win32Exception error) when(error.NativeErrorCode==2) { continue; }
        using(handle) {
          var info=Metadata(handle); Require((info.Attributes & (Directory|Reparse|0x200u|0x800u|0x4000u))==0 && info.Links==1 && FinalName(handle)==Path.Combine(full,name),"Database or sidecar is not an ordinary unaliased file."); CheckStreams(handle);
          var descriptor=new RawSecurityDescriptor(Security(handle),0); var acl=descriptor.DiscretionaryAcl;
          Require(descriptor.Owner!=null && descriptor.Owner.Value==sid && acl!=null && acl.Count==3,"Database and sidecar files must remain privately owned.");
          var expected=new HashSet<string>(StringComparer.Ordinal) { sid,"S-1-5-18","S-1-5-32-544" };
          foreach(GenericAce entry in acl) {
            var ace=entry as CommonAce;
            Require(ace!=null && !ace.IsCallback && ace.AceQualifier==AceQualifier.AccessAllowed && (ace.AceFlags & ~(AceFlags.Inherited|AceFlags.ObjectInherit|AceFlags.ContainerInherit))==0 && ace.AccessMask==0x1f01ff && expected.Remove(ace.SecurityIdentifier.Value),"Database or sidecar grants unsupported access.");
          }
          Require(expected.Count==0,"Database access rules are incomplete.");
        }
      }
    }
    public void VerifyPrivateVault() { lock(gate) { Verify(); Require(directories.ContainsKey("vault"),"Vault is not open."); string sid=WindowsIdentity.GetCurrent().User.Value; ValidateVault(directories["vault"],sid); ValidateStoreFiles(directories["vault"],Path.Combine(RootPath,"vault"),sid); } }
    static void AnchorKey(string key) { Require(Regex.IsMatch(key??"",@"\A(op|intent|result|baseline)\.[a-z0-9][a-z0-9._-]{0,150}\z"),"Invalid index anchor key."); }
    void PrivateAnchor(FileLease file) {
      var descriptor=new RawSecurityDescriptor(Security(file.handle),0); var acl=descriptor.DiscretionaryAcl; string sid=WindowsIdentity.GetCurrent().User.Value;
      Require(descriptor.Owner!=null && descriptor.Owner.Value==sid && acl!=null && acl.Count==3,"Index anchor must remain privately owned.");
      var expected=new HashSet<string>(StringComparer.Ordinal) {sid,"S-1-5-18","S-1-5-32-544"};
      foreach(GenericAce entry in acl) { var ace=entry as CommonAce; Require(ace!=null && !ace.IsCallback && ace.AceQualifier==AceQualifier.AccessAllowed && (ace.AceFlags & ~AceFlags.Inherited)==0 && ace.AccessMask==0x1f01ff && expected.Remove(ace.SecurityIdentifier.Value),"Unsupported index anchor access rule."); }
      Require(expected.Count==0,"Incomplete index anchor access rules.");
    }
    public sealed class AnchorCatalog { public string[] Keys; public string[] RetainedStages; public int Capacity=4096; }
    public AnchorCatalog IndexAnchorList() { lock(gate) {
      VerifyPrivateVault(); var keys=new List<string>(); var stages=new List<string>(); int count=0;
      foreach(var path in System.IO.Directory.EnumerateFileSystemEntries(Path.Combine(RootPath,"vault"),"learning-indexes*")) {
        Require(++count<=4096,"Index anchor retention limit reached; explicit review is required."); string name=Path.GetFileName(path);
        using(var file=OpenFile("vault/"+name,false)) { PrivateAnchor(file); file.Read(); }
        if(name.StartsWith("learning-indexes.",StringComparison.Ordinal) && name.EndsWith(".json",StringComparison.Ordinal)) { string key=name.Substring(17,name.Length-22); AnchorKey(key); keys.Add(key); }
        else { Require(Regex.IsMatch(name,@"\Alearning-indexes-stage\.[a-f0-9]{32}\.json\z"),"Unexpected private index anchor occupant."); stages.Add("vault/"+name); }
      }
      keys.Sort(StringComparer.Ordinal); stages.Sort(StringComparer.Ordinal); return new AnchorCatalog { Keys=keys.ToArray(),RetainedStages=stages.ToArray() };
    } }
    public Snapshot IndexAnchorRead(string key) { lock(gate) {
      AnchorKey(key); VerifyPrivateVault(); using(var file=OpenFile("vault/learning-indexes."+key+".json",true)) {
        if(file==null)return null; PrivateAnchor(file); var result=file.Read(); var bytes=Convert.FromBase64String(result.ContentBase64);
        Require(Regex.IsMatch(Encoding.UTF8.GetString(bytes),"\\A\\{\"digest\":\"[a-f0-9]{64}\",\"schemaVersion\":1\\}\\n\\z"),"Malformed private index anchor."); return result;
      }
    } }
    public Snapshot IndexAnchorStage(string key,string digest) { lock(gate) {
      AnchorKey(key); Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z"),"Index anchor accepts only a SHA-256 digest."); VerifyPrivateVault(); var catalog=IndexAnchorList();
      var bytes=Encoding.UTF8.GetBytes("{\"digest\":\""+digest+"\",\"schemaVersion\":1}\n");
      foreach(string path in catalog.RetainedStages) { using(var file=OpenFile(path,false)) { PrivateAnchor(file); var retained=file.Read(); if(retained.ContentBase64==Convert.ToBase64String(bytes)) { retained.Path=path; return retained; } } }
      Require(catalog.Keys.Length+catalog.RetainedStages.Length<4096,"Index anchor capacity is exhausted; no new anchor can be staged.");
      string staged="vault/learning-indexes-stage."+Guid.NewGuid().ToString("N")+".json";
      var result=CreateFile(staged,bytes,InheritedFileSecurity(directories["vault"]),0x20); result.Path=staged; return result;
    } }
    public Snapshot IndexAnchorCommit(string key,string digest,string staged) { lock(gate) {
      AnchorKey(key); Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z") && Regex.IsMatch(staged??"",@"\Avault/learning-indexes-stage\.[a-f0-9]{32}\.json\z"),"Invalid digest or private anchor stage."); VerifyPrivateVault();
      var bytes=Encoding.UTF8.GetBytes("{\"digest\":\""+digest+"\",\"schemaVersion\":1}\n"); var existing=IndexAnchorRead(key);
      if(existing!=null) { Require(existing.ContentBase64==Convert.ToBase64String(bytes),"Index anchor already binds a different digest."); return existing; }
      string target="vault/learning-indexes."+key+".json"; Snapshot snapshot;
      using(var file=OpenFile(staged,false)) { PrivateAnchor(file); snapshot=file.Read(); Require(snapshot.ContentBase64==Convert.ToBase64String(bytes),"Private staged anchor differs from expected digest."); }
      var published=Move(staged,target,snapshot.Identity,snapshot.Sha256,snapshot.SecuritySha256,snapshot.Attributes);
      var after=IndexAnchorRead(key); Require(after!=null && after.Identity==published.Identity && after.Sha256==published.Sha256,"Index anchor publication was not confirmed."); return after;
    } }
    static void RemovalAnchorKey(string key) {
      if(key=="capability.core-proposals-v1") return;
      Require(Regex.IsMatch(key??"",@"\A(?:(?:review|fence|checkpoint|snapshot|complete)\.[a-z0-9][a-z0-9._-]{0,95}|(?:item|result)\.[a-z0-9][a-z0-9._-]{0,95}\.[a-f0-9]{64})\z"),"Invalid removal anchor key.");
    }
    static void RemovalAnchorDigest(string key,string digest) {
      if(key!="capability.core-proposals-v1") return;
      var descriptor=Encoding.UTF8.GetBytes("{\"capability\":\"core-proposals-v1\",\"recordType\":\"learning-copy-capability\",\"removalItem\":2,\"removalReview\":2,\"schemaVersion\":1}");
      using(var algorithm=SHA256.Create()) {
        string expected=BitConverter.ToString(algorithm.ComputeHash(descriptor)).Replace("-","").ToLowerInvariant();
        Require(digest==expected,"Unsupported learning-copy capability descriptor.");
      }
    }
    public AnchorCatalog RemovalAnchorList() { lock(gate) {
      VerifyPrivateVault(); var keys=new List<string>(); var stages=new List<string>(); int count=0;
      foreach(var path in System.IO.Directory.EnumerateFileSystemEntries(Path.Combine(RootPath,"vault"),"learning-removals*")) {
        Require(++count<=4096,"Removal anchor retention limit reached."); string name=Path.GetFileName(path);
        using(var file=OpenFile("vault/"+name,false)) { PrivateAnchor(file); file.Read(); }
        if(name.StartsWith("learning-removals.",StringComparison.Ordinal) && name.EndsWith(".json",StringComparison.Ordinal)) {
          string key=name.Substring(18,name.Length-23); RemovalAnchorKey(key); RemovalAnchorRead(key); keys.Add(key);
        } else { Require(Regex.IsMatch(name,@"\Alearning-removals-stage\.[a-f0-9]{32}\.json\z"),"Unexpected private removal anchor occupant."); stages.Add("vault/"+name); }
      }
      keys.Sort(StringComparer.Ordinal); stages.Sort(StringComparer.Ordinal); return new AnchorCatalog { Keys=keys.ToArray(),RetainedStages=stages.ToArray() };
    } }
    public Snapshot RemovalAnchorRead(string key) { lock(gate) {
      RemovalAnchorKey(key); VerifyPrivateVault(); using(var file=OpenFile("vault/learning-removals."+key+".json",true)) {
        if(file==null)return null; PrivateAnchor(file); var result=file.Read();
        string envelope=Encoding.UTF8.GetString(Convert.FromBase64String(result.ContentBase64));
        Require(Regex.IsMatch(envelope,"\\A\\{\"digest\":\"[a-f0-9]{64}\",\"schemaVersion\":1\\}\\n\\z"),"Malformed private removal anchor.");
        RemovalAnchorDigest(key,envelope.Substring(11,64)); return result;
      }
    } }
    public Snapshot RemovalAnchorStage(string key,string digest) { lock(gate) {
      RemovalAnchorDigest(key,digest);
      RemovalAnchorKey(key); Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z"),"Removal anchor requires a SHA-256 digest."); var catalog=RemovalAnchorList();
      var bytes=Encoding.UTF8.GetBytes("{\"digest\":\""+digest+"\",\"schemaVersion\":1}\n");
      foreach(string path in catalog.RetainedStages) { using(var file=OpenFile(path,false)) { PrivateAnchor(file); var retained=file.Read(); if(retained.ContentBase64==Convert.ToBase64String(bytes)) { retained.Path=path; return retained; } } }
      Require(catalog.Keys.Length+catalog.RetainedStages.Length<4096,"Removal anchor capacity is exhausted.");
      string staged="vault/learning-removals-stage."+Guid.NewGuid().ToString("N")+".json";
      var result=CreateFile(staged,bytes,InheritedFileSecurity(directories["vault"]),0x20); result.Path=staged; return result;
    } }
    public Snapshot RemovalAnchorCommit(string key,string digest,string staged) { lock(gate) {
      RemovalAnchorDigest(key,digest);
      RemovalAnchorKey(key); Require(Regex.IsMatch(digest??"",@"\A[a-f0-9]{64}\z") && Regex.IsMatch(staged??"",@"\Avault/learning-removals-stage\.[a-f0-9]{32}\.json\z"),"Invalid removal anchor commit."); VerifyPrivateVault();
      var bytes=Encoding.UTF8.GetBytes("{\"digest\":\""+digest+"\",\"schemaVersion\":1}\n"); var existing=RemovalAnchorRead(key);
      if(existing!=null) { Require(existing.ContentBase64==Convert.ToBase64String(bytes),"Removal anchor already binds a different digest."); return existing; }
      Snapshot snapshot; using(var file=OpenFile(staged,false)) { PrivateAnchor(file); snapshot=file.Read(); Require(snapshot.ContentBase64==Convert.ToBase64String(bytes),"Removal stage differs from its expected digest."); }
      var published=Move(staged,"vault/learning-removals."+key+".json",snapshot.Identity,snapshot.Sha256,snapshot.SecuritySha256,snapshot.Attributes); var after=RemovalAnchorRead(key);
      Require(after!=null && after.Identity==published.Identity && after.Sha256==published.Sha256,"Removal anchor publication was not confirmed."); return after;
    } }
    static void MutablePath(string path) {
      Require(!String.Equals(path,LocalIgnore,StringComparison.OrdinalIgnoreCase)
        && !String.Equals(path,".thoth/local/workspace.lock",StringComparison.OrdinalIgnoreCase)
        && !String.Equals(path,".thoth/local/storage.json",StringComparison.OrdinalIgnoreCase),
        "Control files cannot be mutated through artifact operations.");
    }
    public Snapshot CreateRoutingMarker(byte[] bytes) { lock(gate) { return CreateFile(".thoth/local/storage.json",bytes,null,0x20); } }
    public Snapshot Stage(string relative,string contentBase64,string metadataTarget) { return StageCore(relative,contentBase64,metadataTarget,false); }
    public Snapshot IndexReceiptStage(string relative,string contentBase64,string metadataTarget) {
      Require(Regex.IsMatch(relative??"",@"\A\.thoth/local/transactions/learning-index-[a-z0-9][a-z0-9._-]{0,95}/attempts/[a-f0-9]{64}/replacement\z"),"Index receipt stage escaped its fixed namespace.");
      Require(metadataTarget!=null && (metadataTarget.StartsWith(".thoth/local/learning-indexes/",StringComparison.Ordinal)||metadataTarget.StartsWith(".thoth/memory/index-state/",StringComparison.Ordinal)),"Index receipt destination escaped metadata storage.");
      return StageCore(relative,contentBase64,metadataTarget,true);
    }
    public Snapshot RemovalReceiptStage(string relative,string contentBase64,string metadataTarget) {
      var match=Regex.Match(relative??"",@"\A\.thoth/local/transactions/removal/([a-z0-9][a-z0-9._-]{0,95})/[a-f0-9]{64}/replacement\z");
      Require(match.Success && metadataTarget!=null && metadataTarget.StartsWith(".thoth/local/learning-removals/"+match.Groups[1].Value+"/",StringComparison.Ordinal),"Removal receipt stage escaped its operation metadata namespace.");
      return StageCore(relative,contentBase64,metadataTarget,true);
    }
    Snapshot StageCore(string relative,string contentBase64,string metadataTarget,bool reuse) {
      lock(gate) {
        MutablePath(relative); MutablePath(metadataTarget); Require(relative.StartsWith(".thoth/local/transactions/",StringComparison.Ordinal),"Staging is restricted to transaction storage.");
        var bytes=Convert.FromBase64String(contentBase64); Require(Convert.ToBase64String(bytes)==contentBase64,"Base64 must be canonical."); Require(bytes.Length<=MaximumBytes,"Staged artifact exceeds 1 MiB.");
        Relative(relative); EnsureDirectory(relative.Substring(0,relative.LastIndexOf('/')));
        byte[] security; uint attributes=0x20;
        using(var target=OpenFile(metadataTarget,true)) {
          if(target!=null) {
            var snapshot=target.Read(); security=Security(target.handle); attributes=snapshot.Attributes;
            Require((attributes & ~0xa0u)==0,"Replacement supports archive/normal attributes only.");
          } else security=InheritedFileSecurity(Parent(Relative(metadataTarget)));
          var descriptor=new RawSecurityDescriptor(security,0);
          Require(descriptor.Owner!=null && descriptor.Owner.Equals(WindowsIdentity.GetCurrent().User),"Replacement requires current-user ownership.");
          if(reuse) { using(var existing=OpenFile(relative,true)) { if(existing!=null) { var snapshot=existing.Read(); Require(snapshot.ContentBase64==contentBase64&&snapshot.SecuritySha256==SecurityHash(security)&&snapshot.Attributes==attributes,"Retained index receipt stage differs from derived bytes or metadata."); return snapshot; } } }
          return CreateFile(relative,bytes,security,attributes);
        }
      }
    }
    Snapshot CreateFile(string relative,byte[] bytes,byte[] security,uint attributes) {
      Require(bytes!=null && bytes.Length<=MaximumBytes,"File exceeds the supported bound.");
      var parts=Relative(relative); var parent=Parent(parts); bool created;
      using(var handle=Child(parent,parts[parts.Length-1],false,0x13019fu,ShareRead,2,attributes,security,out created)) {
        Require(created,"Create-only file was not newly created.");
        Require(FinalName(handle)==Path.Combine(RootPath,relative.Replace('/','\\')),"Created file path is aliased.");
        if(security!=null) Require(SecurityHash(Security(handle))==SecurityHash(security),"Cannot preserve target owner/group/DACL exactly; staged artifact retained for diagnosis.");
        uint count; Win32(WriteFile(handle,bytes,(uint)bytes.Length,out count,IntPtr.Zero)); Require(count==bytes.Length,"Incomplete staged write.");
        IntPtr basic=Marshal.AllocHGlobal(40);
        try { for(int index=0;index<40;index++) Marshal.WriteByte(basic,index,0); Marshal.WriteInt32(basic,32,unchecked((int)attributes)); Win32(SetFileInformationByHandle(handle,0,basic,40)); }
        finally { Marshal.FreeHGlobal(basic); }
        Win32(FlushFileBuffers(handle));
        using(var file=new FileLease(this,handle,relative)) { var snapshot=file.Read(); Require(snapshot.Attributes==attributes,"Cannot preserve target attributes exactly."); return snapshot; }
      }
    }
    public Snapshot Move(string source,string destination,string identity,string sha256,string securitySha256,uint attributes) {
      lock(gate) { MutablePath(source); MutablePath(destination); using(var file=Hold(source)) return file.MoveTo(destination,identity,sha256,securitySha256,attributes); }
    }
    // Exact-object primitive. The bridge calls it only after independently issued item/completion checks.
    public RemovalReceipt RemoveExact(string relative,string expectedIdentity,string expectedSha256,string expectedSecuritySha256,uint expectedAttributes) {
      lock(gate) {
        Relative(relative); MutablePath(relative);
        Require(!String.Equals(relative,"vault",StringComparison.OrdinalIgnoreCase)
          && !relative.StartsWith("vault/",StringComparison.OrdinalIgnoreCase),"Removal of protected control or vault paths is unsupported.");
        return RemoveExactLeaf(relative,expectedIdentity,expectedSha256,expectedSecuritySha256,expectedAttributes,false);
      }
    }
    RemovalReceipt RemoveExactLeaf(string relative,string expectedIdentity,string expectedSha256,string expectedSecuritySha256,uint expectedAttributes,bool privateProposal) {
      lock(gate) {
        var parts=Relative(relative);
        Require(Regex.IsMatch(expectedIdentity??"",@"\Awindows:[a-f0-9]{48}\z")
          && Regex.IsMatch(expectedSha256??"",@"\A[a-f0-9]{64}\z")
          && Regex.IsMatch(expectedSecuritySha256??"",@"\A[a-f0-9]{64}\z"),"Removal requires a syntactically valid exact object expectation.");
        var receipt=new RemovalReceipt { Path=relative,RootIdentity=RootIdentity,Before=null,DispositionAccepted=false,After=LeafPresence.Absent,Outcome=RemovalOutcome.AlreadyAbsent };
        var parent=Parent(parts,true);if(parent==null)return receipt;
        SafeFileHandle handle;bool created;
        try { handle=Child(parent,parts[parts.Length-1],false,0x120089u|Delete,0,1,0,null,out created); }
        catch(Win32Exception error) when(error.NativeErrorCode==2) { Verify();return receipt; }
        using(var file=new FileLease(this,handle,relative)) {
          if(privateProposal)PrivateAnchor(file);
          var before=file.Read();
          Require(before.Identity==expectedIdentity&&before.Sha256==expectedSha256&&before.SecuritySha256==expectedSecuritySha256&&before.Attributes==expectedAttributes,"Removal identity, content, or security metadata no longer matches the expected object.");
          Require((before.Attributes&1u)==0,"Read-only leaf removal is unsupported; attributes were not changed.");
          Verify();receipt.Before=new RemovalObservation { Identity=before.Identity,Sha256=before.Sha256,SecuritySha256=before.SecuritySha256,Attributes=before.Attributes };
          IntPtr disposition=Marshal.AllocHGlobal(1);
          try { Marshal.WriteByte(disposition,1);Win32(SetFileInformationByHandle(handle,4,disposition,1)); } // FILE_DISPOSITION_INFO: one-byte BOOLEAN, ordinary delete-on-close.
          finally { Marshal.FreeHGlobal(disposition); }
          receipt.DispositionAccepted=true;receipt.After=LeafPresence.Unknown;receipt.Outcome=RemovalOutcome.Unconfirmed;
          try {
            file.Dispose(); // The owned exclusive leaf is never duplicated into a parent guard.
            Verify();
            using(var remaining=OpenFile(relative,true,false)) {
              receipt.After=remaining==null?LeafPresence.Absent:LeafPresence.Present;
              if(remaining==null)receipt.Outcome=RemovalOutcome.Removed;
            }
          } catch(Exception error) {
            var native=error as Win32Exception;receipt.ObservationErrorCode=native==null?(int?)null:native.NativeErrorCode;
          }
          return receipt;
        }
      }
    }
    public static string ReadProtocolLine(TextReader reader,int maximumCharacters) {
      Require(maximumCharacters>0 && maximumCharacters<=1500000,"Invalid protocol bound."); var line=new StringBuilder();
      for(;;) { int value=reader.Read(); if(value<0) { Require(line.Length==0,"EOF inside a request."); return null; }
        if(value==10) { if(line.Length>0 && line[line.Length-1]=='\r') line.Length--; return line.ToString(); }
        Require(line.Length<maximumCharacters,"Request exceeds the protocol bound."); line.Append((char)value);
      }
    }
    FileLease OpenFile(string relative, bool allowMissingLeaf, bool allowMissingParent = false) {
      lock (gate) {
      var parts=Relative(relative); var parent=Parent(parts,allowMissingParent);
      if(parent==null) return null;
      SafeFileHandle handle;
      try { handle=OpenChild(parent,parts[parts.Length-1],false,true); }
      catch (Win32Exception error) when (allowMissingLeaf && error.NativeErrorCode == 2) { Verify(); return null; }
      try {
        Require(FinalName(handle) == Path.Combine(RootPath, relative.Replace('/', '\\')), "File spelling or location differs from the requested path.");
        var file=new FileLease(this,handle,relative); file.Read(); files.Add(file); return file;
      } catch { handle.Dispose(); throw; }
      }
    }
    public FileLease Hold(string relative) { return OpenFile(relative,false); }
    public Snapshot Inspect(string relative) {
      lock (gate) { using (var file=OpenFile(relative,true,true)) return file == null ? null : file.Read(); }
    }
    static void CheckStreams(SafeFileHandle handle) {
      IntPtr buffer=Marshal.AllocHGlobal(65536);
      try {
        Win32(GetFileInformationByHandleEx(handle,7,buffer,65536));
        int next=Marshal.ReadInt32(buffer), count=Marshal.ReadInt32(buffer,4);
        Require(next == 0 && count >= 0 && count <= 65512 && count % 2 == 0, "Alternate or oversized stream information is unsupported.");
        string name=Marshal.PtrToStringUni(IntPtr.Add(buffer,24),count/2);
        Require(name == "::$DATA" || name == "", "Alternate streams are unsupported.");
      } finally { Marshal.FreeHGlobal(buffer); }
    }
    public sealed class FileLease : IDisposable {
      readonly RootLease owner; internal readonly SafeFileHandle handle; string relative; bool closed;
      internal FileLease(RootLease owner, SafeFileHandle handle, string relative) { this.owner=owner; this.handle=handle; this.relative=relative; }
      public Snapshot Read() {
        lock (owner.gate) {
        owner.Verify(); if (closed) throw new ObjectDisposedException("FileLease");
        var before=Metadata(handle);
        string security=SecurityHash(Security(handle));
        Require((before.Attributes & (Directory|Reparse|0x200u|0x800u|0x4000u)) == 0 && before.Links == 1, "Expected a single-link ordinary uncompressed file.");
        Require(before.SizeHigh == 0 && before.SizeLow <= MaximumBytes, "File exceeds the 1 MiB artifact limit.");
        Require(FinalName(handle) == Path.Combine(owner.RootPath,relative.Replace('/','\\')), "Held file is no longer at its expected path.");
        CheckStreams(handle); long position; Win32(SetFilePointerEx(handle,0,out position,0));
        var bytes=new byte[before.SizeLow]; uint count;
        Win32(ReadFile(handle,bytes,(uint)bytes.Length,out count,IntPtr.Zero));
        Require(count == bytes.Length, "File size changed during the protected read.");
        var after=Metadata(handle);
        Require(before.SizeHigh == after.SizeHigh && before.SizeLow == after.SizeLow && before.WriteHigh == after.WriteHigh && before.WriteLow == after.WriteLow && before.Attributes==after.Attributes && after.Links == 1 && security==SecurityHash(Security(handle)), "File metadata changed during the protected read.");
        return new Snapshot { Identity=Identity(handle), Sha256=Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(), ContentBase64=Convert.ToBase64String(bytes), SecuritySha256=security,Attributes=after.Attributes };
        }
      }
      public Snapshot MoveTo(string destination, string expectedIdentity, string expectedSha256) {
        var before=Read(); return MoveTo(destination,expectedIdentity,expectedSha256,before.SecuritySha256,before.Attributes);
      }
      public Snapshot MoveTo(string destination, string expectedIdentity, string expectedSha256,string expectedSecuritySha256,uint expectedAttributes) {
        lock (owner.gate) {
        MutablePath(relative); MutablePath(destination);
        var parts=Relative(destination); var parent=owner.Parent(parts); var before=Read();
        Require(before.Identity == expectedIdentity && before.Sha256 == expectedSha256 && before.SecuritySha256==expectedSecuritySha256 && before.Attributes==expectedAttributes, "Source identity, content, or security metadata no longer matches the expected object.");
        Require(destination != relative, "Source and destination must differ.");
        byte[] name=Encoding.Unicode.GetBytes(parts[parts.Length-1]);
        int size=Marshal.SizeOf<RenameInfo>() + name.Length;
        IntPtr buffer=Marshal.AllocHGlobal(size);
        try {
          for (int index=0; index<size; index++) Marshal.WriteByte(buffer,index,0);
          Marshal.WriteIntPtr(buffer,Marshal.OffsetOf<RenameInfo>("Root").ToInt32(),parent.DangerousGetHandle());
          Marshal.WriteInt32(buffer,Marshal.OffsetOf<RenameInfo>("Length").ToInt32(),name.Length);
          Marshal.Copy(name,0,IntPtr.Add(buffer,Marshal.OffsetOf<RenameInfo>("First").ToInt32()),name.Length);
          IoStatus io; Native(NtSetInformationFile(handle,out io,buffer,(uint)size,10)); // ReplaceIfExists remains false.
          relative=destination; var after=Read();
          Require(after.Identity == before.Identity && after.Sha256 == before.Sha256 && after.SecuritySha256==before.SecuritySha256 && after.Attributes==before.Attributes, "Moved object differs from its expected result.");
          return after;
        } finally { Marshal.FreeHGlobal(buffer); }
        }
      }
      public void Dispose() { lock (owner.gate) { if (!closed) { closed=true; handle.Dispose(); } } }
    }
    partial void DisposeAdditional();
    public void Dispose() {
      lock (gate) {
      if (disposed) return; DisposeAdditional(); disposed=true;
      foreach (var file in files) file.Dispose();
      for (int index=handles.Count-1; index>=0; index--) handles[index].Dispose();
      Exception cleanupError=null;
      if(guardProcess!=IntPtr.Zero) {
        bool parentAlive=WaitForSingleObject(guardProcess,0)==258;
        foreach(IntPtr guard in guardHandles) {
          IntPtr local;
          if(!DuplicateHandle(guardProcess,guard,GetCurrentProcess(),out local,0,false,3)) { if(parentAlive) cleanupError=new Win32Exception(Marshal.GetLastWin32Error(),"Parent guard cleanup failed; restart the parent process."); }
          else CloseHandle(local);
        }
        guardHandles.Clear(); CloseHandle(guardProcess); guardProcess=IntPtr.Zero;
      }
      if(checkoutLock!=null) checkoutLock.Dispose();
      if(cleanupError!=null) throw cleanupError;
      }
    }
  }
}

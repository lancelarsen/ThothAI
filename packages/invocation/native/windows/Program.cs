using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Thoth.Native;

static class Program {
  const int Bound=12*1024*1024;
  static string Line(){var b=new StringBuilder();int bytes=0;for(;;){int c=Console.In.Read();if(c<0){if(b.Length!=0)throw new Exception();return null;}if(c==10)return b.ToString();bytes+=c<=0x7f?1:c<=0x7ff?2:3;if(bytes>Bound)throw new Exception();b.Append((char)c);}}
  static void Keys(JsonElement value,params string[] fields){if(value.ValueKind!=JsonValueKind.Object)throw new Exception();var seen=new HashSet<string>();foreach(var p in value.EnumerateObject())if(Array.IndexOf(fields,p.Name)<0||!seen.Add(p.Name))throw new Exception();if(seen.Count!=fields.Length)throw new Exception();}
  static string Text(JsonElement value,string field){var s=value.GetProperty(field);if(s.ValueKind!=JsonValueKind.String)throw new Exception();return s.GetString();}
  public static int Main(){
    Console.InputEncoding=new UTF8Encoding(false,true);Console.OutputEncoding=new UTF8Encoding(false,true);
    RootLease registry=null;int previous=0;
    var json=new JsonSerializerOptions{IncludeFields=true};
    try{
      Console.WriteLine(JsonSerializer.Serialize(new{schemaVersion=1,recordType="invocation-guard-ready",frameworkVersion=Environment.Version.ToString(),runtimeDirectory=RuntimeEnvironment.GetRuntimeDirectory()},json));
      for(;;){var line=Line();if(line==null)break;int id=0;bool close=false;
        try{
          using(var doc=JsonDocument.Parse(line,new JsonDocumentOptions{MaxDepth=64})){
            var r=doc.RootElement;id=r.GetProperty("id").GetInt32();if(id!=previous+1)throw new Exception();previous=id;
            string op=Text(r,"op");object result;
            switch(op){
              case "open":Keys(r,"id","op","root","write","allowCreate");if(registry!=null)throw new Exception();registry=RootLease.InvocationOpen(Text(r,"root"),r.GetProperty("write").GetBoolean(),r.GetProperty("allowCreate").GetBoolean());result=new{root=registry.RootPath,identity=registry.RootIdentity};break;
              case "reserve":Keys(r,"id","op","records","bytes");if(registry==null)throw new Exception();registry.InvocationReserve(r.GetProperty("records").GetInt32(),r.GetProperty("bytes").GetInt64());result=new{reserved=true};break;
              case "readStage":Keys(r,"id","op","stage");if(registry==null)throw new Exception();result=registry.InvocationReadStage(Text(r,"stage"));break;
              case "read":Keys(r,"id","op","kind","key");if(registry==null)throw new Exception();result=registry.InvocationReadRecord(Text(r,"kind"),Text(r,"key"));break;
              case "list":Keys(r,"id","op");if(registry==null)throw new Exception();result=registry.InvocationList();break;
              case "stage":Keys(r,"id","op","kind","key","contentBase64","sha256");if(registry==null)throw new Exception();result=registry.InvocationStage(Text(r,"kind"),Text(r,"key"),Text(r,"contentBase64"),Text(r,"sha256"));break;
              case "commit":Keys(r,"id","op","kind","key","stage","sha256","identity","securitySha256","attributes");if(registry==null)throw new Exception();result=registry.InvocationCommit(Text(r,"kind"),Text(r,"key"),Text(r,"stage"),Text(r,"sha256"),Text(r,"identity"),Text(r,"securitySha256"),r.GetProperty("attributes").GetUInt32());break;
              case "verify":Keys(r,"id","op");if(registry==null)throw new Exception();registry.InvocationVerify();result=new{verified=true};break;
              case "close":Keys(r,"id","op");if(registry!=null){registry.InvocationVerify();registry.Dispose();registry=null;}result=new{closed=true};close=true;break;
              default:throw new Exception();
            }
            Console.WriteLine(JsonSerializer.Serialize(new{id,ok=true,result},json));
          }
        }catch{Console.WriteLine(JsonSerializer.Serialize(new{id,ok=false,error="registry-operation-refused"},json));return 2;}
        if(close)return 0;
      }
      return 0;
    }catch{return 2;}finally{if(registry!=null)registry.Dispose();}
  }
}

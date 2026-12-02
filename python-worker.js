importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js');
let runtime;
self.onmessage=async ({data})=>{
try{
runtime ||= await loadPyodide();
let output=[];
runtime.setStdout({batched:s=>output.push(s)});
runtime.setStderr({batched:s=>output.push(s)});
const ns=runtime.toPy({});
try{
await runtime.runPythonAsync(data.code,{globals:ns});
const saida=output.join('\n');
if(data.test){ns.set('saida',saida);await runtime.runPythonAsync(data.test,{globals:ns});}
self.postMessage({ok:true,output:output.join('\n')});
}catch(e){self.postMessage({ok:false,output:output.join('\n'),error:String(e)});}
finally{ns.destroy();}
}catch(e){self.postMessage({ok:false,error:String(e)});}
};
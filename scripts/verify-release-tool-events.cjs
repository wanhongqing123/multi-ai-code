// Packaged TUI -> production bridge acceptance. Uses only an owned loopback model fixture.
// Run using packaged Electron in Node mode so its own node-pty ABI is used.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const zlib = require('node:zlib')
const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')
const [kernelArg, outArg, bridgeArg, ptyArg, catalogArg, ...flags] = process.argv.slice(2)
assert(kernelArg && outArg && bridgeArg && ptyArg && catalogArg,
  'Usage: Electron live-tool-ipc-probe.cjs <kernel> <new-out> <bridge-bundle.cjs> <node-pty-module> <model-catalog.json> [--failure-exit] [--calibrate-old-kernel]')
const kernel = path.resolve(kernelArg), out = path.resolve(outArg), workspace = path.join(out,'workspace')
assert(!fs.existsSync(out), 'Refusing to overwrite a previous acceptance result')
for(const dir of ['home','codex-home','workspace'])fs.mkdirSync(path.join(out,dir),{recursive:true})
const state={kernel,kernelSha256:crypto.createHash('sha256').update(fs.readFileSync(kernel)).digest('hex'),
  kernelVersion:execFileSync(kernel,['--version'],{encoding:'utf8'}).trim(),
  calibrationOnly:flags.includes('--calibrate-old-kernel'), expectedCommandExitCode:flags.includes('--failure-exit')?7:0, modelEndpoint:'loopback fixture only', realAccount:false,
  paidOrRemoteModelRequest:false, toolEvents:[], assistantEvents:[], controls:[], mockRequests:[], forcedTermination:false}
const cleanEnv={...process.env}
for(const key of Object.keys(cleanEnv)){
 if(key.startsWith('MULTI_AI_') || key.startsWith('DYLD_') || key.startsWith('OPENAI_') || key.startsWith('CODEX_') ||
   key.startsWith('ANTHROPIC_') || key.startsWith('AZURE_') || key==='ELECTRON_RUN_AS_NODE' || key.startsWith('GIT_'))delete cleanEnv[key]
}
Object.assign(cleanEnv,{HOME:path.join(out,'home'),CODEX_HOME:path.join(out,'codex-home'),CODEX_SQLITE_HOME:path.join(out,'codex-home'),TERM:'xterm-256color'})
execFileSync(process.platform === 'win32' ? 'git.exe' : '/usr/bin/git',
 ['init','--quiet',workspace],{env:cleanEnv})
const api = require(path.resolve(bridgeArg))
const pty = require(path.resolve(ptyArg))
const marker='TOOL_IPC_QA_20261201'
const callId='tool-ipc-live-command'
// Unified exec subscribes after process creation; print after subscription for the live-delta check.
const shell = process.platform === 'win32'
 ? execFileSync('where.exe', ['pwsh.exe'], {encoding:'utf8'}).trim().split(/\r?\n/)[0]
 : '/bin/sh'
const command = process.platform === 'win32'
 ? `Start-Sleep -Milliseconds 300; Write-Output '${marker}_START'; Start-Sleep -Milliseconds 400; Write-Output '${marker}_END'; exit ${state.expectedCommandExitCode}`
 : `/bin/sleep 0.3; /usr/bin/printf '${marker}_START\\n'; /bin/sleep 0.4; /usr/bin/printf '${marker}_END\\n'; exit ${state.expectedCommandExitCode}`
let terminal, bridge, httpServer, cleanup, exitResolve, terminalExited=false, raw='', toolIssued=false, started=Date.now(), failure
const exitPromise=new Promise(resolve=>{exitResolve=resolve})
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
async function until(check,ms,label){const end=Date.now()+ms;while(Date.now()<end){const value=check();if(value)return value;await sleep(40)}throw new Error('Timeout: '+label)}
function sse(events){return events.map(ev=>`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`).join('')}
function created(id){return {type:'response.created',response:{id}}}
function done(id){return {type:'response.completed',response:{id,usage:{input_tokens:0,input_tokens_details:null,output_tokens:0,output_tokens_details:null,total_tokens:0}}}}
function answer(id,text){return {type:'response.output_item.done',item:{type:'message',role:'assistant',id,content:[{type:'output_text',text}]}}}
function functions(tools){const entries=[];for(const tool of tools||[]){if(tool.type==='function')entries.push(tool);if(Array.isArray(tool.tools))entries.push(...functions(tool.tools))}return entries}
const watchdog=setTimeout(()=>{failure ||= new Error('Internal 100s deadline');void finish()},100000)
async function finish(){
 if(cleanup)return;cleanup=true;clearTimeout(watchdog)
 if(terminal && !terminalExited){
  state.controls.push('Ctrl+C cleanup');terminal.write('\x03')
  await Promise.race([exitPromise,sleep(1000)])
 }
 if(terminal && !terminalExited){state.forcedTermination=true;terminal.kill();await Promise.race([exitPromise,sleep(1500)])}
 if(bridge)await bridge.close()
 if(httpServer)await new Promise(resolve=>httpServer.close(resolve))
 if(failure){state.ok=false;state.error=String(failure.stack||failure)}
 state.elapsedMs=Date.now()-started
 if(state.args)state.args=state.args.map(arg=>arg.replace(/([?&]token=)[^&\s]+/gi,'$1<redacted>'))
 fs.writeFileSync(path.join(out,'terminal.txt'),raw.replace(/([?&]token=)[^&\s]+/gi,'$1<redacted>'))
 fs.writeFileSync(path.join(out,'acceptance.json'),JSON.stringify(state,null,2)+'\n')
 console.log(JSON.stringify({ok:state.ok,error:state.error,exit:state.exit,toolEvents:state.toolEvents.length,
  assistantEvents:state.assistantEvents.length,requests:state.mockRequests,forcedTermination:state.forcedTermination,elapsedMs:state.elapsedMs},null,2))
 process.exitCode=state.ok && !state.forcedTermination ? 0 : 1
 // This process is the QA fixture, not the Codex kernel. Windows node-pty can
 // retain fixture handles after the separately asserted kernel exit/reaping.
 // Flush the receipt/log and end the fixture explicitly; failed checks stay failed.
 process.stdout.write('',()=>process.exit(process.exitCode))
}
;(async()=>{
 httpServer=http.createServer(async(req,res)=>{
  try{
   const chunks=[];for await(const c of req)chunks.push(c)
   let bytes=Buffer.concat(chunks)
   if(req.headers['content-encoding']==='gzip')bytes=zlib.gunzipSync(bytes)
   else if(req.headers['content-encoding']==='zstd'){
    assert(zlib.zstdDecompressSync,'Unexpected request compression under this Electron runtime');bytes=zlib.zstdDecompressSync(bytes)
   }
   const body=bytes.length?JSON.parse(bytes):{}
   const tools=functions(body.tools)
   const tool=tools.find(t=>t.name==='exec_command')||tools.find(t=>t.name==='shell_command')||tools.find(t=>t.name==='shell')
   const serialized=JSON.stringify(body)
   const hasResult=serialized.includes('function_call_output') && serialized.includes(callId)
   const userTurn=Boolean(tool && serialized.includes(marker))
   const record={method:req.method,path:req.url,toolNames:tools.map(t=>t.name),userTurn,hasCommandResult:hasResult,bodyKeys:Object.keys(body)}
   state.mockRequests.push(record); fs.writeFileSync(path.join(out,'mock-requests.json'),JSON.stringify(state.mockRequests,null,2)+'\n')
   if(!String(req.url).includes('responses')){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({models:[]}));return}
   let events
   if(userTurn && !toolIssued && !hasResult){
    toolIssued=true;state.selectedTool=tool.name
    // A cold PowerShell process can take longer than the command's 700ms body.
    // Wait for its real completed output before asking the fixture for the final reply.
    const args=tool.name==='exec_command'?{cmd:command,workdir:workspace,shell,login:false,yield_time_ms:process.platform==='win32'?10000:1000,max_output_tokens:1000}:
      tool.name==='shell_command'?{command,workdir:workspace,timeout_ms:10000}:{command:process.platform === 'win32' ? [shell,'-NoProfile','-Command',command] : [shell,'-c',command],workdir:workspace,timeout_ms:10000}
    const item={type:'function_call',call_id:callId,name:tool.name,arguments:JSON.stringify(args)}
    events=[created('qa-tool-response'),{type:'response.output_item.done',item},done('qa-tool-response')]
   }else if(hasResult){
    state.commandOutputReturnedToModel=serialized.includes(marker+'_START')&&serialized.includes(marker+'_END')
    events=[created('qa-final-response'),answer('qa-final-message',marker+'_FINISHED'),done('qa-final-response')]
   }else{
    events=[created('qa-background-response'),answer('qa-background-message','{"title":"Tool IPC QA"}'),done('qa-background-response')]
   }
   res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'})
   res.end(sse(events))
  }catch(error){state.mockError=String(error.stack||error);res.writeHead(500);res.end('QA fixture failure')}
 })
 await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve))
 state.mockPort=httpServer.address().port
 const catalog=JSON.parse(fs.readFileSync(path.resolve(catalogArg),'utf8'))
 const fixtureModel={...catalog.models.find(model=>model.slug==='gpt-5.6-terra'),slug:'tool-ipc-fixture',display_name:'Local tool fixture',tool_mode:'direct',use_responses_lite:false,upgrade:null}
 const fixtureCatalog=path.join(out,'fixture-models.json');fs.writeFileSync(fixtureCatalog,JSON.stringify({models:[fixtureModel]}))
 state.fixtureModel={slug:fixtureModel.slug,toolMode:fixtureModel.tool_mode,responsesLite:fixtureModel.use_responses_lite}
 const config=[
  'model = "tool-ipc-fixture"','model_provider = "tool-ipc-local-qa"',
  'approval_policy = "never"','sandbox_mode = "danger-full-access"',
  'cli_auth_credentials_store = "file"','suppress_unstable_features_warning = true','analytics.enabled = false',
  'features.daemon_auto_start = false','features.code_mode = false','features.enable_request_compression = false',
  'features.unified_exec = true',
  `model_catalog_json = ${JSON.stringify(fixtureCatalog)}`,
  `[projects.${JSON.stringify(workspace)}]`,'trust_level = "trusted"',
  '[model_providers.tool-ipc-local-qa]','name = "Local protocol fixture"',
  `base_url = "http://127.0.0.1:${state.mockPort}/v1"`,'wire_api = "responses"',
  'requires_openai_auth = false','supports_websockets = false','request_max_retries = 0','stream_max_retries = 0'
 ].join('\n')+'\n'
 fs.writeFileSync(path.join(cleanEnv.CODEX_HOME,'config.toml'),config)
 // A public, inert fixture value only; every Responses request is pinned to our loopback server.
 fs.writeFileSync(path.join(cleanEnv.CODEX_HOME,'auth.json'),JSON.stringify({OPENAI_API_KEY:'local-tool-ipc-fixture-only',tokens:null,last_refresh:null}))
 bridge=await api.createAicliStructuredOutputBridge('live-tool-ipc-qa','codex')
 const removeTools=api.addAicliToolEventListener(event=>state.toolEvents.push(event))
 const removeText=api.addAicliStructuredOutputListener(event=>state.assistantEvents.push(event))
 state.args=['--no-daemon','--no-alt-screen',...bridge.args]
 terminal=pty.spawn(kernel,state.args,{name:'xterm-256color',cols:140,rows:45,cwd:workspace,env:cleanEnv})
 state.pid=terminal.pid
 terminal.onData(chunk=>{
  raw=(raw+chunk).slice(-1024*1024)
  if(chunk.includes('\x1b]11;?'))terminal.write('\x1b]11;rgb:0000/0000/0000\x07')
  if(chunk.includes('\x1b]10;?'))terminal.write('\x1b]10;rgb:ffff/ffff/ffff\x07')
  if(chunk.includes('\x1b[6n'))terminal.write('\x1b[1;1R')
 })
 terminal.onExit(event=>{terminalExited=true;state.exit=event;exitResolve(event)})
 assert(await bridge.waitUntilReady(20000),'TUI control channel not ready')
 await sleep(1500)
 state.submitResult=await bridge.requestControlCommand({command:'submit_user_message',
  text:marker+' execute the one mock-provided command',displayText:marker+' execute the one mock-provided command',
  attachments:[],inputOrigin:'remote-im',replyId:'reply-tool-ipc-qa',taskId:'task-tool-ipc-qa'},10000)
 assert(state.submitResult.ok,JSON.stringify(state.submitResult))
 await until(()=>state.assistantEvents.some(e=>e.kind==='assistant_final' && e.text.includes(marker+'_FINISHED'))||
  (terminalExited && (()=>{throw new Error('TUI exited before final')} )()),40000,'mock command/final response')
 assert(toolIssued,'No command issued')
 assert(state.commandOutputReturnedToModel,'Real command output absent from the follow-up model request')
 if(!state.calibrationOnly){
  const tools=state.toolEvents.filter(e=>e.toolType==='commandExecution')
  const begin=tools.find(e=>e.kind==='tool_started'),complete=tools.find(e=>e.kind==='tool_completed')
  const deltas=tools.filter(e=>e.kind==='tool_output_delta')
  assert(begin&&complete,'Missing actual tool lifecycle')
  assert(begin.item.command.includes(marker),'Missing actual command in snapshot')
  assert(complete.item.aggregatedOutput.includes(marker+'_START')&&complete.item.aggregatedOutput.includes(marker+'_END'),'Missing final command output')
  assert.equal(complete.item.exitCode,state.expectedCommandExitCode)
  assert.equal(complete.item.status,state.expectedCommandExitCode===0?'completed':'failed')
  assert(deltas.length>0,'Missing actual output delta')
  assert(deltas.map(e=>e.delta).join('').includes(marker+'_START'),'Missing live marker output')
  for(const event of tools){assert.equal(event.itemId,begin.itemId);assert.equal(event.threadId,begin.threadId);assert.equal(event.turnId,begin.turnId);assert.equal(event.replyId,'reply-tool-ipc-qa');assert.equal(event.taskId,'task-tool-ipc-qa')}
  assert.deepEqual(tools.map(e=>e.sequence),tools.map((_,i)=>i))
 }
 await sleep(600)
 state.controls.push('Ctrl+C after completed task');terminal.write('\x03')
 await Promise.race([exitPromise,sleep(1200)])
 if(!terminalExited){state.controls.push('Ctrl+C confirm idle exit');terminal.write('\x03')}
 await until(()=>terminalExited,5000,'natural TUI Ctrl+C exit')
 assert.equal(state.exit.exitCode,0)
 await until(()=>{try{process.kill(state.pid,0);return false}catch(error){if(error.code==='ESRCH')return true;throw error}},3000,'owned kernel PID reaping')
 state.pidReaped=true
 state.naturalCtrlCExit=true;state.ok=true
 removeTools();removeText()
})().catch(error=>{failure=error}).finally(finish)

import {existsSync} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {attachJob,confirmStopped} from './job.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
class Interrupted extends Error {}

function codexBinary() {
  const npmBinary=join(process.env.APPDATA||'.','npm','node_modules','@openai','codex','node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin','codex.exe');
  if(existsSync(npmBinary))return npmBinary;
  try {return execFileSync('where.exe',['codex.exe'],{encoding:'utf8',windowsHide:true,timeout:3500}).split(/\r?\n/)[0];}
  catch {throw new Error('Rascal no encontró codex.exe. Instala Codex CLI e inicia sesión con ChatGPT.');}
}

function appServer(cwd,write,approvalChanged) {
  const env={...process.env};
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  delete env.OPENAI_BASE_URL;
  const child=spawn(codexBinary(),['app-server','--listen','stdio://','-c','model_provider="openai"','-c','mcp_servers={}','-c','windows.sandbox="mxc"'],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{});
  child.stderr.resume();
  const lines=createInterface({input:child.stdout});
  const pending=new Map(),items=new Map(),finished=new Map();
  let id=0,exited=false,wanted,cancelled=false,approval,scope,metadata;
  const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
  function stopPending(reason) {
    exited=true;
    for(const complete of pending.values())complete({error:{message:reason}});
    pending.clear();
  }
  child.on('error',error=>stopPending(error.message));
  child.on('exit',()=>stopPending('App Server se cerró antes de completar la solicitud.'));
  lines.on('line',line=>{
    let m;
    try {m=JSON.parse(line);} catch {return;}
    if(!m.method && pending.has(m.id)) {
      const complete=pending.get(m.id);
      pending.delete(m.id);
      complete(m);
      return;
    }
    const p=m.params??{};
    switch(m.method){
      case 'item/started':
        items.set(p.item?.id,p.item);
        break;
      case 'item/agentMessage/delta':
        write(p.delta??'');
        break;
      case 'item/commandExecution/outputDelta':
        write(p.delta??'');
        break;
      case 'turn/completed':
        if(p.turn?.id)finished.set(p.turn.id,p.turn);
        approval=undefined;
        approvalChanged();
        break;
      case 'serverRequest/resolved':
        if(p.requestId===approval?.id){approval=undefined;approvalChanged();}
        break;
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval': {
        const item=items.get(p.itemId);
        const command=p.command??item?.command;
        const paths=(item?.changes??[]).map(change=>change.path).filter(Boolean);
        const window=(!scope||scope.threadId===p.threadId)&&(!wanted||wanted.turnId===p.turnId)&&!cancelled;
        const details=command??(paths.length?paths.join('\n'):undefined);
        const offered=p.availableDecisions??(m.method==='item/fileChange/requestApproval'?['accept','decline','cancel']:[]);
        const allowed=offered.includes('accept');
        if(!window||!details||!allowed||approval) {
          send({id:m.id,result:{decision:'cancel'}});
          break;
        }
        const reject=offered.includes('decline')?'decline':'cancel';
        approval={id:m.id,operation:Array.isArray(details)?details.join(' '):String(details),cwd:p.cwd??cwd,reason:p.reason??'',reject};
        approvalChanged();
        break;
      }
      case 'item/permissions/requestApproval':
        send({id:m.id,result:{permissions:{},scope:'turn'}});
        break;
      default:
        if(m.method && m.id!==undefined)send({id:m.id,error:{code:-32601,message:'Solicitud sin soporte en Rascal'}});
    }
  });
  function rpc(method,params,timeout=30000) {
    if(exited)return Promise.reject(new Error('App Server no está activo.'));
    const request=++id;
    return new Promise((accept,reject)=>{
      const timer=setTimeout(()=>{pending.delete(request);reject(new Error('Tiempo agotado en '+method+'.'));},timeout);
      pending.set(request,result=>{
        clearTimeout(timer);
        if(result.error)reject(new Error(method+' · '+String(result.error.message).slice(0,500)));
        else accept(result.result);
      });
      send({id:request,method,params});
    });
  }
  async function turn(prompt) {
    const init=await rpc('initialize',{clientInfo:{name:'rascal',title:'Rascal',version:'0.1.0'}});
    send({method:'initialized'});
    const account=await rpc('account/read',{refreshToken:false});
    if(account.account?.type!=='chatgpt')throw new Error('Inicia sesión en Codex CLI con tu cuenta de ChatGPT.');
    const ready=await rpc('windowsSandbox/readiness');
    if(ready.status!=='ready')throw new Error('El sandbox MXC de Windows no está disponible: '+ready.status+'.');
    if(cancelled)throw new Interrupted('Cancelado antes de iniciar.');
    const {thread}=await rpc('thread/start',{cwd,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write',ephemeral:true});
    scope={threadId:thread.id};
    if(cancelled)throw new Interrupted('Cancelado antes de iniciar.');
    const data=await rpc('turn/start',{...scope,cwd,approvalPolicy:'on-request',
      sandboxPolicy:{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true},
      input:[{type:'text',text:prompt,text_elements:[]}]
    });
    wanted={...scope,turnId:data.turn.id};
    metadata={provider:'codex',thread:thread.id,turn:data.turn.id,client:init.userAgent??null};
    const deadline=Date.now()+30*60*1000;
    while(!exited && !finished.has(wanted.turnId) && Date.now()<deadline) {
      if(cancelled)throw new Interrupted('Se solicitó la cancelación.');
      await delay(100);
    }
    const final=finished.get(wanted.turnId);
    if(final?.status==='interrupted'||cancelled)throw new Interrupted('Codex interrumpió el turno.');
    if(final?.status!=='completed')throw new Error(final?.error?.message??'Codex dejó el intento sin un resultado completo.');
    return metadata;
  }
  return {child, turn, metadata:()=>metadata, approval:()=>approval,
    approve(id,accept){
      if(!approval||approval.id!==id||cancelled)throw new Error('La solicitud ya se resolvió o dejó de estar disponible.');
      send({id,result:{decision:accept?'accept':approval.reject}});
      approval=undefined;
      approvalChanged();
    },
    async cancel() {
      cancelled=true;
      if(approval)send({id:approval.id,result:{decision:'cancel'}});
      approval=undefined;
      approvalChanged();
      if(wanted)await rpc('turn/interrupt',wanted,4000).catch(()=>{});
    },
    end(){child.stdin.end();lines.close();}
  };
}

export function launchRun({kind,group,cwd,prompt,check,write,approvalChanged}) {
  let cancelled=false,cancelProtocol,child,job,agent;
  let closeResult;
  const promise=(async()=>{
    try {
      if(kind==='agent') {
        agent=appServer(cwd,write,approvalChanged);
        child=agent.child;
        cancelProtocol=()=>agent.cancel();
      } else {
        const filename=fileURLToPath(new URL('./check-worker.mjs',import.meta.url));
        child=spawn(process.execPath,[filename],{cwd,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
        child.stdout.on('data',data=>write(data.toString()));
        child.stderr.on('data',data=>write(data.toString()));
      }
      const done=new Promise(complete=>{
        child.once('exit',code=>complete({code}));
        child.once('error',error=>complete({error}));
      });
      job=await attachJob(child.pid,group);
      if(cancelled)throw new Interrupted('Cancelación solicitada.');
      if(agent)await agent.turn(prompt);
      else {
        child.send({command:check.command,args:check.args});
        let timer;
        try {
          const outcome=await Promise.race([done,new Promise(resolve=>{timer=setTimeout(()=>resolve({timeout:true}),check.timeout);})]);
          if(outcome.error)throw outcome.error;
          if(outcome.timeout)throw new Error('El check alcanzó su límite de tiempo.');
          if(outcome.code!==0)throw new Error('El check terminó con código '+outcome.code+'.');
        } finally {clearTimeout(timer);}
      }
      closeResult={status:cancelled?'cancelled':'passed'};
    } catch(error) {
      closeResult={status:cancelled||error instanceof Interrupted?'cancelled':'failed', message:error.message};
    } finally {
      if(agent)agent.end();
      if(job) {
        try {await job.stop();}catch(error){write('\n'+error.message+'\n');}
      } else child?.kill();
      closeResult.meta=agent?.metadata();
      closeResult.stopped=await confirmStopped(group);
    }
    return closeResult;
  })();
  return {promise, approval:()=>agent?.approval(), approve:(...args)=>agent?.approve(...args),
    async cancel() {
      cancelled=true;
      await cancelProtocol?.();
      if(job && !agent) await job.stop().catch(()=>{});
    }
  };
}

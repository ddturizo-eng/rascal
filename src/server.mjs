import {createServer} from 'node:http';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,mkdirSync,existsSync} from 'node:fs';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openStore} from './store.mjs';
import {repository,baseCommit,createWorktree,review,digest} from './git.mjs';
import {launchRun} from './runner.mjs';
import {confirmStopped} from './job.mjs';

const address='127.0.0.1';
const port=Number(process.env.RASCAL_PORT??4173);
const origin='http://'+address+':'+port;
const storage=resolve(process.env.RASCAL_DATA_DIR??join(process.env.LOCALAPPDATA??process.cwd(),'Rascal'));
const publicPath=fileURLToPath(new URL('../public',import.meta.url));
const secret=randomBytes(32).toString('hex');
const store=openStore(storage);
const {db,row,rows,run,transaction,taskStatus,exportProject}=store;
let active;
let recovering=false;

const html=readFileSync(join(publicPath,'index.html'),'utf8').replace('%%RAS_CAL_SESSION%%',secret);
const assets=new Map([
  ['/', ['text/html; charset=utf-8',html]],
  ['/style.css',['text/css; charset=utf-8',readFileSync(join(publicPath,'style.css'))]],
  ['/app.js',['text/javascript; charset=utf-8',readFileSync(join(publicPath,'app.js'))]]
]);
const statuses=new Set(['pending','blocked','review']);
const timestamp=()=>new Date().toISOString();
function fail(message){throw new Error(message);}
function field(value,label,max=200){
  if(typeof value!=='string'||!value.trim()||value.trim().length>max||value.includes('\0'))fail(label+' es obligatorio (máximo '+max+' caracteres).');
  return value.trim();
}
function checkConfig(body) {
  const command=field(body.command,'Ejecutable',550);
  if(/\.(cmd|bat|ps1)$/i.test(command)||(!isAbsolute(command)&&/[\\/:]/.test(command)))fail('Indica un ejecutable directo, por ejemplo node.exe o una ruta absoluta a un .exe.');
  let args;
  try{args=JSON.parse(body.args??'[]');}catch{fail('Los argumentos deben estar en formato JSON.');}
  if(!Array.isArray(args)||args.some(value=>typeof value!=='string'||value.includes('\0')))fail('Los argumentos deben ser una lista JSON de textos.');
  const timeout=Number(body.seconds??60);
  if(!Number.isInteger(timeout)||timeout<1||timeout>1800)fail('El límite debe estar entre 1 y 1.800 segundos.');
  return {command,args:JSON.stringify(args),timeout:timeout*1000};
}
function project(id){return row('SELECT * FROM projects WHERE id=?',id)??fail('El proyecto no existe.');}
function task(id){return row('SELECT * FROM tasks WHERE id=?',id)??fail('La tarea no existe.');}
function assertIdle(){
  if(recovering||row('SELECT 1 AS busy FROM runs WHERE locked=1'))fail('Hay un intento activo o un cierre de procesos pendiente.');
}
function verificationKey(taskRow) {
  const config=project(taskRow.project);
  const reviewed=review(taskRow.worktree,taskRow.base);
  const key=digest(JSON.stringify([reviewed.hash,config.command,config.args,config.timeout]));
  return {reviewed,key,config};
}
async function reconcile() {
  if(active||recovering)return;
  recovering=true;
  try {
    const lost=rows('SELECT * FROM runs WHERE locked=1');
    for(const attempt of lost) {
      const item=task(attempt.task);
      if(!await confirmStopped(attempt.group_name))continue;
      transaction(()=>{
        run('UPDATE runs SET status=?,locked=0,ended=?,result=? WHERE id=?','interrupted',timestamp(),'Estado recuperado tras una interrupción.',attempt.id);
        taskStatus(item,'blocked');
      });
      exportProject(item.project);
    }
  } finally {recovering=false;}
}
function start(item,kind,body) {
  assertIdle();
  if(!statuses.has(item.status))fail('La tarea no admite nuevas ejecuciones.');
  const config=project(item.project);
  let evidence=null;
  if(kind==='agent') {
    if(!item.worktree) {
      const worktree=join(storage,'worktrees',item.id);
      const base=baseCommit(config.root,field(body.ref??'HEAD','Referencia base'));
      run('UPDATE tasks SET base=?,worktree=? WHERE id=?',base,worktree,item.id);
      item={...item,base,worktree};
    }
    mkdirSync(dirname(item.worktree),{recursive:true});
    createWorktree(config.root,item.worktree,'rascal/'+item.id,item.base);
  } else {
    if(item.status!=='review'||!item.worktree)fail('Primero abre la revisión de la tarea.');
    evidence=verificationKey(item).key;
  }
  const id=randomUUID();
  const group='Local\\Rascal-'+id;
  transaction(()=>{
    run('INSERT INTO runs(id,task,kind,status,started,evidence,group_name) VALUES (?,?,?,?,?,?,?)',id,item.id,kind,'running',timestamp(),evidence,group);
    taskStatus(item,'running');
  });
  exportProject(item.project);
  let output='',lastSaved='';
  const persistOutput=()=>{
    if(output!==lastSaved) {
      run('UPDATE runs SET output=? WHERE id=?',output,id);
      lastSaved=output;
    }
  };
  const attempt=launchRun({kind,group,cwd:item.worktree,
    prompt:'Tarea: '+item.title+'\nCriterio de aceptación: '+item.criteria+'\nTrabaja en el worktree actual. Describe el resultado al terminar.',
    check:{command:config.command,args:JSON.parse(config.args),timeout:config.timeout},
    write:text=>{output=(output+text).slice(-80_000);},
    approvalChanged:persistOutput
  });
  active={id,task:item.id,attempt};
  const tick=setInterval(persistOutput,250);
  attempt.promise.then(result=>{
    if(result.status==='passed'&&kind==='check'){
      try {
        if(verificationKey(item).key!==evidence){result.status='failed';result.message='Los cambios se modificaron durante el check.';}
      } catch(error){result.status='failed';result.message=error.message;}
    }
    if(!result.stopped){result.status='interrupted';result.message='Quedan procesos por reconciliar. El worktree está bloqueado.';}
    if(result.message)output=(output+'\n'+result.message).slice(-80_000);
    const next=result.stopped&&(result.status==='passed'||kind==='check')?'review':'blocked';
    transaction(()=>{
      run('UPDATE runs SET status=?, locked=?, ended=?, result=?,output=? WHERE id=?',result.status,result.stopped?0:1,timestamp(),JSON.stringify(result),output,id);
      taskStatus(item,next);
    });
    exportProject(item.project);
  }).catch(error=>console.error('Intento incompleto:',error.message)).finally(()=>{
    clearInterval(tick);
    active=undefined;
  });
  return {id};
}

function closeTask(item) {
  assertIdle();
  if(item.status!=='review')fail('Solo puedes cerrar una tarea en revisión.');
  const {key,reviewed}=verificationKey(item);
  const check=row("SELECT * FROM runs WHERE task=? AND kind='check' ORDER BY rowid DESC LIMIT 1",item.id);
  if(check?.status!=='passed'||check.evidence!==key)fail('Ejecuta de nuevo el check obligatorio sobre el diff actual.');
  transaction(()=>{
    taskStatus(item,'closed');
    run('UPDATE tasks SET closed_at=?,closed_check=?,closed_diff=? WHERE id=?',timestamp(),check.id,reviewed.diff,item.id);
  });
  exportProject(item.project);
}

function taskView(item) {
  const revision={files:[],diff:'',problem:'',canClose:false};
  const latest=rows('SELECT id,kind,status,started,ended,output,locked FROM runs WHERE task=? ORDER BY rowid DESC LIMIT 12',item.id);
  if(item.status==='closed')revision.diff=item.closed_diff;
  if(item.worktree&&item.status==='review'&&!latest.some(run=>run.locked)){
    try {
      const {key,reviewed}=verificationKey(item);
      Object.assign(revision,reviewed);
      const check=row("SELECT status,evidence FROM runs WHERE task=? AND kind='check' ORDER BY rowid DESC LIMIT 1",item.id);
      revision.canClose=check?.status==='passed'&&check.evidence===key;
    } catch(error){revision.problem=error.message;}
  }
  return {task:item,revision,runs:latest,approval:active?.task===item.id?active.attempt.approval():null};
}

async function jsonBody(request){
  if(request.headers['content-type']!=='application/json')fail('Se esperaba JSON.');
  let body='';
  for await(const chunk of request){
    body+=chunk;
    if(body.length>16_384)fail('La solicitud es demasiado grande.');
  }
  const data=JSON.parse(body||'{}');
  if(!data||typeof data!=='object'||Array.isArray(data))fail('Se esperaba un objeto JSON.');
  return data;
}

async function api(method,path,body){
  if(method==='GET'&&path==='/api/state')return {
    projects:rows('SELECT * FROM projects ORDER BY rowid'),
    tasks:rows('SELECT id,project,title,criteria,status FROM tasks ORDER BY rowid DESC'),
    busy:!!row('SELECT 1 AS busy FROM runs WHERE locked=1'),
    recoverable:!active && !!row('SELECT 1 AS busy FROM runs WHERE locked=1')
  };
  if(method==='POST'&&path==='/api/projects'){
    const name=field(body.name,'Nombre');
    const root=repository(field(body.root,'Ruta del repositorio',550));
    const {command,args,timeout}=checkConfig(body);
    if(row('SELECT id FROM projects WHERE root=?',root))fail('Este repositorio ya está registrado.');
    const id=randomUUID();
    run('INSERT INTO projects(id,name,root,command,args,timeout) VALUES (?,?,?,?,?,?)',id,name,root,command,args,timeout);
    return {id};
  }
  if(method==='POST'&&path==='/api/tasks'){
    const p=project(body.project);
    const id=randomUUID();
    const title=field(body.title,'Título');
    const criteria=field(body.criteria,'Criterio de aceptación',2000);
    transaction(()=>{
      run('INSERT INTO tasks(id,project,title,criteria) VALUES (?,?,?,?)',id,p.id,title,criteria);
      run('UPDATE projects SET export_pending=1 WHERE id=?',p.id);
    });
    exportProject(p.id);
    return {id};
  }
  if(method==='POST'&&path==='/api/recover'){await reconcile();return {};}
  let match=path.match(/^\/api\/projects\/([a-f0-9-]+)\/check$/);
  if(method==='POST'&&match){
    assertIdle();
    const config=project(match[1]);
    const {command,args,timeout}=checkConfig(body);
    run('UPDATE projects SET command=?,args=?,timeout=? WHERE id=?',command,args,timeout,config.id);
    return {};
  }
  match=path.match(/^\/api\/projects\/([a-f0-9-]+)\/export$/);
  if(method==='POST'&&match){exportProject(project(match[1]).id);return {};}
  match=path.match(/^\/api\/tasks\/([a-f0-9-]+)(?:\/(agent|check|close|review|cancel|approval))?$/);
  if(!match)fail('Ruta desconocida.');
  const item=task(match[1]),action=match[2];
  if(method==='GET'&&!action)return taskView(item);
  if(method!=='POST')fail('Método no admitido.');
  if(action==='agent'||action==='check')return start(item,action,body);
  if(action==='close')closeTask(item);
  if(action==='review'){
    assertIdle();
    if(item.status!=='blocked'||!item.worktree||!existsSync(item.worktree))fail('La tarea no tiene un worktree bloqueado para revisar.');
    verificationKey(item);
    transaction(()=>taskStatus(item,'review'));
    exportProject(item.project);
  }
  if(action==='cancel'||action==='approval'){
    if(active?.task!==item.id)fail('No hay un intento activo para la tarea.');
    if(action==='cancel')await active.attempt.cancel();
    else {
      if(typeof body.accept!=='boolean')fail('Selecciona una decisión.');
      active.attempt.approve(body.id,body.accept);
    }
  }
  return {};
}

const server=createServer(async(request,response)=>{
  response.setHeader('Cache-Control','no-store');
  response.setHeader('X-Content-Type-Options','nosniff');
  response.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader('Referrer-Policy','no-referrer');
  const out=(status,value)=>{
    response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    response.end(JSON.stringify(value));
  };
  if(request.headers.host!==address+':'+port||!['same-origin','none',undefined].includes(request.headers['sec-fetch-site']))return out(403,{error:'Origen local no autorizado.'});
  const path=request.url.split('?')[0];
  if(request.method==='GET'&&assets.has(path)){
    const [type,contents]=assets.get(path);
    response.writeHead(200,{'Content-Type':type});
    return response.end(contents);
  }
  if(request.headers['x-rascal-session']!==secret || (request.method==='POST'&&request.headers.origin!==origin))return out(403,{error:'Sesión local no autorizada.'});
  try {
    const body=request.method==='POST'?await jsonBody(request):{};
    out(200,await api(request.method,path,body));
  } catch(error) {
    out(400,{error:String(error.message).slice(0,1000)});
  }
});
server.on('error',error=>{console.error(error.message);db.close();process.exitCode=1;});
server.listen(port,address,()=>{
  console.log('Rascal · '+origin);
  reconcile().catch(error=>console.error(error.message));
});

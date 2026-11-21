const $=id=>document.getElementById(id);
const session=document.querySelector('meta[name="rascal-session"]').content;
const labels={pending:'Pendiente', running:'En ejecución', review:'En revisión', blocked:'Bloqueada', closed:'Cerrada', passed:'Aprobado', failed:'Falló', cancelled:'Cancelado', interrupted:'Interrumpido'};
let projectId,taskId,view,state,addingProject=false,editingCheck=false,busy=false;

async function request(path,body) {
  const options={headers:{'X-Rascal-Session':session}};
  if(body) {
    options.method='POST';
    options.headers['Content-Type']='application/json';
    options.body=JSON.stringify(body);
  }
  const response=await fetch(path,options);
  const data=await response.json();
  if(!response.ok)throw new Error(data.error??'Rascal no pudo completar la acción.');
  return data;
}

function text(id,value){$(id).textContent=value??'';}
function notice(error){text('notice',error?.message??'');$('notice').hidden=!error;}
function button(label,handler,options={}){
  const element=document.createElement('button');
  element.type='button';
  element.textContent=label;
  element.disabled=!!options.disabled;
  if(options.primary)element.className='primary';
  if(options.selected)element.setAttribute('aria-current','true');
  element.onclick=handler;
  return element;
}
function formValues(event){return Object.fromEntries(new FormData(event.currentTarget));}
async function submit(action,control) {
  if(busy)return;
  busy=true;
  if(control)control.disabled=true;
  notice();
  try{await action();await refresh();}
  catch(error){notice(error);}
  finally {busy=false;if(control)control.disabled=false;}
}
function showProjectForm(project){
  addingProject=true;
  editingCheck=!!project;
  const form=$('project-form');
  form.reset();
  form.elements.name.disabled=editingCheck;
  form.elements.root.disabled=editingCheck;
  text('project-form-title',editingCheck?'Editar check':'Añadir proyecto');
  text('project-form-help',editingCheck?'Cambiar el comando invalida el resultado anterior hasta volver a ejecutar el check.':'Conecta un repositorio Git local y elige el check obligatorio de sus tareas.');
  text('save-project',editingCheck?'Guardar check':'Registrar proyecto');
  $('cancel-project').hidden=!projectId;
  form.hidden=false;
  $('project-page').hidden=true;
  if(project) {
    form.elements.name.value=project.name;
    form.elements.root.value=project.root;
    form.elements.command.value=project.command;
    form.elements.args.value=project.args;
    form.elements.seconds.value=project.timeout/1000;
    form.elements.command.focus();
  } else form.elements.name.focus();
}
$('new-project').onclick=()=>showProjectForm();
$('edit-check').onclick=()=>showProjectForm(state.projects.find(project=>project.id===projectId));
$('cancel-project').onclick=()=>{addingProject=false;editingCheck=false;paint();};
$('project-form').onsubmit=event=>{
  event.preventDefault();
  const values=formValues(event);
  const form=event.currentTarget;
  submit(async()=>{
    if(editingCheck)await request('/api/projects/'+projectId+'/check',values);
    else {
      projectId=(await request('/api/projects',values)).id;
      taskId=undefined;
    }
    addingProject=false;
    editingCheck=false;
    form.reset();
  },event.submitter);
};
$('new-task').onclick=()=>{
  $('task-form').hidden=!$('task-form').hidden;
  if(!$('task-form').hidden)$('task-form').elements.title.focus();
};
$('task-form').onsubmit=event=>{
  event.preventDefault();
  const values=formValues(event);
  const form=event.currentTarget;
  submit(async()=>{
    taskId=(await request('/api/tasks',{...values,project:projectId})).id;
    form.reset();
    form.hidden=true;
  },event.submitter);
};
$('export-retry').onclick=event=>submit(()=>request('/api/projects/'+projectId+'/export',{}),event.currentTarget);
$('recover').onclick=event=>submit(()=>request('/api/recover',{}),event.currentTarget);
function invoke(action,body,event) {
  const id=taskId;
  return submit(()=>request('/api/tasks/'+id+'/'+action,body),event?.currentTarget);
}
$('approve').onclick=event=>invoke('approval',{id:view.approval.id,accept:true},event);
$('deny').onclick=event=>invoke('approval',{id:view.approval.id,accept:false},event);

let navigationKey='', taskListKey='', detailControls='';
function paint(){
  const project=state.projects.find(item=>item.id===projectId);
  const nextNav=JSON.stringify([projectId,state.projects.map(({id,name})=>[id,name])]);
  if(nextNav!==navigationKey){
    navigationKey=nextNav;
    $('projects').replaceChildren(...state.projects.map(item=>button(item.name,()=>{
      addingProject=false;projectId=item.id;taskId=undefined;$('task-form').hidden=true;
      notice();refresh().catch(notice);
    },{selected:projectId===item.id})));
  }
  $('project-form').hidden=Boolean(project&&!addingProject);
  $('project-page').hidden=!project||addingProject;
  if(!project||addingProject)return;
  text('project-name',project.name);
  text('project-path',project.root);
  $('edit-check').disabled=state.busy;
  $('export-warning').hidden=!project.export_pending;
  text('export-error', project.export_error||'Exportación Markdown pendiente.');
  $('recover').hidden=!state.recoverable;
  const tasks=state.tasks.filter(item=>item.project===projectId);
  text('task-count',tasks.length);
  const nextTasks=JSON.stringify([taskId,tasks]);
  if(nextTasks!==taskListKey){
    taskListKey=nextTasks;
    $('tasks').replaceChildren(...tasks.map(item=>{
      const element=button(item.title,()=>{taskId=item.id;notice();refresh().catch(notice);},{selected:taskId===item.id});
      const status=document.createElement('span');
      status.className='status';
      status.textContent=labels[item.status]??item.status;
      element.append(status);
      return element;
    }));
  }
  $('task-data').hidden=!view;
  $('detail-empty').hidden=!!view;
  if(!view){text('detail-empty',tasks.length?'Selecciona una tarea para revisar su estado.':'Crea una tarea para iniciar el flujo.');return;}
  const {task,revision,runs,approval}=view;
  text('task-title',task.title);
  text('task-state',labels[task.status]);
  text('task-criteria',task.criteria);
  text('task-worktree',task.worktree);
  const nextControls=JSON.stringify([task.id,task.status,revision.canClose,state.busy,state.recoverable]);
  if(nextControls!==detailControls){
    detailControls=nextControls;
    const actions=[];
    const add=(name,action,options={})=>actions.push(button(name,event=>invoke(action,{},event),options));
    if(['pending','blocked','review'].includes(task.status))add(runs.length?'Ejecutar Codex de nuevo':'Ejecutar con Codex','agent',{disabled:state.busy,primary:task.status==='pending'});
    if(task.status==='running')add('Cancelar ejecución','cancel',{disabled:state.recoverable});
    if(task.status==='blocked'&&task.worktree)add('Revisar cambios disponibles','review',{disabled:state.busy});
    if(task.status==='review'){
      add('Ejecutar check','check',{disabled:state.busy,primary:!revision.canClose});
      add('Aprobar y cerrar','close',{disabled:state.busy||!revision.canClose,primary:revision.canClose});
    }
    $('task-actions').replaceChildren(...actions);
  }
  $('approval').hidden=!approval;
  text('approval-reason',approval?.reason);
  text('approval-cwd',approval?.cwd);
  text('approval-operation',approval?.operation);
  $('revision').hidden=!['review','closed'].includes(task.status);
  text('revision-count',revision.files.length?revision.files.length+' archivos':'');
  text('diff',revision.problem||revision.diff||'Sin cambios detectados.');
  const output=$('runs');
  const marker=JSON.stringify(runs);
  if(output.dataset.marker!==marker) {
    output.dataset.marker=marker;
    const entries=runs.map(run=>{
      const article=document.createElement('article');
      const name=document.createElement('strong');
      name.textContent=(run.kind==='agent'?'Codex':'Check obligatorio')+' · '+(labels[run.status]??run.status);
      article.append(name);
      if(run.output){
        const log=document.createElement('pre');log.textContent=run.output;article.append(log);
      }
      return article;
    });
    if(!entries.length){const empty=document.createElement('p');empty.className='empty';empty.textContent='Todavía no hay ejecuciones.';entries.push(empty);}
    output.replaceChildren(...entries);
  }
}
let refreshId=0;
async function refresh(){
  const id=++refreshId;
  const updated=await request('/api/state');
  if(id!==refreshId)return;
  state=updated;
  if(!projectId)projectId=state.projects[0]?.id;
  const selected=taskId;
  const next=selected?await request('/api/tasks/'+selected):null;
  if(id!==refreshId||selected!==taskId)return;
  view=next;
  text('connection','Sesión local');
  $('connection').dataset.ready='true';
  paint();
}
function unreachable(error) {
  $('connection').dataset.ready='false';
  text('connection','Sin conexión');
  notice(error);
}
refresh().catch(unreachable);
setInterval(()=>{if(!busy)refresh().catch(unreachable);},1500);

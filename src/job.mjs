import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const powershell = 'powershell.exe';
const helper = fileURLToPath(new URL('./job.ps1',import.meta.url));
const argumentsFor = group => ['-NoProfile','-NonInteractive','-File',helper,'-Group',group];
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));

export async function confirmStopped(group) {
  if (process.platform !== 'win32') return false;
  try {
    const {stdout} = await promisify(execFile)(powershell,argumentsFor(group),{windowsHide:true,timeout:7000});
    return ['absent','0'].includes(stdout.trim());
  } catch {
    return false;
  }
}

export async function attachJob(processId, group) {
  if (process.platform !== 'win32') throw new Error('La ejecución protegida de Rascal requiere Windows.');
  if (!processId) throw new Error('El proceso no pudo arrancar.');
  const owner=spawn(powershell,[...argumentsFor(group),'-ServerPid',String(processId)],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  owner.stdin.on('error',()=>{});
  let errors='';
  owner.stderr.on('data',chunk=>{errors=(errors+chunk).slice(-2000);});
  const lines=createInterface({input:owner.stdout});
  const queue=[];
  let exited=false;
  owner.on('exit',()=>{exited=true;});
  owner.on('error',()=>{exited=true;});
  lines.on('line',line=>queue.push(line.trim()));
  async function read() {
    for(let index=0;index<150;index++) {
      if(queue.length)return queue.shift();
      if(exited)break;
      await sleep(50);
    }
    throw new Error('Supervisor Windows sin respuesta. '+errors.trim());
  }
  try {
    if(await read()!=='ready') throw new Error('Respuesta inesperada del supervisor.');
  } catch(error) {
    owner.stdin.end();
    throw error;
  }
  let stopping;
  return {
    stop() {
      stopping ??= (async()=>{
        if(exited) return;
        owner.stdin.write('terminate\n');
        try { await read(); } finally { owner.stdin.end(); }
      })();
      return stopping;
    }
  };
}

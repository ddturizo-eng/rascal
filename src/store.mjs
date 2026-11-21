import {DatabaseSync} from 'node:sqlite';
import {mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {digest} from './git.mjs';

const cell = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('|','&#124;').replace(/[\r\n]/g,' ');

export function openStore(directory) {
  mkdirSync(directory,{recursive:true});
  const db = new DatabaseSync(join(directory,'rascal.sqlite'),{enableForeignKeyConstraints:true});
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, root TEXT NOT NULL COLLATE NOCASE UNIQUE,
      command TEXT NOT NULL, args TEXT NOT NULL, timeout INTEGER NOT NULL,
      export_hash TEXT, export_pending INTEGER NOT NULL DEFAULT 0, export_error TEXT
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
      criteria TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', base TEXT, worktree TEXT,
      closed_at TEXT, closed_check TEXT, closed_diff TEXT
    );
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
      status TEXT NOT NULL, started TEXT NOT NULL, ended TEXT, evidence TEXT, result TEXT,
      output TEXT NOT NULL DEFAULT '', group_name TEXT, locked INTEGER NOT NULL DEFAULT 1
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_run ON runs(locked) WHERE locked=1;
  `);
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {const value=action(); db.exec('COMMIT'); return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  const row=(sql,...args)=>db.prepare(sql).get(...args);
  const rows=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  function taskStatus(task,status) {
    run('UPDATE tasks SET status=? WHERE id=?',status,task.id);
    run('UPDATE projects SET export_pending=1 WHERE id=?',task.project);
  }
  function exportProject(projectId) {
    const project=row('SELECT * FROM projects WHERE id=?',projectId);
    if(!project.export_pending)return;
    const tasks=rows('SELECT id,title,status FROM tasks WHERE project=? ORDER BY rowid',projectId);
    const names={pending:'Pendiente',running:'En ejecución',review:'En revisión',blocked:'Bloqueada',closed:'Cerrada'};
    const contents='# Tareas de Rascal\n\n<!-- Archivo generado por Rascal. -->\n\n| ID | Tarea | Estado |\n| --- | --- | --- |\n'+
      tasks.map(task=>'| '+task.id+' | '+cell(task.title)+' | '+names[task.status]+' |').join('\n')+'\n';
    const target=join(project.root,'docs','rascal-tasks.md');
    const temporary=target+'.'+randomUUID()+'.tmp';
    try {
      let previous;
      try { previous=digest(readFileSync(target)); }
      catch(error){ if(error.code!=='ENOENT')throw error; }
      const expected=digest(contents);
      if(previous!==expected) {
        if(previous && previous!==project.export_hash)throw new Error('El Markdown existente cambió fuera de Rascal. Mueve o conserva el archivo antes de reintentar.');
        mkdirSync(dirname(target),{recursive:true});
        writeFileSync(temporary,contents,{flag:'wx'});
        renameSync(temporary,target);
      }
      run('UPDATE projects SET export_hash=?,export_pending=0,export_error=NULL WHERE id=?',expected,projectId);
    } catch(error) {
      rmSync(temporary,{force:true});
      run('UPDATE projects SET export_error=? WHERE id=?',String(error.message).slice(0,600),projectId);
    }
  }
  return {db,row,rows,run,transaction,taskStatus,exportProject};
}

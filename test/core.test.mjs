import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {baseCommit,createWorktree,repository,review} from '../src/git.mjs';
import {openStore} from '../src/store.mjs';

function fixture() {
  const directory=mkdtempSync(join(tmpdir(),'rascal-test-'));
  const root=join(directory,'repo');
  mkdirSync(root);
  const git=(...args)=>execFileSync('git',['-C',root,...args],{stdio:'ignore'});
  git('init','-q');
  writeFileSync(join(root,'original.txt'),'original');
  writeFileSync(join(root,'binary.bin'),Buffer.from([0,1,2]));
  git('add','.');
  git('-c','user.name=Rascal test','-c','user.email=rascal@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  return {directory,root,git};
}

test('el worktree preserva el checkout y la huella cubre borrados, archivos nuevos y binarios',()=>{
  const {directory,root}=fixture();
  const original=repository(root);
  const target=join(directory,'task');
  const base=baseCommit(original,'HEAD');
  writeFileSync(join(root,'original.txt'),'edición local');
  createWorktree(original,target,'rascal/fixture',base);
  createWorktree(original,target,'rascal/fixture',base);
  const clean=review(target,base);
  assert.equal(clean.files.length,0);
  unlinkSync(join(target,'original.txt'));
  writeFileSync(join(target,'binary.bin'),Buffer.from([0,1,9]));
  writeFileSync(join(target,'new.txt'),'uno');
  const result=review(target,base);
  assert.deepEqual(new Set(result.files),new Set(['original.txt','binary.bin','new.txt']));
  assert.match(result.diff,/archivo nuevo/);
  assert.notEqual(clean.hash,result.hash);
  writeFileSync(join(target,'new.txt'),'dos');
  assert.notEqual(review(target,base).hash,result.hash);
  assert.equal(readFileSync(join(root,'original.txt'),'utf8'),'edición local');
});

test('SQLite evita dos intentos activos y trata un Markdown externo como conflicto',()=>{
  const {directory,root}=fixture();
  const store=openStore(join(directory,'data'));
  const {db,run,row,taskStatus,exportProject}=store;
  try {
    run('INSERT INTO projects(id,name,root,command,args,timeout) VALUES (?,?,?,?,?,?)','p','Proyecto',root,'node.exe','[]',1000);
    run('INSERT INTO tasks(id,project,title,criteria) VALUES (?,?,?,?)','t','p','Prueba','Criterio');
    const item=row('SELECT * FROM tasks WHERE id=?','t');
    taskStatus(item,'review');
    exportProject('p');
    const output=join(root,'docs','rascal-tasks.md');
    assert.match(readFileSync(output,'utf8'),/En revisión/);
    writeFileSync(output,'Cambio externo');
    taskStatus(item,'closed');
    exportProject('p');
    assert.equal(readFileSync(output,'utf8'),'Cambio externo');
    assert.equal(row('SELECT export_pending FROM projects WHERE id=?','p').export_pending,1);
    const insert="INSERT INTO runs(id,task,kind,status,started,group_name) VALUES (?,'t','agent','running','today','job')";
    run(insert,'one');
    assert.throws(()=>run(insert,'two'),/UNIQUE/);
  } finally {db.close();}
});

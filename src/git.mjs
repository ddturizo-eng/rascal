import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {join, resolve, sep} from 'node:path';

export const digest = value => createHash('sha256').update(value).digest('hex');

function git(cwd, args, encoding = 'utf8') {
  try {
    return execFileSync('git', ['-c', 'core.hooksPath=NUL', '-c', 'core.quotepath=false', '-C', cwd, ...args], {
      encoding, windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 12_000, stdio: ['ignore','pipe','pipe']
    });
  } catch (error) {
    throw new Error(String(error.stderr || error.message).trim().slice(0, 800), {cause:error});
  }
}

export function repository(path) {
  const cwd = realpathSync(resolve(path));
  const root = realpathSync(git(cwd, ['rev-parse','--show-toplevel']).trim());
  git(root, ['rev-parse', '--verify', 'HEAD^{commit}']);
  return root;
}

export function baseCommit(root, ref) {
  return git(root, ['rev-parse','--verify','--end-of-options', ref + '^{commit}']).trim();
}

export function createWorktree(root, directory, branch, commit) {
  const registered = git(root, ['worktree','list','--porcelain','-z']).split('\0');
  const row = registered.map((line, index) => ({line, index})).find(({line}) =>
    line.startsWith('worktree ') && resolve(line.slice(9)).toLowerCase() === resolve(directory).toLowerCase());
  if (row) {
    const flags = [];
    for (let index=row.index+1; registered[index]; index++) flags.push(registered[index]);
    if (!flags.includes('branch refs/heads/' + branch)) throw new Error('El worktree existe con otra rama.');
    return;
  }
  git(root, ['worktree','add','-b',branch,directory,commit]);
}

function splitPaths(output) {
  return output.split('\0').filter(Boolean);
}

export function review(cwd, base) {
  const options = ['--no-ext-diff','--no-textconv','--no-renames'];
  const tracked = git(cwd, ['diff',...options,'--binary','--full-index',base,'--']);
  const modified = splitPaths(git(cwd, ['diff',...options,'--name-only','-z',base,'--']));
  const untracked = splitPaths(git(cwd, ['ls-files','--others','--exclude-standard','-z']));
  const fingerprints = [];
  const additions = [];
  let total = 0;
  for (const name of [...new Set([...modified,...untracked])].sort()) {
    const file = join(cwd,name);
    const info = lstatSync(file,{throwIfNoEntry:false});
    if (!info) {
      fingerprints.push([name,null]);
      continue;
    }
    const actual = realpathSync(file);
    if (!info.isFile() || info.isSymbolicLink() || !actual.toLowerCase().startsWith(realpathSync(cwd).toLowerCase()+sep)) {
      throw new Error('Git encontró un enlace o una entrada especial que Rascal no puede verificar: '+name);
    }
    total += info.size;
    if(total > 16*1024*1024) throw new Error('Los cambios exceden el límite de revisión de 16 MiB.');
    const bytes = readFileSync(file);
    const hash = digest(bytes);
    fingerprints.push([name,hash]);
    if (untracked.includes(name)) {
      const binary=bytes.includes(0);
      additions.push('+++ '+name+' (archivo nuevo)\n'+(binary?'[binario · SHA-256 '+hash+']':bytes.toString('utf8')));
    }
  }
  const diff = [tracked,...additions].filter(Boolean).join('\n\n');
  return {hash:digest(JSON.stringify([base,tracked,fingerprints])),diff,files:[...new Set([...modified,...untracked])]};
}

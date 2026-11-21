import {spawn} from 'node:child_process';

process.once('message',({command,args})=>{
  const worker=spawn(command,args,{stdio:['ignore','inherit','inherit'],windowsHide:true});
  worker.on('error',error=>{console.error(error.message);process.exitCode=127;process.disconnect();});
  worker.on('exit',(code,signal)=>{process.exitCode=code??(signal ? 1 : 127);process.disconnect();});
});

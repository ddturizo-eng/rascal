param([Parameter(Mandatory=$true)][string]$Group, [int]$ServerPid)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RascalJob {
  [StructLayout(LayoutKind.Sequential)]
  struct BasicLimits {
    public long CpuProcess, CpuJob;
    public uint Flags;
    public UIntPtr MinMemory, MaxMemory;
    public uint ProcessLimit;
    public UIntPtr CpuAffinity;
    public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct ExtendedLimits {
    public BasicLimits Basic;
    public ulong OpRead, OpWrite, OpOther, BytesRead, BytesWrite, BytesOther;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Accounting {
    public long User, Kernel, PeriodUser, PeriodKernel;
    public uint Faults, Total, Active, Terminated;
  }
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] public static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref ExtendedLimits i, uint n);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j, int c, out Accounting i, uint n, IntPtr b);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool y);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool TerminateJobObject(IntPtr j, uint c);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr j);
  public static int Active(IntPtr j) {
    Accounting info;
    if (!QueryInformationJobObject(j,1,out info,(uint)Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    return (int)info.Active;
  }
  public static bool SetKillOnClose(IntPtr j) {
    ExtendedLimits info = new ExtendedLimits();
    info.Basic.Flags=0x2000;
    return SetInformationJobObject(j,9,ref info,(uint)Marshal.SizeOf(typeof(ExtendedLimits)));
  }
}
'@
if ($ServerPid -eq 0) {
  $rascalCurrent = [RascalJob]::OpenJobObject(4, $false, $Group)
  if ($rascalCurrent -eq [IntPtr]::Zero) {
    if ([Runtime.InteropServices.Marshal]::GetLastWin32Error() -ne 2) { throw 'No se pudo consultar el Job Object' }
    [Console]::WriteLine('absent')
  } else {
    try { [Console]::WriteLine([RascalJob]::Active($rascalCurrent).ToString()) }
    finally { [void][RascalJob]::CloseHandle($rascalCurrent) }
  }
  exit
}
$rascalJob = [RascalJob]::CreateJobObject([IntPtr]::Zero, $Group)
if ($rascalJob -eq [IntPtr]::Zero) { throw 'CreateJobObject failed' }
try {
  if (-not [RascalJob]::SetKillOnClose($rascalJob)) { throw 'SetKillOnClose failed' }
  $rascalServer = [Diagnostics.Process]::GetProcessById($ServerPid)
  if (-not [RascalJob]::AssignProcessToJobObject($rascalJob, $rascalServer.Handle)) {
    throw ('AssignProcessToJobObject failed ' + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
  }
  [Console]::WriteLine('ready')
  while (($rascalRequest = [Console]::ReadLine()) -ne $null) {
    $rascalParts = $rascalRequest.Split(' ')
    switch ($rascalParts[0]) {
      'count' { [Console]::WriteLine([RascalJob]::Active($rascalJob).ToString()) }
      'terminate' {
        if (-not [RascalJob]::TerminateJobObject($rascalJob, 1)) { throw 'TerminateJobObject failed' }
        [Console]::WriteLine('terminated')
      }
      default { throw 'Unknown request' }
    }
  }
} finally {
  [void][RascalJob]::CloseHandle($rascalJob)
}

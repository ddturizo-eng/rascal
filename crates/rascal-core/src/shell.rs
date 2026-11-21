//! Qué shell lanzar en una terminal y con qué ajustes propios de Rascal.
//!
//! Los ajustes se pasan por la línea de comandos del shell. El perfil del usuario
//! no se toca: solo cambian las terminales que abre Rascal.

use std::path::PathBuf;

use crate::pty::SpawnOptions;

/// Shell elegido para una terminal o un proyecto.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shell {
    /// PowerShell 7 (`pwsh`) si está en el PATH; si no, Windows PowerShell. `$SHELL` en Unix.
    Default,
    Pwsh,
    WindowsPowerShell,
    Cmd,
    /// Ruta o nombre de un ejecutable. Se lanza sin argumentos.
    Custom(String),
}

impl Shell {
    /// `"pwsh"`, `"powershell"`, `"cmd"`, `"default"` o vacío; cualquier otro valor es un ejecutable.
    pub fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim).unwrap_or("") {
            "" | "default" => Shell::Default,
            "pwsh" => Shell::Pwsh,
            "powershell" => Shell::WindowsPowerShell,
            "cmd" => Shell::Cmd,
            other => Shell::Custom(other.to_string()),
        }
    }

    pub fn into_options(self, cols: u16, rows: u16, cwd: Option<PathBuf>) -> SpawnOptions {
        let (program, args) = match self {
            Shell::Default => default_program(),
            Shell::Pwsh => ("pwsh.exe".to_string(), powershell_args()),
            Shell::WindowsPowerShell => ("powershell.exe".to_string(), powershell_args()),
            Shell::Cmd => ("cmd.exe".to_string(), vec![]),
            Shell::Custom(program) => (program, vec![]),
        };
        SpawnOptions { program, args, cwd, cols, rows }
    }
}

#[cfg(windows)]
fn default_program() -> (String, Vec<String>) {
    let program = if which("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" };
    (program.to_string(), powershell_args())
}

#[cfg(not(windows))]
fn default_program() -> (String, Vec<String>) {
    (std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into()), vec!["-l".into()])
}

#[cfg(windows)]
fn which(exe: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|p| p.join(exe).is_file()))
        .unwrap_or(false)
}

/// Descripción corta del atajo Tab de Rascal. Los tests la buscan para comprobar el registro.
pub const TAB_HANDLER_NAME: &str = "RascalTab";

/// Se ejecuta después del perfil del usuario. Tab acepta la predicción en línea de
/// PSReadLine si hay una; si no, hace lo que Tab hacía antes (normalmente
/// `TabCompleteNext`). Requiere PSReadLine 2.1 o superior; en versiones anteriores
/// no cambia nada.
const POWERSHELL_INIT: &str = r#"& {
  $m = Get-Module PSReadLine
  if (-not $m) { $m = Import-Module PSReadLine -PassThru -ErrorAction SilentlyContinue }
  if (-not $m -or $m.Version -lt [version]'2.1') { return }
  $fallback = (Get-PSReadLineKeyHandler -Chord Tab | Select-Object -First 1).Function
  if (-not $fallback -or $fallback -in 'AcceptSuggestion', 'RascalTab') { $fallback = 'TabCompleteNext' }
  Set-PSReadLineKeyHandler -Chord Tab -BriefDescription RascalTab -Description 'Rascal: acepta la sugerencia o autocompleta' -ScriptBlock {
    param($key, $arg)
    $before = $null; $cursor = $null
    [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$before, [ref]$cursor)
    [Microsoft.PowerShell.PSConsoleReadLine]::AcceptSuggestion($key, $arg)
    $after = $null
    [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$after, [ref]$cursor)
    if ($before -eq $after) { [Microsoft.PowerShell.PSConsoleReadLine]::$fallback($key, $arg) }
  }.GetNewClosure()
}"#;

fn powershell_args() -> Vec<String> {
    vec![
        "-NoLogo".into(),
        "-NoExit".into(),
        "-EncodedCommand".into(),
        encode_powershell_command(POWERSHELL_INIT),
    ]
}

/// `-EncodedCommand` espera Base64 de UTF-16LE.
fn encode_powershell_command(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64(&bytes)
}

fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn parse_shell_names() {
        assert_eq!(Shell::parse(None), Shell::Default);
        assert_eq!(Shell::parse(Some(" pwsh ")), Shell::Pwsh);
        assert_eq!(Shell::parse(Some("cmd")), Shell::Cmd);
        assert_eq!(Shell::parse(Some("C:\\bin\\nu.exe")), Shell::Custom("C:\\bin\\nu.exe".into()));
    }
}

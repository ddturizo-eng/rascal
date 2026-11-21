# Rascal v0.1

Rascal coordina una tarea de un repositorio Git local con Codex en Windows. La revisión, el check obligatorio y el cierre se controlan desde una interfaz en el navegador.

## Arranque

Necesitas Windows con sandbox MXC operativo, Git, Node.js 24 y Codex CLI con sesión iniciada en ChatGPT. Desde PowerShell en este directorio:

```powershell
codex login status
npm start
```

Abre [http://127.0.0.1:4173](http://127.0.0.1:4173). El servicio escucha solo en loopback. SQLite y los worktrees se guardan por defecto en `%LOCALAPPDATA%\Rascal`.

## Primer proyecto

1. Registra la raíz local del repo y el check que ya usa. Indica un ejecutable directo y sus argumentos como una lista JSON. Por ejemplo, `node.exe` con `["--test"]`.
2. Crea una tarea con un criterio verificable. Ejecuta Codex y atiende las solicitudes puntuales que aparezcan.
3. Revisa el diff. Si el proyecto necesita dependencias en el worktree, prepáralas desde tu terminal antes de lanzar el check. Reserva esa carpeta mientras corre.
4. Ejecuta el check y selecciona **Aprobar y cerrar**. El Markdown se genera en `docs/rascal-tasks.md`. Integra el worktree mediante tu flujo habitual de Git.

La v0.1 usa el sandbox MXC y ofrece ejecución de checks con un ejecutable directo. Si un script de proyecto requiere `.cmd`, `.bat` o `.ps1`, configura el ejecutable que lo interpreta y sus argumentos explícitos si decide usarse. Los repositorios registrados y los checks configurados deben ser de confianza.

`npm test` comprueba invariantes de Git y SQLite. Consulta el [brief](docs/product/BRIEF.md) y las [pruebas de viabilidad](docs/product/REGISTRO.md).
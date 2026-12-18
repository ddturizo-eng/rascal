# Spike 7 — RAM en reposo frente a Electron

Fecha: 2026-12-18 · ADR relacionado: [ADR-007](../product/ADR-007.md) (punto 7 de la semana 1) · Pendientes de [SPIKE-01](SPIKE-01.md) y [SPIKE-02](SPIKE-02.md)

**Estado: completado, salvo el coste de `backdrop-filter` al redimensionar (ver Pendiente).** La medición confirma Tauri, pero la ventaja en RAM frente a Electron es menor de lo que suponía ADR-007.

## Objetivo

- Medir la RAM en reposo de Rascal en build release y compararla con una referencia Electron.
- Medir el arranque de `pwsh` con y sin perfil (pendiente de SPIKE-02).

## Cómo se midió

- `pnpm tauri build --no-bundle`: `target/release/rascal-app.exe`.
- `scripts/bench/ram.mjs <etiqueta> <ejecutable> [args…]`:
  - Lanza el programa, espera 25 s y toma 5 muestras, una cada 2 s, de **todo su árbol de procesos**.
  - Lee `Win32_PerfFormattedData_PerfProc_Process` y da la mediana.
  - Separa las shells (`pwsh`, `OpenConsole`, `conhost`) porque son las mismas con cualquier envoltorio de escritorio.
- **Métrica principal: working set privado**, la memoria física que solo usa cada proceso. Es la columna "Memoria" del Administrador de tareas. El working set total cuenta varias veces las páginas compartidas (DLL de Chromium), una por proceso.
- **Rascal:**
  - Datos, worktrees y perfil de WebView2 aislados: `RASCAL_DATA_DIR`, `RASCAL_WORKTREES` y `WEBVIEW2_USER_DATA_FOLDER` en una carpeta temporal. Así arranca con el layout Build por defecto: Proyecto, Sesión, Tareas y dos terminales `pwsh`.
  - Un proyecto de prueba y la CLI de Claude simulada de `pnpm e2e`.
- **Electron:**
  - Electron 40.10.2, de la caché local, sin descargar nada.
  - `scripts/bench/electron-ref/` carga la **misma UI compilada** (`dist/`) en una ventana de 1440×900, igual que Rascal, sin núcleo nativo.
  - Sin Tauri, la UI dibuja los paneles vacíos y las terminales sin shell (comprobado con `REF_SHOT`). Por eso es una **cota baja** de lo que costaría Rascal en Electron: faltarían `node-pty`, la lógica del núcleo en Node y dos terminales con contenido.
- Tres corridas alternadas de cada una, en el mismo equipo y la misma sesión.

## Resultados

RAM sin contar las shells, mediana de cada corrida, en MB:

| Corrida | Rascal privado | Electron privado | Rascal total | Electron total | Rascal commit | Electron commit |
|---|---|---|---|---|---|---|
| 1 | 184,3 | 207,0 | 476,5 | 451,7 | 246,5 | 310,4 |
| 2 | 187,6 | 206,8 | 482,6 | 451,5 | 249,3 | 311,3 |
| 3 | 185,2 | 206,6 | 480,1 | 451,4 | 246,5 | 310,2 |

Reparto de una corrida de Rascal, en MB:

| Proceso | n | Privado | Total |
|---|---|---|---|
| `msedgewebview2.exe` | 6 | 160 | 439 |
| `pwsh.exe` | 2 | 52 | 200 |
| `rascal-app.exe` | 1 | 4 | 43 |
| `OpenConsole.exe` | 2 | 2 | 23 |

Las dos shells suman unos 58 MB privados más (unos 29 MB por terminal), con Rascal y con cualquier alternativa.

Arranque de `pwsh` 7.7.1, de `pwsh -NoLogo [-NoProfile] -Command exit`, 5 veces:

| | Mediana | Rango |
|---|---|---|
| Con perfil | 422 ms | 378–540 ms |
| Sin perfil | 402 ms | 378–431 ms |

## Hallazgos

1. **Rascal usa entre un 10 y un 20 % menos que Electron, no la mitad.** La interfaz de Rascal es Chromium igual que en Electron: WebView2 son seis procesos de Edge, frente a cuatro de Electron. Medido en memoria privada son 185 MB frente a 207 MB (−11 %). Medido en memoria reservada (commit) son 247 MB frente a 310 MB (−20 %). El núcleo Rust añade solo 4 MB privados.
2. **La referencia favorece a Electron:** no tiene núcleo, ni `node-pty`, ni terminales dibujando. Una versión Electron completa de Rascal estaría por encima de 207 MB. La diferencia real es mayor que la medida, pero del mismo orden: decenas de MB, no cientos.
3. **El working set total no sirve para comparar:** Rascal sale más alto (480 frente a 451 MB) porque tiene más procesos que comparten las mismas DLL. La memoria de SPIKE-01 (unos 827 MB en dev) sumaba working sets totales, en modo dev y con las shells: no era comparable.
4. **Lo que más pesa en reposo es el renderer**, no el envoltorio. Para bajar memoria importan menos procesos de WebView2 o una UI más ligera (terminales WebGL, CodeMirror, dockview), no cambiar de framework.
5. **ADR-007 se mantiene**, con un motivo distinto del que suponía. Tauri no gana por la RAM de la interfaz, que es Chromium en los dos casos. Gana por:
   - el núcleo nativo sin un runtime de Node permanente;
   - Job Objects y ConPTY desde Rust;
   - el mismo crate `core` para el nodo Linux sin interfaz;
   - un binario pequeño que usa el WebView2 del sistema.
6. **El perfil de PowerShell ya no cuesta:** SPIKE-02 midió unos 4 s hasta el prompt con el perfil del usuario. Hoy no hay `profile.ps1` en la ruta de `$PROFILE` (dentro de OneDrive) y la diferencia es de unos 20 ms. Los 4 s venían del perfil de entonces, o de que OneDrive tuviera que traerlo. No hace falta lanzar las terminales con `-NoProfile`.

## Pendiente

- **Coste de `backdrop-filter` al redimensionar con imagen de fondo** (SPIKE-02): no se midió. Necesita redimensionar la ventana de forma automática y medir los tiempos de fotograma (`Performance` por CDP en un build de desarrollo). Mientras tanto, el desenfoque se puede apagar desde el menú de apariencia.
- Repetir la medición con el uso real: un agente trabajando, el visor de diff abierto y servicios en marcha.

# Contribuir a Rascal

Gracias por el interés. Rascal está en pre-alfa: antes de un cambio grande, abre un issue para hablarlo. Los issues y PR en inglés también son bienvenidos.

¿Buscas por dónde empezar? Mira los issues `good first issue` y la sección [Cómo sumarte](README.md#cómo-sumarte) del README.

## Preparar el entorno

Requisitos en el [README](README.md#requisitos). Luego:

```powershell
pnpm install
pnpm tauri dev
```

Usa pnpm, no npm ni npx: el lockfile es `pnpm-lock.yaml`.

Para probar a mano sin tocar tus datos ni tus repos, arranca con `RASCAL_DATA_DIR` y `RASCAL_WORKTREES` apuntando a una carpeta temporal, y registra un repo descartable.

## Antes de abrir un pull request

```powershell
pnpm typecheck
pnpm test:ui
cargo test -p rascal-core
cargo clippy -p rascal-core
cargo check -p rascal-app
pnpm e2e
```

Todo debe pasar. Si cambias un flujo de la interfaz, añade o ajusta su paso en `scripts/e2e/flow.mjs`. Si cambias el núcleo, añade un test en el mismo módulo.

Trabaja en una rama `feature/…` o `fix/…` desde `develop` y abre el pull request hacia `develop`; `main` solo recibe versiones. Si tu cambio se ve en la interfaz, adjunta una captura; `pnpm shots` regenera las del README con agentes reales.

## Criterios

- **Seguridad primero.** Lo que toca el repositorio del usuario debe fallar sin cambiar nada: nada de estados a medias. Ningún proceso se lanza fuera de un Job Object y nada hace push.
- **Dependencias fijadas.** Versiones exactas en `package.json` y `Cargo.toml`. Explica en el PR por qué hace falta cada dependencia nueva.
- **Esquema versionado.** Los cambios en SQLite son migraciones nuevas al final de `SCHEMA` en `attempt.rs`. Nunca edites una migración publicada.
- **Textos en español**, claros y sin jerga. Los mensajes de error dicen qué pasó y qué hacer.
- **Decisiones documentadas.** Un cambio de diseño o de arquitectura actualiza su SPEC o ADR en `docs/product`.

## Licencia

Al contribuir aceptas que tu aporte se publique bajo la [licencia MIT](LICENSE) del proyecto.

## Commits

Mensajes en español con prefijo de tipo: `feat:`, `fix:`, `docs:`, `refactor:`, `test:`. Explica el porqué cuando no sea obvio.

## Seguridad

Si encuentras un fallo que permita ejecutar código, escapar del worktree o tocar el repositorio sin aprobación, no abras un issue público. Escribe al autor por GitHub ([@ddturizo-eng](https://github.com/ddturizo-eng)).

# SPEC-002 · Ejecución protegida con Codex

## Objetivo

Lanzar y cancelar una tarea desde Rascal, observar su avance y resolver las solicitudes de permisos admitidas por Codex.

## Entradas y salidas

- Tarea con criterio, worktree de SPEC-003 y una sesión local de Codex con la suscripción vigente.
- Rascal registra proveedor, versión, ID del intento, IDs de sesión y turno cuando estén disponibles, eventos relevantes, salida limitada y resultado final. Los IDs del proveedor son opacos para el resto de la aplicación.
- Cuando Codex pida una aprobación, mostrar la operación disponible en la solicitud, su destino y su motivo si existe. Permitir aprobar una vez o rechazar. Solo habilitar decisiones que se puedan asociar inequívocamente con la solicitud activa.

## Estados y errores

- Intento `iniciando → ejecutando ↔ esperando aprobación → completado | cancelado | fallido | interrumpido`. El resultado completado habilita la revisión. El cierre requiere SPEC-004.
- Propuesta para v0.1. Una ejecución activa de agente por instancia. Bloquear un segundo arranque y rechazar respuestas de aprobación duplicadas, vencidas o de otro turno.
- Al cancelar, solicitar la interrupción y esperar el resultado terminal. Un turno interrumpido no confirma que el proceso se detuvo. S2 verificó en MXC un App Server por intento supervisado por un Job Object, con comandos protegidos y con un comando de permisos ampliados aprobado una vez. La propuesta es conservar el bloqueo hasta comprobar que el servidor y el grupo de procesos salieron. Si no se confirma la detención, marcar el intento interrumpido y bloquear nuevas ejecuciones o checks en ese worktree hasta reconciliar el proceso. Mantener diff y salida disponibles.
- Si el navegador se recarga, vuelve a leer el estado del servicio local. Persistir el bloqueo del worktree antes de iniciar el turno. Si cae el servicio, conservar los datos persistidos, marcar intentos sin confirmación como interrumpidos y comprobar procesos y worktree antes de habilitar reintentos. No relanzar ni reanudar automáticamente.
- Mostrar errores distinguibles de autenticación, cuota, desconexión y sandbox. Si falta acceso al proveedor, conservar tareas, diff y QA locales. Como respaldo temporal, ejecutar el agente fuera de Rascal usando el worktree de la tarea y abrir la revisión manualmente. Ese recorrido no cuenta como ejecución integrada del piloto.

## Dependencias

[ADR-001](ADR-001.md), [ADR-004](ADR-004.md), [ADR-005](ADR-005.md) y [SPEC-003](SPEC-003.md). La autenticación y el comportamiento real en Windows dependen de [S1 y S2](REGISTRO.md#pruebas-de-viabilidad).

## Aceptación y pruebas

- Con un proveedor simulado, comprobar transición normal, aprobación aceptada y rechazada, aprobación caducada, cancelación mientras espera permiso y eventos duplicados.
- Con Codex real, completar una tarea breve, cancelar otra con actividad en curso y comprobar que los procesos asociados se detienen.
- Reiniciar el navegador durante un intento y simular la caída del servicio. Verificar que los intentos, evidencias y worktrees se recuperen sin marcar éxito por error.

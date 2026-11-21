# Rascal v0.1

## Problema y usuario

Un desarrollador individual en Windows alterna entre el agente, Git, la consola y el roadmap para completar una tarea. El estado y la evidencia de QA quedan dispersos. Averyn es el piloto. Cualquier repositorio Git local que cumpla los prerrequisitos documentados debe poder usar el mismo flujo.

## Propuesta y alcance

Desde el navegador y con un servicio local, registra un proyecto y define un check obligatorio. Crea una tarea, lánzala con Codex en un worktree propio y atiende las solicitudes de aprobación que correspondan. Revisa el diff, ejecuta el check y aprueba el cierre sobre el mismo conjunto de cambios. SQLite registra el cierre y Rascal actualiza el Markdown del proyecto. Los cambios quedan disponibles para integrar mediante el flujo habitual de Git.

## Fuera de v0.1

Claude y OpenCode integrados, ejecución paralela, acceso completo, terminal interactiva, gestión de servicios, integración Git desde Rascal, sincronización bidireccional del roadmap, QA visual o asistido como función del producto, empaquetado de escritorio, nube y móvil.

## Éxito

Compara tres tareas representativas con tres ejecuciones equivalentes en el flujo habitual. Cuenta cambios de herramienta, copias manuales de información y actualizaciones manuales de estado. Rascal debe ahorrar al menos dos pasos en dos de las tres comparaciones. En las tres, registra diff, check aprobado sobre esos cambios y aprobación humana. Ver [registro y protocolo del piloto](REGISTRO.md).

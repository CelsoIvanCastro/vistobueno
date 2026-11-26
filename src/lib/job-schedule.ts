// Calendario de las tareas de mantenimiento (UTC). Un único planificador de Netlify se ejecuta cada 10 minutos
// (netlify/functions/vb-jobs.mts) y decide aquí qué tareas toca en cada ejecución; así hay UNA función programada y el costo
// en créditos del plan gratuito queda acotado. `purge` no está programada: se activa a mano cuando haya retención validada.
export const JOB_TICK_MINUTES = 10;
export const JOB_SCHEDULE = [
  { job: "mail", when: "cada ejecución (10 min): reintentos de la cola de correo" },
  { job: "reconcile", when: "cada 30 min: conciliación de pagos sin notificación" },
  { job: "uploads", when: "cada hora: reservas abandonadas y cola de eliminación de archivos" },
  { job: "housekeeping", when: "diaria 03:00 UTC: purga de registros técnicos caducados" },
  { job: "notices", when: "diaria 15:00 UTC: avisos de retención" },
] as const;

export function jobsDue(d: Date): string[] {
  const min = d.getUTCMinutes(), hour = d.getUTCHours();
  const slot = Math.floor(min / JOB_TICK_MINUTES) * JOB_TICK_MINUTES; // tolera retrasos dentro de la ventana de 10 min
  const due = ["mail"];
  if (slot % 30 === 0) due.push("reconcile");
  if (slot === 0) due.push("uploads");
  if (slot === 0 && hour === 3) due.push("housekeeping");
  if (slot === 0 && hour === 15) due.push("notices");
  return due;
}

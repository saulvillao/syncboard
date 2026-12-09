// PERIFERIA REACTIVA: flujo RxJS de eventos del servidor.
//
//  push(evento) ─► input$ ─► events$ (share) ─┬─► sync$    (consumidor 1: lo que se reenvía a los clientes)
//                                             │     ├─ applied  : SIN throttle (nunca se pierde una edición)
//                                             │     ├─ presence : throttle por sala (trailing => el último estado gana)
//                                             │     └─ cursor   : throttle por sala+usuario
//                                             └─► metrics$ (consumidor 2: scan que acumula contadores)
import { Subject, merge, asyncScheduler } from 'rxjs';
import { filter, groupBy, mergeMap, throttleTime, debounceTime, scan, share } from 'rxjs';

export const initialMetrics = Object.freeze({
  applied: 0, conflicts: 0, rejected: 0, cursorEvents: 0, presenceEvents: 0,
});

const COUNTER = { applied: 'applied', rejected: 'rejected', cursor: 'cursorEvents', presence: 'presenceEvents' };

// Función pura usada por scan.
export const countEvent = (metrics, e) => ({
  ...metrics,
  [COUNTER[e.type]]: metrics[COUNTER[e.type]] + 1,
  conflicts: metrics.conflicts + (e.message?.entry?.conflict ? 1 : 0),
});

const ofType = (...types) => filter((e) => types.includes(e.type));

// Operador reutilizable (orden superior): throttle independiente por clave. Los grupos inactivos
// se cierran con debounceTime para no acumular memoria.
const throttlePerKey = (keyOf, ms, idleMs = 30_000) => (source$) =>
  source$.pipe(
    groupBy(keyOf, { duration: (group$) => group$.pipe(debounceTime(idleMs)) }),
    mergeMap((group$) =>
      group$.pipe(throttleTime(ms, asyncScheduler, { leading: true, trailing: true })),
    ),
  );

export function createPipeline({ throttleMs = 50 } = {}) {
  const input$ = new Subject();
  const events$ = input$.pipe(share());

  const edits$ = events$.pipe(ofType('applied'));
  const presence$ = events$.pipe(ofType('presence'), throttlePerKey((e) => e.room, throttleMs));
  const cursors$ = events$.pipe(ofType('cursor'), throttlePerKey((e) => `${e.room}:${e.origin}`, throttleMs));

  return {
    push: (event) => input$.next(event),
    sync$: merge(edits$, presence$, cursors$).pipe(share()),
    metrics$: events$.pipe(scan(countEvent, initialMetrics)),
    destroy: () => input$.complete(),
  };
}

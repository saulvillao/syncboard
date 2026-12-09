// NÚCLEO FUNCIONAL: estado del lienzo y operaciones.
// Sin red, sin reloj, sin azar: el reloj (ctx.now) y los ids (ctx.id) se inyectan desde la periferia.
// Contrato: applyOperation(state, op, ctx) -> {ok:true,state,entry,element} | {ok:false,error}
import { validateOperation, fail } from './validate.js';

export const MAX_HISTORY = 200;

export const emptyBoard = () => ({ version: 0, elements: {}, history: [] });

const stamp = (el, ctx) => ({ ...el, version: el.version + 1, updatedBy: ctx.user, updatedAt: ctx.now });
const putElement = (state, el) => ({ ...state.elements, [el.id]: el });
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

// Función de orden superior: añade a un handler la búsqueda del elemento y la detección de conflicto.
// Política: gana la última operación aceptada por el servidor; si baseVersion < versión actual
// se marca el conflicto (para el historial y el aviso al usuario) pero igual se aplica.
const onExisting = (fn) => (state, op, ctx) => {
  if (!Object.hasOwn(state.elements, op.id)) {
    return fail('NOT_FOUND', 'El elemento ya no existe (otro usuario lo eliminó)');
  }
  const current = state.elements[op.id];
  const conflict = op.baseVersion !== undefined && op.baseVersion < current.version;
  return { ok: true, conflict, ...fn(current, state, op, ctx) };
};

const handlers = {
  add: (state, op, ctx) => {
    const el = {
      id: ctx.id, type: 'note', x: op.x, y: op.y, text: op.text, color: op.color,
      version: 1, createdBy: ctx.user, updatedBy: ctx.user, updatedAt: ctx.now,
    };
    return { ok: true, conflict: false, element: el, elements: putElement(state, el) };
  },
  move: onExisting((cur, state, op, ctx) => {
    const el = stamp({ ...cur, x: op.x, y: op.y }, ctx);
    return { element: el, elements: putElement(state, el) };
  }),
  edit: onExisting((cur, state, op, ctx) => {
    const el = stamp({ ...cur, ...pick(op, ['text', 'color']) }, ctx);
    return { element: el, elements: putElement(state, el) };
  }),
  delete: onExisting((cur, state) => {
    const { [cur.id]: _removed, ...rest } = state.elements;
    return { element: null, elements: rest };
  }),
};

const appendHistory = (history, entry) => [...history, entry].slice(-MAX_HISTORY);

export const applyOperation = (state, rawOp, ctx) => {
  const valid = validateOperation(rawOp);
  if (!valid.ok) return valid;
  const op = valid.value;
  const result = handlers[op.kind](state, op, ctx);
  if (!result.ok) return result;

  const version = state.version + 1; // el servidor ordena y versiona
  const entry = {
    seq: version, kind: op.kind, id: result.element?.id ?? op.id,
    user: ctx.user, at: ctx.now, conflict: result.conflict,
  };
  return {
    ok: true,
    state: { version, elements: result.elements, history: appendHistory(state.history, entry) },
    entry,
    element: result.element,
  };
};

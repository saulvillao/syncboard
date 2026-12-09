// NÚCLEO FUNCIONAL: validaciones puras. Devuelven {ok:true,value} o {ok:false,error}.
export const MAX_COORD = 5000;
export const DEFAULT_COLOR = '#fde68a';

const ROOM_RE = /^[A-Za-z0-9_-]{3,20}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const ok = (value) => ({ ok: true, value });
export const fail = (code, message) => ({ ok: false, error: { code, message } });

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCoord = (n) => Number.isFinite(n) && n >= 0 && n <= MAX_COORD;
const isId = (s) => typeof s === 'string' && s.length > 0 && s.length <= 40;
const isText = (s) => typeof s === 'string' && s.length <= 500;
const isColor = (s) => typeof s === 'string' && COLOR_RE.test(s);

export const validateRoomCode = (code) =>
  typeof code === 'string' && ROOM_RE.test(code)
    ? ok(code)
    : fail('BAD_ROOM', 'El código de sala debe tener 3-20 caracteres: letras, números, - o _');

export const validateUsername = (user) => {
  const name = typeof user === 'string' ? user.trim() : '';
  return name.length >= 1 && name.length <= 20 && !/[\u0000-\u001f<>]/.test(name)
    ? ok(name)
    : fail('BAD_USER', 'El nombre debe tener entre 1 y 20 caracteres');
};

const bad = (kind) => fail('BAD_OP', `Operación "${kind}" con datos inválidos`);

// Un validador por tipo de operación; cada uno normaliza (solo copia campos conocidos).
const rules = {
  add: (op) =>
    isCoord(op.x) && isCoord(op.y) &&
    (op.text === undefined || isText(op.text)) &&
    (op.color === undefined || isColor(op.color))
      ? ok({ kind: 'add', x: op.x, y: op.y, text: op.text ?? '', color: op.color ?? DEFAULT_COLOR })
      : bad('add'),
  move: (op) =>
    isId(op.id) && isCoord(op.x) && isCoord(op.y)
      ? ok({ kind: 'move', id: op.id, x: op.x, y: op.y })
      : bad('move'),
  edit: (op) =>
    isId(op.id) &&
    (op.text !== undefined || op.color !== undefined) &&
    (op.text === undefined || isText(op.text)) &&
    (op.color === undefined || isColor(op.color))
      ? ok({
          kind: 'edit',
          id: op.id,
          ...(op.text !== undefined && { text: op.text }),
          ...(op.color !== undefined && { color: op.color }),
        })
      : bad('edit'),
  delete: (op) => (isId(op.id) ? ok({ kind: 'delete', id: op.id }) : bad('delete')),
};

export const validateOperation = (op) => {
  if (!isObj(op) || typeof op.kind !== 'string' || !Object.hasOwn(rules, op.kind)) {
    return fail('BAD_OP', 'Tipo de operación desconocido');
  }
  if (op.baseVersion !== undefined && !(Number.isInteger(op.baseVersion) && op.baseVersion >= 0)) {
    return fail('BAD_OP', 'baseVersion inválida');
  }
  const result = rules[op.kind](op);
  return result.ok && op.baseVersion !== undefined
    ? ok({ ...result.value, baseVersion: op.baseVersion })
    : result;
};

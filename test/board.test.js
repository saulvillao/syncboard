import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyBoard, applyOperation, MAX_HISTORY } from '../server/core/board.js';
import { validateRoomCode, validateUsername, validateOperation } from '../server/core/validate.js';

const deepFreeze = (o) => { Object.values(o).forEach((v) => typeof v === 'object' && v && deepFreeze(v)); return Object.freeze(o); };
const ctx = (user = 'ana', id = 'n1', now = 1000) => ({ user, id, now });
const withNote = () => applyOperation(emptyBoard(), { kind: 'add', x: 10, y: 20, text: 'hola' }, ctx()).state;

test('add crea un elemento versionado y registra historial', () => {
  const r = applyOperation(emptyBoard(), { kind: 'add', x: 10, y: 20, text: 'hola' }, ctx());
  assert.equal(r.ok, true);
  assert.equal(r.state.version, 1);
  assert.deepEqual(r.state.elements.n1, {
    id: 'n1', type: 'note', x: 10, y: 20, text: 'hola', color: '#fde68a',
    version: 1, createdBy: 'ana', updatedBy: 'ana', updatedAt: 1000,
  });
  assert.deepEqual(r.entry, { seq: 1, kind: 'add', id: 'n1', user: 'ana', at: 1000, conflict: false });
});

test('las operaciones no mutan el estado anterior (inmutabilidad)', () => {
  const before = deepFreeze(withNote());
  const r = applyOperation(before, { kind: 'move', id: 'n1', x: 99, y: 99 }, ctx('beto', 'x', 2000));
  assert.equal(r.ok, true);
  assert.notEqual(r.state, before);
  assert.equal(before.elements.n1.x, 10);
  assert.equal(r.state.elements.n1.x, 99);
});

test('move y edit incrementan la versión del elemento y registran autor', () => {
  let s = withNote();
  s = applyOperation(s, { kind: 'move', id: 'n1', x: 50, y: 60 }, ctx('beto', 'x', 2000)).state;
  s = applyOperation(s, { kind: 'edit', id: 'n1', text: 'nuevo' }, ctx('carla', 'x', 3000)).state;
  assert.equal(s.elements.n1.version, 3);
  assert.equal(s.elements.n1.text, 'nuevo');
  assert.equal(s.elements.n1.updatedBy, 'carla');
  assert.equal(s.version, 3);
  assert.deepEqual(s.history.map((h) => h.user), ['ana', 'beto', 'carla']);
});

test('delete elimina el elemento; operar sobre él da error explícito', () => {
  const s = applyOperation(withNote(), { kind: 'delete', id: 'n1' }, ctx('beto')).state;
  assert.deepEqual(s.elements, {});
  const r = applyOperation(s, { kind: 'edit', id: 'n1', text: 'x' }, ctx());
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'NOT_FOUND');
});

test('conflicto: dos ediciones con la misma baseVersion -> gana la última aceptada y se marca', () => {
  const s0 = withNote(); // versión del elemento = 1
  const a = applyOperation(s0, { kind: 'edit', id: 'n1', text: 'de Ana', baseVersion: 1 }, ctx('ana', 'x', 2000));
  const b = applyOperation(a.state, { kind: 'edit', id: 'n1', text: 'de Beto', baseVersion: 1 }, ctx('beto', 'x', 2001));
  assert.equal(a.entry.conflict, false);
  assert.equal(b.entry.conflict, true);
  assert.equal(b.state.elements.n1.text, 'de Beto');
  assert.equal(b.state.elements.n1.version, 3);
});

test('rechaza operaciones inválidas sin cambiar el estado', () => {
  const s = withNote();
  for (const op of [
    null, { kind: 'hack' }, { kind: 'add', x: -1, y: 0 }, { kind: 'add', x: 1, y: 1, color: 'red' },
    { kind: 'edit', id: 'n1' }, { kind: 'move', id: '', x: 1, y: 1 }, { kind: 'edit', id: 'n1', text: 'a'.repeat(501) },
    { kind: 'delete', id: 'n1', baseVersion: -3 }, { kind: '__proto__' },
  ]) {
    const r = applyOperation(s, op, ctx());
    assert.equal(r.ok, false, JSON.stringify(op));
  }
});

test('el historial se limita a MAX_HISTORY entradas', () => {
  let s = emptyBoard();
  for (let i = 0; i < MAX_HISTORY + 5; i++) s = applyOperation(s, { kind: 'add', x: 1, y: 1 }, ctx('ana', `id${i}`)).state;
  assert.equal(s.history.length, MAX_HISTORY);
  assert.equal(s.history.at(-1).seq, MAX_HISTORY + 5);
});

test('validación de sala, usuario y operación normalizada', () => {
  assert.equal(validateRoomCode('sala-1').ok, true);
  assert.equal(validateRoomCode('a b').ok, false);
  assert.equal(validateRoomCode('../etc').ok, false);
  assert.equal(validateUsername('  Ana ').value, 'Ana');
  assert.equal(validateUsername('<script>').ok, false);
  assert.deepEqual(validateOperation({ kind: 'move', id: 'a', x: 1, y: 2, extra: 'ignorado' }).value, { kind: 'move', id: 'a', x: 1, y: 2 });
});

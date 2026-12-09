import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../server/shell/server.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const connect = (port) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://localhost:${port}`);
  ws.log = [];
  ws.on('message', (d) => ws.log.push(JSON.parse(d.toString())));
  ws.once('open', () => resolve(ws));
  ws.once('error', reject);
});

// Espera asíncrona con límite de tiempo.
const waitFor = (ws, pred, ms = 1500) => new Promise((resolve, reject) => {
  const found = ws.log.find(pred);
  if (found) return resolve(found);
  const timer = setTimeout(() => { ws.off('message', on); reject(new Error('timeout esperando mensaje')); }, ms);
  function on(d) {
    const m = JSON.parse(d.toString());
    if (pred(m)) { clearTimeout(timer); ws.off('message', on); resolve(m); }
  }
  ws.on('message', on);
});

const join = async (port, room, user) => {
  const ws = await connect(port);
  ws.send(JSON.stringify({ type: 'join', room, user }));
  await waitFor(ws, (m) => m.type === 'snapshot');
  return ws;
};
const op = (ws, opId, o) => ws.send(JSON.stringify({ type: 'op', opId, op: o }));

const withServer = (name, fn) => test(name, async () => {
  const srv = await startServer({ port: 0 });
  try { await fn(srv.port); } finally { await srv.close(); }
});

withServer('una edición llega a la misma sala y NO a otra sala', async (port) => {
  const a = await join(port, 'sala1', 'Ana');
  const b = await join(port, 'sala1', 'Beto');
  const c = await join(port, 'sala2', 'Carla');
  op(a, 'o1', { kind: 'add', x: 5, y: 5, text: 'hola' });

  const ack = await waitFor(a, (m) => m.type === 'ack');
  assert.equal(ack.ok, true);
  const applied = await waitFor(b, (m) => m.type === 'applied');
  assert.equal(applied.element.text, 'hola');
  assert.equal(applied.entry.user, 'Ana');
  await sleep(150);
  assert.equal(c.log.some((m) => m.type === 'applied'), false, 'aislamiento entre salas');
  [a, b, c].forEach((w) => w.close());
});

withServer('mensajes inválidos se rechazan en el servidor', async (port) => {
  const a = await join(port, 'sala1', 'Ana');
  op(a, 'bad', { kind: 'add', x: 'x', y: 1 });
  const ack = await waitFor(a, (m) => m.type === 'ack' && m.opId === 'bad');
  assert.equal(ack.ok, false);
  assert.equal(ack.error.code, 'BAD_OP');

  a.send('esto no es json');
  assert.equal((await waitFor(a, (m) => m.code === 'BAD_JSON')).type, 'error');

  const x = await connect(port);
  x.send(JSON.stringify({ type: 'join', room: '../x', user: 'Ana' }));
  assert.equal((await waitFor(x, (m) => m.type === 'error')).code, 'BAD_ROOM');
  [a, x].forEach((w) => w.close());
});

withServer('reconexión: el cliente recibe el estado vigente', async (port) => {
  const a = await join(port, 'sala1', 'Ana');
  op(a, 'o1', { kind: 'add', x: 1, y: 1, text: 'persisto' });
  await waitFor(a, (m) => m.type === 'ack');
  a.close();
  await sleep(100);

  const again = await connect(port);
  again.send(JSON.stringify({ type: 'join', room: 'sala1', user: 'Ana' }));
  const snap = await waitFor(again, (m) => m.type === 'snapshot');
  assert.equal(Object.values(snap.state.elements)[0].text, 'persisto');
  assert.equal(snap.state.history.length, 1);
  again.close();
});

withServer('conflicto entre dos clientes: se marca y gana el último aceptado', async (port) => {
  const a = await join(port, 'sala1', 'Ana');
  const b = await join(port, 'sala1', 'Beto');
  op(a, 'o1', { kind: 'add', x: 1, y: 1, text: 'base' });
  const { element } = await waitFor(b, (m) => m.type === 'applied');

  op(a, 'o2', { kind: 'edit', id: element.id, text: 'Ana', baseVersion: element.version });
  op(b, 'o3', { kind: 'edit', id: element.id, text: 'Beto', baseVersion: element.version });
  const ackB = await waitFor(b, (m) => m.type === 'ack' && m.opId === 'o3');
  assert.equal(ackB.conflict, true);
  const last = await waitFor(a, (m) => m.type === 'applied' && m.entry.seq === 3);
  assert.equal(last.element.text, 'Beto');
  [a, b].forEach((w) => w.close());
});

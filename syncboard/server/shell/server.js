// PERIFERIA IMPERATIVA: HTTP, WebSocket, salas en memoria, reloj, ids y suscripciones.
// Las reglas del dominio NO viven aquí: se delegan en server/core.
import express from 'express';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { filter, sampleTime, distinctUntilChanged } from 'rxjs';
import { emptyBoard, applyOperation } from '../core/board.js';
import { validateRoomCode, validateUsername } from '../core/validate.js';
import { createPipeline, initialMetrics } from './pipeline.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const shortId = () => randomUUID().slice(0, 8);

export function startServer({ port = 3000, ackDelayMs = 0, log = () => {} } = {}) {
  const pipeline = createPipeline();
  const rooms = new Map(); // código -> { state, members: Map<connId, conn> }  (el estado sobrevive mientras el servidor viva)
  let metrics = initialMetrics;

  // Consumidor 2 (métricas): suscripción propia, liberada en close().
  const metricsSub = pipeline.metrics$.subscribe({
    next: (m) => { metrics = m; },
    error: (err) => log('metrics error', err),
  });
  const metricsLogSub = pipeline.metrics$
    .pipe(sampleTime(10_000), distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)))
    .subscribe((m) => log('métricas', JSON.stringify(m)));

  const app = express();
  app.use(express.static(publicDir));
  app.get('/metrics', (_req, res) => res.json({ ...metrics, rooms: rooms.size }));

  const server = createServer(app);
  const wss = new WebSocketServer({ server, maxPayload: 16 * 1024 });

  const usersOf = (room) => [...room.members.values()].map((c) => ({ id: c.id, user: c.user }));

  const handlers = {
    join(conn, msg) {
      const room = validateRoomCode(msg.room);
      const user = validateUsername(msg.user);
      if (!room.ok || !user.ok) {
        return conn.send({ type: 'error', fatal: true, ...(room.ok ? user : room).error });
      }
      if (conn.room) leave(conn);
      conn.room = room.value;
      conn.user = user.value;
      const r = rooms.get(conn.room) ?? { state: emptyBoard(), members: new Map() };
      rooms.set(conn.room, r);
      r.members.set(conn.id, conn);

      // Recuperación: estado vigente de la sala al conectar/reconectar.
      conn.send({ type: 'snapshot', you: conn.id, state: r.state, users: usersOf(r) });

      // Consumidor 1 (sincronización): una suscripción por conexión, filtrada por sala.
      conn.sub = pipeline.sync$
        .pipe(filter((e) => e.room === conn.room && !(e.type === 'cursor' && e.origin === conn.id)))
        .subscribe({
          next: (e) => conn.send(e.message),
          error: (err) => log('sync error', err),
        });
      pipeline.push({ type: 'presence', room: conn.room, message: { type: 'presence', users: usersOf(r) } });
    },

    op(conn, msg) {
      const r = rooms.get(conn.room);
      const opId = typeof msg.opId === 'string' ? msg.opId.slice(0, 40) : null;
      if (!r) return conn.send({ type: 'error', code: 'NOT_JOINED', message: 'Primero únete a una sala' });

      const result = applyOperation(r.state, msg.op, { user: conn.user, now: Date.now(), id: shortId() });
      // La confirmación es lo único que se retrasa (ACK_DELAY_MS) para poder demostrar el timeout del cliente.
      const ack = (payload) => setTimeout(() => conn.send({ type: 'ack', opId, ...payload }), ackDelayMs);

      if (!result.ok) {
        pipeline.push({ type: 'rejected', room: conn.room });
        return ack({ ok: false, error: result.error });
      }
      r.state = result.state; // única mutación: reemplazar la referencia por el nuevo estado inmutable
      pipeline.push({
        type: 'applied', room: conn.room, origin: conn.id,
        message: { type: 'applied', entry: result.entry, element: result.element },
      });
      ack({ ok: true, version: result.state.version, conflict: result.entry.conflict });
    },

    cursor(conn, msg) {
      if (!conn.room || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return;
      pipeline.push({
        type: 'cursor', room: conn.room, origin: conn.id,
        message: { type: 'cursor', id: conn.id, user: conn.user, x: msg.x, y: msg.y },
      });
    },
  };

  function leave(conn) {
    conn.sub?.unsubscribe(); // liberar suscripción
    conn.sub = null;
    const r = rooms.get(conn.room);
    if (r?.members.delete(conn.id)) {
      pipeline.push({ type: 'presence', room: conn.room, message: { type: 'presence', users: usersOf(r) } });
    }
    conn.room = null;
  }

  wss.on('connection', (socket) => {
    const conn = {
      id: shortId(), user: null, room: null, sub: null,
      send: (obj) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(obj)),
    };
    log('conexión', conn.id);

    socket.on('message', (data, isBinary) => {
      let msg;
      try {
        if (isBinary) throw new Error('binary');
        msg = JSON.parse(data.toString());
      } catch {
        return conn.send({ type: 'error', code: 'BAD_JSON', message: 'Mensaje inválido' });
      }
      const handler = msg && typeof msg.type === 'string' && Object.hasOwn(handlers, msg.type) ? handlers[msg.type] : null;
      if (!handler) return conn.send({ type: 'error', code: 'BAD_TYPE', message: 'Tipo de mensaje desconocido' });
      try { handler(conn, msg); } catch (err) { log('handler error', err); conn.send({ type: 'error', code: 'INTERNAL', message: 'Error interno' }); }
    });
    socket.on('close', () => { leave(conn); log('desconexión', conn.id); });
    socket.on('error', (err) => log('socket error', err.message));
  });

  return new Promise((resolve) => {
    server.listen(port, () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => {
          metricsSub.unsubscribe();
          metricsLogSub.unsubscribe();
          for (const c of wss.clients) c.terminate();
          pipeline.destroy();
          wss.close(() => server.close(() => done()));
        }),
      });
    });
  });
}

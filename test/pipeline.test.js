import test from 'node:test';
import assert from 'node:assert/strict';
import { createPipeline, countEvent, initialMetrics } from '../server/shell/pipeline.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('countEvent es pura y cuenta conflictos', () => {
  const m = countEvent(initialMetrics, { type: 'applied', message: { entry: { conflict: true } } });
  assert.deepEqual(m, { ...initialMetrics, applied: 1, conflicts: 1 });
  assert.equal(initialMetrics.applied, 0);
});

test('ráfagas de cursores se limitan, pero NINGUNA edición se pierde; hay 2 consumidores', async () => {
  const p = createPipeline({ throttleMs: 50 });
  const synced = [];
  let metrics;
  const s1 = p.sync$.subscribe((e) => synced.push(e));
  const s2 = p.metrics$.subscribe((m) => { metrics = m; });

  for (let i = 0; i < 40; i++) p.push({ type: 'cursor', room: 'r', origin: 'a', message: {} });
  for (let i = 0; i < 10; i++) p.push({ type: 'applied', room: 'r', origin: 'a', message: { entry: { conflict: false } } });
  await sleep(150);

  assert.equal(synced.filter((e) => e.type === 'applied').length, 10);
  const cursors = synced.filter((e) => e.type === 'cursor').length;
  assert.ok(cursors >= 1 && cursors <= 3, `cursores reenviados: ${cursors}`);
  assert.equal(metrics.cursorEvents, 40); // el consumidor de métricas ve todo
  assert.equal(metrics.applied, 10);

  s1.unsubscribe(); s2.unsubscribe(); p.destroy();
});

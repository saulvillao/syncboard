// Cliente SyncBoard (JS vanilla). El servidor es la fuente de verdad: el cliente solo envía operaciones
// y aplica lo que el servidor confirma (mensajes "snapshot" y "applied").
(() => {
  const COLORS = ['#fde68a', '#fca5a5', '#a7f3d0', '#bfdbfe', '#ddd6fe'];
  const ACK_TIMEOUT_MS = 3000;
  const MAX_X = 2800, MAX_Y = 1850;
  const VERBS = { add: 'creó una nota', move: 'movió una nota', edit: 'editó una nota', delete: 'eliminó una nota' };
  const $ = (s) => document.querySelector(s);
  const S = { ws: null, room: '', me: '', myId: null, stop: false, retry: 0, color: COLORS[0],
              elements: new Map(), history: [], users: [], pending: new Map() };
  const noteNodes = new Map(), cursorNodes = new Map();
  const canvas = $('#canvas');

  const rid = () => Math.random().toString(36).slice(2, 10);
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  const hue = (id) => `hsl(${[...String(id)].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 360} 65% 42%)`;

  function toast(text, kind = '') {
    const t = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: text });
    $('#toasts').append(t);
    setTimeout(() => t.remove(), 4500);
  }

  // ---- Asincronía: espera de confirmación con límite de tiempo ----
  const withTimeout = (promise, ms) => {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT')), ms); });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
  };
  const send = (msg) => S.ws?.readyState === 1 && (S.ws.send(JSON.stringify(msg)), true);

  function sendOp(op) {
    const opId = rid();
    const acked = new Promise((resolve) => S.pending.set(opId, resolve));
    if (!send({ type: 'op', opId, op })) { S.pending.delete(opId); return Promise.reject(new Error('OFFLINE')); }
    return withTimeout(acked, ACK_TIMEOUT_MS).finally(() => S.pending.delete(opId));
  }
  function run(op) {
    sendOp(op)
      .then((ack) => {
        if (!ack.ok) toast(ack.error.message, 'err');
        else if (ack.conflict) toast('Conflicto: otra persona cambió esta nota antes. Se aplicó la última modificación.', 'warn');
      })
      .catch((e) => {
        if (e.message === 'TIMEOUT') { toast('El servidor no confirmó a tiempo. Resincronizando…', 'err'); S.ws?.close(); }
        else toast('Sin conexión. Reintentando…', 'err');
      });
  }

  // ---- Conexión y reconexión con backoff exponencial ----
  function setStatus(state, label) { const s = $('#status'); s.dataset.state = state; s.textContent = label; }
  function connect() {
    setStatus('connecting', 'Conectando…');
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    S.ws = ws;
    ws.onopen = () => { S.retry = 0; send({ type: 'join', room: S.room, user: S.me }); };
    ws.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch (err) { console.error(err); } };
    ws.onclose = () => {
      if (ws !== S.ws || S.stop) return;
      setStatus('offline', 'Sin conexión');
      for (const resolve of S.pending.values()) resolve({ ok: false, error: { message: 'Conexión perdida' } });
      setTimeout(connect, Math.min(1000 * 2 ** S.retry++, 8000));
    };
  }

  // ---- Mensajes del servidor ----
  function handle(m) {
    switch (m.type) {
      case 'snapshot':
        S.myId = m.you;
        S.elements = new Map(Object.entries(m.state.elements));
        S.history = m.state.history;
        S.users = m.users;
        setStatus('online', 'En línea');
        renderAll();
        break;
      case 'applied':
        if (m.entry.kind === 'delete') S.elements.delete(m.entry.id);
        else S.elements.set(m.element.id, m.element);
        S.history = [...S.history, m.entry].slice(-200);
        renderNotes(); renderHistory();
        break;
      case 'presence': S.users = m.users; renderUsers(); pruneCursors(); break;
      case 'cursor': moveCursor(m); break;
      case 'ack': S.pending.get(m.opId)?.(m); break;
      case 'error':
        toast(m.message, 'err');
        if (m.fatal) { S.stop = true; S.ws.close(); showJoin(m.message); }
        break;
    }
  }

  // ---- Render ----
  function createNote(id) {
    const n = document.createElement('div');
    n.className = 'note';
    n.innerHTML = '<div class="note-head"><span class="by"></span><button class="del" title="Eliminar nota" aria-label="Eliminar nota">×</button></div><textarea maxlength="500" aria-label="Texto de la nota" placeholder="Escribe aquí…"></textarea>';
    const head = n.querySelector('.note-head'), ta = n.querySelector('textarea');
    n.querySelector('.del').onclick = () => run({ kind: 'delete', id, baseVersion: S.elements.get(id)?.version });
    ta.onfocus = () => { ta.dataset.base = S.elements.get(id)?.version ?? 0; };
    ta.onchange = () => run({ kind: 'edit', id, text: ta.value, baseVersion: Number(ta.dataset.base) });
    head.onpointerdown = (e) => {
      const el = S.elements.get(id);
      if (!el || e.target.closest('.del')) return;
      const start = { px: e.clientX, py: e.clientY, x: el.x, y: el.y, base: el.version };
      const cur = { x: el.x, y: el.y };
      n.classList.add('dragging');
      head.setPointerCapture(e.pointerId);
      head.onpointermove = (ev) => {
        cur.x = clamp(start.x + ev.clientX - start.px, MAX_X);
        cur.y = clamp(start.y + ev.clientY - start.py, MAX_Y);
        n.style.left = `${cur.x}px`; n.style.top = `${cur.y}px`;
      };
      head.onpointerup = () => {
        head.onpointermove = head.onpointerup = null;
        n.classList.remove('dragging');
        if (cur.x !== start.x || cur.y !== start.y) run({ kind: 'move', id, x: cur.x, y: cur.y, baseVersion: start.base });
      };
    };
    canvas.append(n);
    return n;
  }
  function renderNotes() {
    for (const el of S.elements.values()) {
      const n = noteNodes.get(el.id) ?? (noteNodes.set(el.id, createNote(el.id)), noteNodes.get(el.id));
      if (!n.classList.contains('dragging')) { n.style.left = `${el.x}px`; n.style.top = `${el.y}px`; }
      n.style.background = el.color;
      n.querySelector('.by').textContent = `${el.updatedBy} · v${el.version}`;
      const ta = n.querySelector('textarea');
      if (document.activeElement !== ta && ta.value !== el.text) ta.value = el.text;
    }
    for (const [id, n] of noteNodes) if (!S.elements.has(id)) { n.remove(); noteNodes.delete(id); }
  }
  function renderHistory() {
    const list = $('#history');
    list.replaceChildren(...S.history.slice(-60).reverse().map((h) => {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = new Date(h.at).toLocaleTimeString();
      li.append(time, `${h.user} ${VERBS[h.kind] ?? h.kind}${h.conflict ? ' (conflicto: se aplicó la última)' : ''}`);
      if (h.conflict) li.className = 'conflict';
      return li;
    }));
  }
  function renderUsers() {
    $('#users').replaceChildren(...S.users.map((u) => {
      const chip = document.createElement('span'); chip.className = 'chip';
      const dot = document.createElement('i'); dot.style.background = hue(u.id);
      chip.append(dot, u.id === S.myId ? `${u.user} (tú)` : u.user);
      return chip;
    }));
  }
  const renderAll = () => { renderNotes(); renderHistory(); renderUsers(); pruneCursors(); };

  // ---- Cursores remotos ----
  function moveCursor(m) {
    let c = cursorNodes.get(m.id);
    if (!c) {
      c = document.createElement('div'); c.className = 'cursor';
      c.innerHTML = '<svg width="14" height="18" viewBox="0 0 14 18"><path d="M1 1l11 8-5 1-3 7z" fill="currentColor" stroke="#fff" stroke-width="1.2"/></svg><span></span>';
      c.style.color = hue(m.id); c.querySelector('span').style.background = hue(m.id);
      canvas.append(c); cursorNodes.set(m.id, c);
    }
    c.querySelector('span').textContent = m.user;
    c.style.left = `${m.x}px`; c.style.top = `${m.y}px`;
  }
  function pruneCursors() {
    const alive = new Set(S.users.map((u) => u.id));
    for (const [id, c] of cursorNodes) if (!alive.has(id)) { c.remove(); cursorNodes.delete(id); }
  }
  let lastCursor = 0;
  canvas.addEventListener('pointermove', (e) => {
    const now = performance.now();
    if (now - lastCursor < 40) return;
    lastCursor = now;
    const r = canvas.getBoundingClientRect();
    send({ type: 'cursor', x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) });
  });

  // ---- Acciones de UI ----
  function addNote(x, y) { run({ kind: 'add', x: clamp(x, MAX_X), y: clamp(y, MAX_Y), color: S.color }); }
  $('#addNote').onclick = () => { const b = $('#board'); addNote(b.scrollLeft + 40 + Math.random() * 240, b.scrollTop + 30 + Math.random() * 160); };
  canvas.addEventListener('dblclick', (e) => { if (e.target === canvas) addNote(e.offsetX - 100, e.offsetY - 20); });

  const sw = $('#swatches');
  COLORS.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.style.background = c; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', `Color ${i + 1}`);
    b.setAttribute('aria-checked', String(i === 0));
    b.onclick = () => { S.color = c; [...sw.children].forEach((x) => x.setAttribute('aria-checked', String(x === b))); };
    sw.append(b);
  });

  function showJoin(msg = '') { $('#app').hidden = true; $('#join').hidden = false; $('#joinError').textContent = msg; }
  $('#joinForm').onsubmit = (e) => {
    e.preventDefault();
    S.room = $('#room').value.trim(); S.me = $('#user').value.trim(); S.stop = false;
    $('#joinError').textContent = ''; $('#roomLabel').textContent = `Sala ${S.room}`;
    $('#join').hidden = true; $('#app').hidden = false;
    connect();
  };
})();

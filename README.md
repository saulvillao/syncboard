# SyncBoard

Pizarra de notas adhesivas colaborativa en tiempo real. Varias personas entran a una misma sala con un código, crean, mueven, editan y eliminan notas, y ven los cambios y los cursores de los demás al instante, sin recargar.

**Programación Funcional · Unidad 4 · Reto integrador**

## Integrantes
| Nombre | Aportes principales |
|---|---|
| [Luis Angel Crespin Lucas](https://eva.upse.edu.ec/user/view.php?id=6243&course=2235) (integrante principal) | Coordinación del proyecto, servidor Node.js/WebSocket, pipeline RxJS y túnel |
| [Saul Joshue Villao Lopez](https://eva.upse.edu.ec/user/view.php?id=6883&course=2235) | Interfaz web, pruebas automatizadas y pruebas colaborativas remotas |

## Video demostrativo (3-5 min)
_(pegar enlace accesible; deben aparecer todos los integrantes)_

## Instalación y ejecución
Requiere Node.js 20 o superior.
```bash
npm install
npm start          # http://localhost:3000
npm test           # pruebas automatizadas (node:test)
```
Variables opcionales: `PORT=3000`, `ACK_DELAY_MS=5000` (retrasa las confirmaciones para demostrar el timeout del cliente).

## Arquitectura (Functional Core, Imperative Shell)
```
Navegador (public/)  ──WS/WSS──►  server/shell/server.js   (conexiones, salas, reloj, ids)
                                        │ push(evento)
                                        ▼
                              server/shell/pipeline.js  (RxJS)
                                        │
        server/core/ (funciones puras) ◄┘ applyOperation(estado, op, ctx)
```
| Capa | Archivos | Contenido |
|---|---|---|
| Núcleo funcional | `server/core/board.js`, `validate.js` | Funciones puras e inmutables. Reciben `(estado, operación, ctx)` y devuelven `{ok:true,state,entry,element}` o `{ok:false,error}`. El reloj (`ctx.now`) y los ids (`ctx.id`) se inyectan desde fuera, así que no hay efectos ni azar. |
| Periferia reactiva | `server/shell/pipeline.js` | Flujo RxJS de eventos. |
| Periferia imperativa | `server/shell/server.js`, `index.js`, `public/` | HTTP, WebSocket, mapa de salas, suscripciones, interfaz. |

El servidor es la **fuente autoritativa**: valida, aplica la operación con el núcleo, le asigna un número de secuencia (`seq`, versión del tablero) y solo entonces la difunde. Los clientes no aplican cambios por su cuenta (salvo el arrastre visual local), solo lo que el servidor confirma.

Funciones de orden superior y composición: `onExisting(fn)` en `board.js` (busca el elemento y detecta conflictos para cada handler) y `throttlePerKey(keyOf, ms)` en `pipeline.js` (operador RxJS reutilizable).

## Flujo reactivo (RxJS)
```
push() → input$ → events$ (share) ─┬─► sync$ (consumidor 1: reenvío a clientes)
                                   │     ├ filter('applied')            sin throttle: ninguna edición se pierde
                                   │     ├ filter('presence') + throttle por sala      (trailing: gana el último estado)
                                   │     └ filter('cursor')   + throttle por sala+usuario
                                   └─► metrics$ (consumidor 2): scan(countEvent) → contadores, expuestos en GET /metrics
```
- **Operadores:** `filter`, `groupBy`, `mergeMap`, `throttleTime`, `debounceTime`, `scan`, `share`, `merge`, `sampleTime`, `distinctUntilChanged`.
- **Ráfagas:** los cursores y la presencia pasan por `throttleTime(50 ms, leading+trailing)`; las ediciones (`applied`) no. La prueba `test/pipeline.test.js` lo verifica: 40 cursores → 1-3 reenviados; 10 ediciones → 10 reenviadas.
- **Suscripciones:** cada conexión se suscribe a `sync$` filtrando por su sala al hacer `join` y se desuscribe en `leave()` (al cerrar el socket). Los grupos de `groupBy` inactivos se cierran con `debounceTime`. Al apagar el servidor se cancelan las suscripciones de métricas y se completa el `Subject`.
- **Errores:** cada `subscribe` tiene `error` callback; los handlers del WebSocket están en `try/catch`.

## Asíncrono vs. síncrono
| Asíncrono (periferia) | Síncrono (núcleo) |
|---|---|
| Conexiones WebSocket y mensajes (event loop de Node) | `validateOperation`, `applyOperation` |
| Reconexión con backoff exponencial (cliente) | Transformaciones inmutables del estado |
| Espera de confirmación con **timeout de 3 s**: `withTimeout(promesa, ms)` en `public/app.js` (`Promise.race` + `setTimeout`). Si vence, el cliente cierra el socket y se resincroniza al reconectar | `countEvent` (función de `scan`) |
| Throttle/debounce de RxJS (basados en el reloj) | |

## Protocolo de eventos (JSON sobre WebSocket)
**Cliente → servidor**
| Mensaje | Campos |
|---|---|
| `join` | `room` (3-20: letras, números, `-`, `_`), `user` (1-20) |
| `op` | `opId`, `op` = `{kind:'add', x, y, text?, color?}` · `{kind:'move', id, x, y}` · `{kind:'edit', id, text?, color?}` · `{kind:'delete', id}`; opcional `baseVersion` |
| `cursor` | `x`, `y` |

**Servidor → cliente**
| Mensaje | Contenido |
|---|---|
| `snapshot` | `you`, `state` (versión, elementos, historial), `users`. Se envía al unirse y al reconectar |
| `applied` | `entry` (`seq`, `kind`, `id`, `user`, `at`, `conflict`) y `element` (`null` si se eliminó) |
| `ack` | `opId`, `ok`, `version`, `conflict` o `error` |
| `presence` | `users` |
| `cursor` | `id`, `user`, `x`, `y` |
| `error` | `code`, `message`, `fatal?` |

El servidor valida todo: JSON, tipo de mensaje, sala, nombre, rangos de coordenadas, longitud de texto, formato de color, tamaño máximo de mensaje (16 KB). Una sala solo recibe eventos de su propio código.

## Política de conflictos
**La última modificación aceptada por el servidor gana** (last-write-wins sobre el elemento). Cada elemento tiene una `version`; el cliente envía la `baseVersion` que vio al empezar a editar o arrastrar.
- Si `baseVersion < version actual`, la operación **se aplica igual**, pero se marca `conflict: true`. El autor recibe un aviso y el historial lo resalta.
- Si el elemento ya fue eliminado → error explícito `NOT_FOUND`, sin cambiar el estado.
- Todos los clientes terminan con el mismo estado porque aplican la misma secuencia ordenada (`seq`) que decide el servidor.

**Cómo demostrarlo:** Ana y Beto hacen clic en el texto de la misma nota, ambos escriben algo distinto y luego hacen clic fuera. Se aplica primero uno y luego el otro. El segundo recibe el aviso de conflicto, y ambos terminan viendo el texto del último.

## Prueba colaborativa remota con túnel
```bash
npm start
cloudflared tunnel --url http://localhost:3000   # copia la URL https://….trycloudflare.com
```
La misma URL sirve la página (HTTPS) y el WebSocket (WSS), porque el cliente usa `wss://` automáticamente. Todos entran desde dispositivos diferentes con el mismo código de sala. **Cierra el túnel (`Ctrl+C`) al terminar** y usa solo datos ficticios.

### Resultados de las pruebas
Pruebas automatizadas (`npm test`): 14 pruebas pasan (núcleo, pipeline RxJS e integración WebSocket con salas aisladas, validación, reconexión y conflicto).

Pruebas remotas, **completar con las del equipo**:
| # | Prueba | Dispositivos | Resultado | Evidencia |
|---|---|---|---|---|
| 1 | Entrar a la misma sala por el túnel | | | |
| 2 | Edición simultánea | | | |
| 3 | Aislamiento entre salas | | | |
| 4 | Conflicto en la misma nota | | | |
| 5 | Desconectar y reconectar (estado recuperado) | | | |
| 6 | Timeout de confirmación (`ACK_DELAY_MS=5000`) | | | |

## Uso de IA
_(completar con sus propias palabras)_ Se usó una herramienta de IA para generar una base del código y las pruebas. Cada integrante revisó, ejecutó y entendió lo que usó. Se verificó con `npm test`, con una prueba de dos navegadores y con la prueba remota por túnel. _Añadan qué cambió y qué corrigieron ustedes._

## Estructura
```
server/core/    núcleo funcional (puro)
server/shell/   servidor, WebSocket, pipeline RxJS
public/         interfaz (HTML, CSS, JS)
test/           pruebas automatizadas
```

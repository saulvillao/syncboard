# SyncBoard

Pizarra de notas adhesivas colaborativa en tiempo real. Varias personas entran a una misma sala con un código, crean, mueven, editan y eliminan notas, y ven los cambios y los cursores de los demás al instante, sin recargar.

**Programación Funcional · Unidad 4 · Reto integrador**

## Integrantes
| Nombre | Aportes principales |
|---|---|
| [Luis Angel Crespin Lucas](https://eva.upse.edu.ec/user/view.php?id=6243&course=2235) (integrante principal) | Coordinación del proyecto, servidor Node.js/WebSocket, pipeline RxJS y túnel |
| [Saul Joshue Villao Lopez](https://eva.upse.edu.ec/user/view.php?id=6883&course=2235) | Interfaz web, pruebas automatizadas y pruebas colaborativas remotas |

## Video demostrativo (3-5 min)
[Ver video demostrativo en YouTube](https://youtu.be/6Q1tCIYThnc)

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

**Herramienta usada:** reenvío de puertos de GitHub Codespaces, que da HTTPS y WSS y es equivalente a un túnel.

```bash
npm start                # servidor en el puerto 3000
```
En la pestaña **Puertos** del Codespace, el puerto 3000 se puso en **Público** y se compartió la dirección `https://….app.github.dev`. La misma URL sirve la página (HTTPS) y el WebSocket (WSS), porque el cliente usa `wss://` automáticamente. Todos entraron desde dispositivos diferentes con el mismo código de sala.

**Cloudflare Tunnel:** se probó con `cloudflared tunnel --url http://localhost:3000`. En el primer intento falló con el error `429 Tunnelstore request failed`, un límite de solicitudes que Cloudflare aplica a los túneles rápidos creados desde Codespaces. Por eso el acceso remoto de las pruebas se hizo con el reenvío de puertos de Codespaces, que cumple el mismo requisito (HTTPS y WSS).

**Seguridad:** se usaron datos ficticios y, al terminar, el puerto se volvió a poner en **Privado**.

### Resultados de las pruebas
Pruebas automatizadas (`npm test`): 14 pruebas pasan (núcleo, pipeline RxJS e integración WebSocket con salas aisladas, validación, reconexión y conflicto).

Pruebas remotas realizadas el 08/12/2026. El servidor corrió en un Codespace de Saúl y Luis se conectó desde otro dispositivo y otra red.

| # | Prueba | Qué se verificó | Dispositivos | Resultado | Evidencia |
|---|---|---|---|---|---|
| 1 | Entrar a la misma sala por el túnel | Ambos entran con la URL `https://….app.github.dev` y el código `proyecto-fp`; arriba dice "En línea" y la lista muestra los dos usuarios | Saúl: ___ / Luis: ___ | ___ | docs/evidencias/01-sala.png |
| 2 | Edición simultánea | Crear, mover, editar y eliminar notas a la vez; los cambios aparecen sin recargar; se ven cursores remotos e historial con autor y hora | Saúl: ___ / Luis: ___ | ___ | docs/evidencias/02-edicion.png |
| 3 | Aislamiento entre salas | Luis entra a `sala-2` y no ve las notas de `proyecto-fp` | Luis: ___ | ___ | docs/evidencias/03-aislamiento.png |
| 4 | Conflicto en la misma nota | Ambos editan la misma nota; el segundo recibe el aviso, el historial marca el conflicto y los dos ven el mismo texto final | Saúl: ___ / Luis: ___ | ___ | docs/evidencias/04-conflicto.png |
| 5 | Desconectar y reconectar | Luis pierde la conexión, Saúl crea una nota, Luis reconecta y recibe el estado vigente con la nota nueva | Luis: ___ | ___ | docs/evidencias/05-reconexion.png |
| 6 | Timeout de confirmación (`ACK_DELAY_MS=5000`) | El cliente muestra "El servidor no confirmó a tiempo" y se resincroniza 

## Uso de IA
Usamos Claude (Anthropic) como apoyo en tres frentes: (1) la base del código del servidor, el pipeline RxJS, la interfaz y las pruebas automatizadas; (2) la revisión del repositorio frente a los requisitos del reto, para detectar qué faltaba; y (3) la guía de Git, del reenvío de puertos de Codespaces y del túnel, y el guion del video.

Cada integrante revisó, ejecutó y entendió el código que utilizó. Verificamos los aportes de la siguiente forma:
- `npm test`: 14 pruebas automatizadas del núcleo funcional, el pipeline RxJS y la integración por WebSocket.
- Prueba manual con dos dispositivos conectados a la misma sala, comprobando edición simultánea, aislamiento entre salas, conflicto y reconexión.
- Prueba remota a través del reenvío de puertos de Codespaces (HTTPS/WSS), registrada en el video y en la tabla de resultados.

Los problemas que encontramos y resolvimos nosotros: la estructura de carpetas al subir el proyecto a GitHub, el error `429` de Cloudflare Tunnel desde Codespaces y la publicación del puerto 3000 para el acceso remoto.

## Estructura
```
server/core/    núcleo funcional (puro)
server/shell/   servidor, WebSocket, pipeline RxJS
public/         interfaz (HTML, CSS, JS)
test/           pruebas automatizadas
docs/evidencias/ capturas de las pruebas remotas
```

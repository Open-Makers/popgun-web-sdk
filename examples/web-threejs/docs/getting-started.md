# Your First Browser Multiplayer Game (WebAssembly + WebTransport + Three.js)

Run a 3D multiplayer FPS client in a browser tab and connect it to a hosted
PopGun server. No game engine and no server binary on your machine: you serve
three static files and point them at the server.

## Step 0 - Prerequisites and architecture in 30 seconds

1. `popgun_ffi.wasm` is the PopGun client core compiled to WebAssembly. It has
   **zero host imports** and keeps all protocol and encryption state in its own memory.
2. `main.js` is a thin loop. It moves packets between the WASM module and the
   server through one `WebTransport` session (datagrams for fast data, one
   bidirectional stream for reliable data).
3. The server side is QUIC/HTTP3 over UDP with a TLS certificate. Nothing uses WebSocket or TCP.
4. Three.js draws the entities the WASM module decodes. The client supports the **`fps`** genre only.

You need:

- A recent Chromium-based browser (Chrome, Edge). Firefox needs
  `network.webtransport.enabled` in `about:config`; Safari needs 26.4+.
- An internet connection: `index.html` loads Three.js 0.175.0 from the jsDelivr CDN.
- The three client files: `index.html`, `main.js`, `popgun_ffi.wasm`.
- **A confirmed hosted WebTransport endpoint** `<YOUR_SERVER_HOST>:<WT_PORT>`, plus
  confirmation that the server accepts the origin your page is served from.

### The WebTransport endpoint

The endpoint is the server's HTTPS/QUIC address. It is **not** the native game
address used by desktop engine SDKs; do not paste that one here.

Ask your server operator or hosting provider for it. Do not assume that a
control panel shows it. If you cannot get a confirmed endpoint, stop here: the
client cannot run without it, and no local or dummy server is part of this guide.

The server also checks the page's `Origin` header against an allowlist (the
server flag is `--wt-allow-origin`). With TLS configured and an empty allowlist,
all origins are rejected. Ask the operator to allow the exact origin you will
use, for example `http://localhost:8080`. If it is not allowed, the connection
fails during the handshake.

### Getting `popgun_ffi.wasm`

Use the file shipped with your SDK package if you have one. If you have a
PopGun engine source checkout, build it (needs Rust and the wasm target):

```bash
rustup target add wasm32-unknown-unknown
CARGO_PROFILE_RELEASE_OPT_LEVEL=z cargo build --locked -p sdk-ffi \
  --target wasm32-unknown-unknown --release \
  --no-default-features --features genre-fps
# output: target/wasm32-unknown-unknown/release/popgun_ffi.wasm  (about 150 KB)
```

`--features genre-fps` matters: the client sets rules name `fps`, which only
exists in a build with that feature.

## Step 1 - Serve the static client and join from two tabs

Put `index.html`, `main.js` and `popgun_ffi.wasm` in one folder and serve it:

```bash
python3 -m http.server 8080
```

Open (replace the placeholders with your confirmed endpoint):

```text
http://localhost:8080/?wt=<YOUR_SERVER_HOST>:<WT_PORT>&name=PlayerOne
```

Query parameters read by the client:

| Parameter | Meaning | Default |
|-----------|---------|---------|
| `wt` | WebTransport `host:port` (the client adds `https://`) | `127.0.0.1:4433` (not useful, always set it) |
| `name` | Player name | random `Web-NNN` |
| `wasm` | URL of the WASM file | `./popgun_ffi.wasm` |
| `hash` | SHA-256 hex of a self-signed server certificate | none |

Leave `hash` out for a server with a normal public (WebPKI) certificate. It only
exists for test servers with short-lived self-signed certificates.

The page must be a secure context: `http://localhost` works, any other host
needs HTTPS (and that origin must be on the server allowlist).

When it works, the panel shows `connected (QUIC)`:

![Single browser session connected over WebTransport](./images/01-connected-hud.png)

Open a second tab or window with `&name=PlayerTwo`. Both players appear in each
other's view (`Entities` is 2 or more):

![Two browser sessions side by side](./images/02-two-players.png)

Controls: click the viewport to lock the mouse, `WASD` move, `Space` jump,
`Shift` sprint, left mouse fires, `1`/`2`/`3` switch weapon, `V` toggles
first/third person.

## Step 2 - Load the WASM module and pump packets

In `main.js` the flow is:

1. Instantiate the module with no imports and check `popgun_abi_version() === 2`:
   `WebAssembly.instantiateStreaming(fetch("./popgun_ffi.wasm"), {})`.
2. `popgun_client_create()`, then `popgun_client_set_rules_name("fps")` and
   `popgun_client_set_player_name(...)`, then `popgun_client_connect_pump()`.
   The rules name must be set before connecting.
3. `new WebTransport("https://<host>:<port>")`, `await wt.ready`, open one
   bidirectional stream (reliable channel `0`) and use `wt.datagrams` (channel `1`).
4. Each frame: `popgun_client_poll(...)`, then drain `popgun_client_pop_packet(...)`
   and write each packet to the stream or datagram writer by its channel.
   Incoming bytes go back in through `popgun_client_push_packet(...)`.

## Step 3 - Read entities into Three.js

The module exposes entities as a flat array in WASM memory. Each entity is
48 bytes (`popgun_entity_size() === 48`). `main.js` reads it with a `DataView`
over `wasm.memory.buffer` (no JSON) and updates one `THREE.Mesh` per entity id
inside `requestAnimationFrame`. Network stats are a 64-byte struct
(`popgun_net_stats_size() === 64`) holding RTT, entity count and server tick,
which feed the on-screen panel.

## Step 4 - Send input and avoid the common traps

Movement and fire flags go out through `popgun_client_set_fps_input(...)` every frame.

Top 3 gotchas:

1. **Origin not allowed.** The server rejects the handshake if your page origin is
   not on its allowlist. Fix it on the server side; the browser only shows a failed connection.
2. **Certificate.** A hosted server with a valid public certificate needs no `hash`.
   `hash` is only for short-lived self-signed test certificates.
3. **Stale `DataView`.** WASM memory can grow, which detaches the old
   `wasm.memory.buffer`. Create a new `DataView` after any call that may allocate.

## Troubleshooting

- `WebTransport unsupported`: use a supported browser and a secure context.
- Stuck on `connecting QUIC ...`: wrong endpoint, UDP blocked by your network, or origin not allowed.
- Blank page / import error: Three.js could not be loaded from the CDN.
- Wrong game type: the client speaks `fps`; a server running another genre will not work.

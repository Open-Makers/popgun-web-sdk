# PopGun Three.js browser client

A small browser FPS client: Three.js renders the scene, `popgun_ffi.wasm` runs the
PopGun network protocol, and the browser talks to a **hosted PopGun server over
WebTransport (QUIC/UDP)**. It supports the **`fps`** genre only.

Files: `index.html`, `main.js`, and `popgun_ffi.wasm` (built or supplied separately).

Quick start (details in the guide):

```bash
python3 -m http.server 8080          # in the folder with the three files above
# open: http://localhost:8080/?wt=<YOUR_SERVER_HOST>:<WT_PORT>&name=PlayerOne
```

`<YOUR_SERVER_HOST>:<WT_PORT>` is the hosted **WebTransport** endpoint. It is
separate from the native game address and you must have it confirmed by your
server operator. There is no default that works: without `?wt=` the client tries
`127.0.0.1:4433`.

Full walkthrough: [docs/getting-started.md](./docs/getting-started.md).

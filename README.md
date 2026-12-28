# PopGun Web SDK

Browser client for the **PopGun Multiplayer Engine**: `popgun_ffi.wasm` (Rust, `crates/sdk-ffi`) runs the wire protocol and a Three.js demo renders an `fps` session over WebTransport (QUIC/UDP).

## Start Here: Build Your First Multiplayer Game in 10 Minutes

Follow the illustrated tutorial: [`examples/web-threejs/docs/getting-started.md`](examples/web-threejs/docs/getting-started.md).

Connect to the hosted server shown in your PopGun Server Panel (`<YOUR_SERVER_HOST>:<PORT>`). The SDK does not run or bundle a game server.

## Build and Preview

Requires Rust stable (`rust-toolchain.toml`) with the `wasm32-unknown-unknown` target, and `python3` for the static preview server:
```bash
rustup target add wasm32-unknown-unknown
./scripts/build-web-sdk.sh --serve
```
Without `--serve` the script only writes the static client to `dist/web/`.

Two different addresses are involved:
- **Page address** — `http://localhost:8080/` is only a local static file server for `index.html`, `main.js` and `popgun_ffi.wasm`. It is not a game server.
- **Game endpoint** — your hosted PopGun server's WebTransport address from the PopGun Server Panel, passed as `wt=<YOUR_SERVER_HOST>:<WT_PORT>` (host and port only; the client adds `https://`).

Open `http://localhost:8080/?wt=<YOUR_SERVER_HOST>:<WT_PORT>&name=PlayerOne`. Your server must allow the page origin (`http://localhost:8080`); see the [tutorial](examples/web-threejs/docs/getting-started.md).

## What Is in This Repository

- `crates/sdk-ffi/` — Rust C ABI, also built for `wasm32-unknown-unknown`.
- `crates/{config,protocol,net,sim,spatial}/` & `crates/rules-*/` — shared protocol and deterministic simulation code.
- `examples/web-threejs/` — `index.html`, `main.js` and the [tutorial](examples/web-threejs/docs/getting-started.md).
- `scripts/build-web-sdk.sh` — builds `popgun_ffi.wasm` and stages the client.

## License

All source code in this repository is licensed under the **MIT License** (see [`LICENSE`](LICENSE)). Any bundled third-party demo assets follow their adjacent `CREDITS.txt` licenses.

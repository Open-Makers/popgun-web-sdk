import * as THREE from "three";

const EXPECTED_ABI_VERSION = 3;
const ENTITY_STRIDE = 48;
const NET_STATS_SIZE = 64;

const CH_RELIABLE = 0;
const CH_UNRELIABLE = 1;

const MAX_OUTBOUND_RELIABLE = 16 * 1024;
const MAX_OUTBOUND_DATAGRAM = 4 * 1024;
const MAX_INBOUND_FRAME = 1024 * 1024;
const MAX_INFLIGHT_DATAGRAMS = 4;

const FPS_FLAG_FIRE = 1 << 0;
const FPS_FLAG_JUMP = 1 << 1;
const FPS_FLAG_SPRINT = 1 << 2;
const TWO_PI = Math.PI * 2;
const EYE_HEIGHT = 1.6;

const WEAPON_NAMES = ["Flintlock (1)", "Cutlass (2)", "Blunderbuss (3)"];

window.addEventListener("pageshow", (ev) => {
  if (ev.persisted) {
    window.location.reload();
  }
});

const ui = {
  canvas: document.getElementById("viewport"),
  status: document.getElementById("hud-status"),
  player: document.getElementById("hud-player"),
  entities: document.getElementById("hud-entities"),
  net: document.getElementById("hud-net"),
  tick: document.getElementById("hud-tick"),
  vitals: document.getElementById("hud-vitals"),
  cam: document.getElementById("hud-cam"),
  banner: document.getElementById("compat-banner"),
  disconnectBtn: document.getElementById("btn-disconnect"),
};

function showBanner(msg) {
  ui.banner.style.display = "block";
  ui.banner.textContent = msg;
}

function parseHexBytes(hex) {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(clean)) {
    throw new Error("Invalid SHA-256 certificate hash (expected 64 hex chars)");
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function resolveCertHash(params) {
  const fromQuery = params.get("hash");
  if (fromQuery) {
    return parseHexBytes(fromQuery);
  }
  try {
    const resp = await fetch("./wt-cert.sha256", { cache: "no-store" });
    if (!resp.ok) {
      return null;
    }
    return parseHexBytes(await resp.text());
  } catch {
    return null;
  }
}

async function instantiateWasm(url) {
  const fetchPromise = fetch(url, { cache: "no-store" });
  if (typeof WebAssembly.instantiateStreaming === "function") {
    try {
      const { instance } = await WebAssembly.instantiateStreaming(fetchPromise, {});
      return instance.exports;
    } catch {
      const resp = await fetch(url, { cache: "no-store" });
      const bytes = await resp.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return instance.exports;
    }
  }
  const resp = await fetchPromise;
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return instance.exports;
}

function parseVec3Array(raw) {
  const m = raw.match(/^\[\s*([^,\]]+)\s*,\s*([^,\]]+)\s*,\s*([^,\]]+)\s*\]$/);
  if (!m) return null;
  const vals = [Number(m[1]), Number(m[2]), Number(m[3])];
  return vals.every(Number.isFinite) ? vals : null;
}

// Tiny line-based parser for FPS .toml maps (half_extent + [[obstacles]] min/max).
function parseFpsMapToml(text) {
  let halfExtent = null;
  const obstacles = [];
  let current = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line === "[[obstacles]]") {
      current = { min: null, max: null };
      obstacles.push(current);
      continue;
    }
    if (line.startsWith("[")) {
      current = null;
      continue;
    }
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (current) {
      if (key === "min") current.min = parseVec3Array(val);
      if (key === "max") current.max = parseVec3Array(val);
    } else if (key === "half_extent") {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) halfExtent = n;
    }
  }

  if (halfExtent === null) return null;
  const validObstacles = obstacles.filter((o) => o.min && o.max);
  return { halfExtent, obstacles: validObstacles };
}

function renderArenaGeometry(arenaGroup, floor, map) {
  while (arenaGroup.children.length > 0) {
    arenaGroup.remove(arenaGroup.children[0]);
  }
  const size = map.halfExtent * 2;
  floor.geometry.dispose();
  floor.geometry = new THREE.PlaneGeometry(size, size);

  const grid = new THREE.GridHelper(
    size,
    Math.max(4, Math.round(size / 2)),
    0x30435c,
    0x1f2c3d,
  );
  grid.position.y = 0.01;
  arenaGroup.add(grid);

  const obstacleMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.75,
    metalness: 0.1,
  });
  const addBox = (min, max, mat) => {
    const sx = max[0] - min[0];
    const sy = max[1] - min[1];
    const sz = max[2] - min[2];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    mesh.position.set(
      (min[0] + max[0]) * 0.5,
      (min[1] + max[1]) * 0.5,
      (min[2] + max[2]) * 0.5,
    );
    arenaGroup.add(mesh);
  };

  for (const obs of map.obstacles) {
    addBox(obs.min, obs.max, obstacleMat);
  }

  const h = map.halfExtent;
  const wallMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.9 });
  const wallSpecs = [
    [[-h - 0.2, 0, -h], [-h + 0.2, 2.2, h]],
    [[h - 0.2, 0, -h], [h + 0.2, 2.2, h]],
    [[-h, 0, -h - 0.2], [h, 2.2, -h + 0.2]],
    [[-h, 0, h - 0.2], [h, 2.2, h + 0.2]],
  ];
  for (const [min, max] of wallSpecs) {
    addBox(min, max, wallMat);
  }
}

function createScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1017);
  scene.fog = new THREE.Fog(0x0b1017, 35, 110);

  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    0.1,
    250,
  );
  camera.rotation.order = "YXZ";
  camera.position.set(0, 6, 18);

  scene.add(new THREE.HemisphereLight(0x9ecbff, 0x1f2937, 0.85));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
  dirLight.position.set(18, 32, 14);
  scene.add(dirLight);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80),
    new THREE.MeshStandardMaterial({ color: 0x161f2c, roughness: 0.92 }),
  );
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const arenaGroup = new THREE.Group();
  scene.add(arenaGroup);

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  return { renderer, scene, camera, arenaGroup, floor };
}

function makePlayerActor(isOwn, team) {
  const group = new THREE.Group();
  const bodyColor = isOwn
    ? 0x3fb950
    : team === 1
      ? 0x58a6ff
      : team === 2
        ? 0xf85149
        : 0xd29922;

  const mat = new THREE.MeshStandardMaterial({
    color: bodyColor,
    roughness: 0.45,
    metalness: 0.15,
  });
  // Capsule radius 0.35m, total standing height 1.80m (cylinder 1.10m + 2 * 0.35m caps).
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.35, 1.1, 6, 12), mat);
  body.position.y = 0.9;
  group.add(body);

  const barrel = new THREE.Mesh(
    new THREE.BoxGeometry(0.1, 0.1, 0.65),
    new THREE.MeshStandardMaterial({ color: 0xe6edf3, roughness: 0.3 }),
  );
  barrel.position.set(0.22, 1.45, -0.35);
  group.add(barrel);

  return { group, mat, barrel, lastShotSeq: null, flashUntil: 0 };
}

async function main() {
  if (typeof WebTransport === "undefined") {
    ui.status.textContent = "WebTransport unsupported";
    showBanner(
      "WebTransport (QUIC/HTTP3 over UDP) is not available in this browser context. " +
        "Use Chromium/Chrome/Edge out of the box, Firefox with network.webtransport.enabled, " +
        "or Safari 26.4+ over a secure context.",
    );
    return;
  }

  const params = new URLSearchParams(window.location.search);
  const wtAddr = params.get("wt") || "127.0.0.1:4433";
  const wasmUrl = params.get("wasm") || "./popgun_ffi.wasm";
  const playerName =
    params.get("name") || `Web-${Math.floor(100 + Math.random() * 900)}`;

  const { renderer, scene, camera, arenaGroup, floor } = createScene(ui.canvas);
  const actors = new Map();
  let mapLoadStarted = false;

  let yaw = 0;
  let pitch = 0;
  let thirdPerson = false;
  let selectedWeapon = 1; // 1 = Flintlock, 2 = Cutlass, 3 = Blunderbuss
  let mouseDown = false;
  const keys = new Set();

  ui.canvas.addEventListener("click", () => {
    if (document.pointerLockElement !== ui.canvas) {
      Promise.resolve(ui.canvas.requestPointerLock?.()).catch(() => {});
    }
  });
  window.addEventListener("mousemove", (ev) => {
    if (document.pointerLockElement !== ui.canvas) return;
    yaw = (yaw + ev.movementX * 0.0022) % TWO_PI;
    if (yaw < 0) yaw += TWO_PI;
    pitch = Math.max(-1.55, Math.min(1.55, pitch - ev.movementY * 0.0022));
  });
  window.addEventListener("mousedown", (ev) => {
    if (ev.button === 0 && document.pointerLockElement === ui.canvas) {
      mouseDown = true;
    }
  });
  window.addEventListener("mouseup", (ev) => {
    if (ev.button === 0) mouseDown = false;
  });
  window.addEventListener("blur", () => {
    keys.clear();
    mouseDown = false;
  });
  window.addEventListener("keydown", (ev) => {
    keys.add(ev.code);
    if (ev.code === "Digit1") selectedWeapon = 1;
    if (ev.code === "Digit2") selectedWeapon = 2;
    if (ev.code === "Digit3") selectedWeapon = 3;
    if (ev.code === "KeyV" && !ev.repeat) thirdPerson = !thirdPerson;
  });
  window.addEventListener("keyup", (ev) => {
    keys.delete(ev.code);
  });

  ui.status.textContent = "loading WASM…";
  const wasm = await instantiateWasm(wasmUrl);

  if (wasm.popgun_abi_version() !== EXPECTED_ABI_VERSION) {
    throw new Error(`Unexpected Popgun ABI version: ${wasm.popgun_abi_version()}`);
  }
  if (
    wasm.popgun_entity_size() !== ENTITY_STRIDE ||
    wasm.popgun_net_stats_size() !== NET_STATS_SIZE
  ) {
    throw new Error("Popgun ABI struct size mismatch");
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let client = wasm.popgun_client_create();
  if (!client) {
    throw new Error("popgun_client_create returned null");
  }

  const strCap = 256;
  let strPtr = wasm.popgun_alloc(strCap, 1);
  let chPtr = wasm.popgun_alloc(1, 1);
  let txCap = MAX_OUTBOUND_RELIABLE;
  let txPtr = wasm.popgun_alloc(txCap, 1);
  let rxCap = 64 * 1024;
  let rxPtr = wasm.popgun_alloc(rxCap, 1);
  let statsPtr = wasm.popgun_alloc(NET_STATS_SIZE, 8);
  let entityCap = 128;
  let entityPtr = wasm.popgun_alloc(entityCap * ENTITY_STRIDE, 8);

  if (!strPtr || !chPtr || !txPtr || !rxPtr || !statsPtr || !entityPtr) {
    throw new Error("popgun_alloc failed to allocate scratch buffers");
  }

  const writeCString = (text) => {
    const encoded = encoder.encode(text);
    const len = Math.min(encoded.byteLength, strCap - 1);
    const dst = new Uint8Array(wasm.memory.buffer, strPtr, strCap);
    dst.set(encoded.subarray(0, len), 0);
    dst[len] = 0;
  };

  const readStatusString = (fn) => {
    const len = fn(client, strPtr, strCap);
    if (!len) return "";
    return decoder.decode(new Uint8Array(wasm.memory.buffer, strPtr, len));
  };

  const ensureRxCap = (needed) => {
    if (needed <= rxCap) return;
    let nextCap = rxCap;
    while (nextCap < needed) nextCap *= 2;
    if (nextCap > MAX_INBOUND_FRAME) nextCap = MAX_INBOUND_FRAME;
    const nextPtr = wasm.popgun_alloc(nextCap, 1);
    if (!nextPtr) throw new Error("popgun_alloc failed growing rx buffer");
    wasm.popgun_free(rxPtr, rxCap, 1);
    rxPtr = nextPtr;
    rxCap = nextCap;
  };

  const pushPacketToWasm = (channel, bytes) => {
    if (!client || bytes.byteLength === 0 || bytes.byteLength > MAX_INBOUND_FRAME) {
      return;
    }
    ensureRxCap(bytes.byteLength);
    // Always construct a fresh view because prior WASM calls may grow memory.
    new Uint8Array(wasm.memory.buffer, rxPtr, bytes.byteLength).set(bytes);
    wasm.popgun_client_push_packet(client, channel, rxPtr, bytes.byteLength);
  };

  // Must set rules_name = "fps" BEFORE connect_pump() because WASM is built with genre-fps only.
  writeCString("fps");
  if (wasm.popgun_client_set_rules_name(client, strPtr) !== 1) {
    throw new Error("popgun_client_set_rules_name('fps') failed");
  }
  writeCString(playerName);
  if (wasm.popgun_client_set_player_name(client, strPtr) !== 1) {
    throw new Error("popgun_client_set_player_name failed");
  }

  ui.status.textContent = `connecting QUIC ${wtAddr}…`;
  const hashBytes = await resolveCertHash(params);
  const wtOpts = hashBytes
    ? { serverCertificateHashes: [{ algorithm: "sha-256", value: hashBytes }] }
    : {};

  const wt = new WebTransport(`https://${wtAddr}`, wtOpts);
  await wt.ready;

  const bi = await wt.createBidirectionalStream();
  const biWriter = bi.writable.getWriter();
  const dgWriter = wt.datagrams.writable.getWriter();

  let transportOpen = true;
  let closing = false;
  let hadSession = false;
  let biWriteChain = Promise.resolve();
  let dgInFlight = 0;

  const enqueueReliable = (payloadCopy) => {
    if (!transportOpen || payloadCopy.byteLength > MAX_OUTBOUND_RELIABLE) return;
    const framed = new Uint8Array(4 + payloadCopy.byteLength);
    new DataView(framed.buffer).setUint32(0, payloadCopy.byteLength, true);
    framed.set(payloadCopy, 4);
    biWriteChain = biWriteChain
      .then(() => biWriter.write(framed))
      .catch(() => {});
  };

  const sendDatagram = (payloadCopy) => {
    if (
      !transportOpen ||
      payloadCopy.byteLength > MAX_OUTBOUND_DATAGRAM ||
      dgInFlight >= MAX_INFLIGHT_DATAGRAMS
    ) {
      return;
    }
    dgInFlight += 1;
    dgWriter
      .write(payloadCopy)
      .catch(() => {})
      .finally(() => {
        dgInFlight -= 1;
      });
  };

  const drainOutbound = () => {
    if (!client || !transportOpen) return;
    while (true) {
      const n = wasm.popgun_client_pop_packet(client, chPtr, txPtr, txCap);
      if (n === 0) break;
      if (n < 0) {
        if (n === -2147483648) break;
        const needed = -n;
        if (needed > MAX_OUTBOUND_RELIABLE) break;
        const nextPtr = wasm.popgun_alloc(needed, 1);
        if (!nextPtr) break;
        wasm.popgun_free(txPtr, txCap, 1);
        txPtr = nextPtr;
        txCap = needed;
        continue;
      }
      const ch = new DataView(wasm.memory.buffer, chPtr, 1).getUint8(0);
      const copy = new Uint8Array(wasm.memory.buffer, txPtr, n).slice();
      if (ch === CH_RELIABLE) {
        enqueueReliable(copy);
      } else if (ch === CH_UNRELIABLE) {
        sendDatagram(copy);
      }
    }
  };

  const freeWasmResources = () => {
    if (!client) return;
    wasm.popgun_client_destroy(client);
    client = 0;
    wasm.popgun_free(strPtr, strCap, 1);
    wasm.popgun_free(chPtr, 1, 1);
    wasm.popgun_free(txPtr, txCap, 1);
    wasm.popgun_free(rxPtr, rxCap, 1);
    wasm.popgun_free(statsPtr, NET_STATS_SIZE, 8);
    wasm.popgun_free(entityPtr, entityCap * ENTITY_STRIDE, 8);
    strPtr = chPtr = txPtr = rxPtr = statsPtr = entityPtr = 0;
  };

  const shutdownSession = async (sendLeave, reasonText) => {
    if (closing) return;
    closing = true;
    if (reasonText) {
      ui.status.textContent = reasonText;
    }
    if (client) {
      wasm.popgun_client_disconnect(client);
      if (sendLeave && transportOpen) {
        drainOutbound();
      }
    }
    const flushPromise = sendLeave && transportOpen ? biWriteChain : Promise.resolve();
    transportOpen = false;
    await Promise.race([
      flushPromise.then(() => biWriter.close()).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    try {
      wt.close();
    } catch {
      // Ignore already-closed transport.
    }
    freeWasmResources();
  };

  // Queue and flush SetPlayerName + Hello immediately (do not wait for rAF in background tabs).
  if (wasm.popgun_client_connect_pump(client) !== 1) {
    throw new Error("popgun_client_connect_pump failed");
  }
  wasm.popgun_client_poll(client, 0);
  drainOutbound();

  // Inbound loop 1: length-prefixed [u32 LE len][payload] reliable stream.
  (async () => {
    const reader = bi.readable.getReader();
    let acc = new Uint8Array(64 * 1024);
    let readOff = 0;
    let writeOff = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (writeOff + value.byteLength > acc.byteLength) {
          const unread = writeOff - readOff;
          if (unread + value.byteLength <= acc.byteLength) {
            acc.copyWithin(0, readOff, writeOff);
            readOff = 0;
            writeOff = unread;
          } else {
            let nextCap = acc.byteLength * 2;
            while (nextCap < unread + value.byteLength) nextCap *= 2;
            const grown = new Uint8Array(nextCap);
            grown.set(acc.subarray(readOff, writeOff), 0);
            acc = grown;
            readOff = 0;
            writeOff = unread;
          }
        }
        acc.set(value, writeOff);
        writeOff += value.byteLength;

        while (writeOff - readOff >= 4) {
          const frameLen = new DataView(
            acc.buffer,
            acc.byteOffset + readOff,
            4,
          ).getUint32(0, true);
          if (frameLen === 0 || frameLen > MAX_INBOUND_FRAME) {
            void shutdownSession(false, "protocol error: invalid reliable frame size");
            return;
          }
          if (writeOff - readOff < 4 + frameLen) break;
          const payload = acc.subarray(readOff + 4, readOff + 4 + frameLen);
          pushPacketToWasm(CH_RELIABLE, payload);
          readOff += 4 + frameLen;
        }
        if (readOff === writeOff) {
          readOff = 0;
          writeOff = 0;
        }
      }
    } catch {
      // Closed or reset with WebTransport session.
    }
  })();

  // Inbound loop 2: QUIC datagrams -> Unreliable channel.
  (async () => {
    const reader = wt.datagrams.readable.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          pushPacketToWasm(CH_UNRELIABLE, value);
        }
      }
    } catch {
      // Closed with WebTransport session.
    }
  })();

  // Inbound loop 3: server-opened unidirectional streams for oversized unreliable snapshots.
  const consumeUniSnapshot = async (stream) => {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    let expectedLen = null;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        chunks.push(value);
        total += value.byteLength;
        if (expectedLen === null && total >= 4) {
          const header = new Uint8Array(4);
          let copied = 0;
          for (const c of chunks) {
            const take = Math.min(4 - copied, c.byteLength);
            header.set(c.subarray(0, take), copied);
            copied += take;
            if (copied === 4) break;
          }
          expectedLen = new DataView(header.buffer).getUint32(0, true);
          if (expectedLen === 0 || expectedLen > MAX_INBOUND_FRAME) return;
        }
        if (expectedLen !== null && total > 4 + expectedLen) return;
      }
      if (expectedLen === null || total !== 4 + expectedLen) return;
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      pushPacketToWasm(CH_UNRELIABLE, merged.subarray(4));
    } catch {
      // Preempted via RESET_STREAM on congestion — drop partial snapshot silently.
    }
  };

  (async () => {
    const reader = wt.incomingUnidirectionalStreams.getReader();
    try {
      while (true) {
        const { value: stream, done } = await reader.read();
        if (done) break;
        if (stream) {
          void consumeUniSnapshot(stream);
        }
      }
    } catch {
      // Closed with WebTransport session.
    }
  })();

  wt.closed
    .then(() => shutdownSession(false, "disconnected"))
    .catch(() => shutdownSession(false, "connection closed"));

  ui.disconnectBtn.addEventListener("click", () => {
    void shutdownSession(true, "disconnected");
  });
  window.addEventListener("pagehide", () => {
    void shutdownSession(true, "disconnected");
  });

  let lastStepMs = performance.now();

  const stepNetwork = (nowMs) => {
    if (!client || closing) return null;
    const dt = Math.min(0.1, Math.max(0.0, (nowMs - lastStepMs) * 0.001));
    lastStepMs = nowMs;

    const fwd =
      (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0) -
      (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0);
    const right =
      (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) -
      (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);

    let buttons = 0;
    if (mouseDown) buttons |= FPS_FLAG_FIRE;
    if (keys.has("Space")) buttons |= FPS_FLAG_JUMP;
    if (keys.has("ShiftLeft") || keys.has("ShiftRight")) buttons |= FPS_FLAG_SPRINT;

    const yawMrad = Math.max(0, Math.min(6283, Math.round(yaw * 1000)));
    const pitchMrad = Math.max(-1550, Math.min(1550, Math.round(pitch * 1000)));

    wasm.popgun_client_set_fps_input(
      client,
      fwd * 127,
      right * 127,
      yawMrad,
      pitchMrad,
      buttons,
      selectedWeapon,
      1,
    );
    wasm.popgun_client_poll(client, dt);
    drainOutbound();

    if (wasm.popgun_client_get_net_stats(client, statsPtr) !== 1) return null;
    const sv = new DataView(wasm.memory.buffer, statsPtr, NET_STATS_SIZE);
    const stats = {
      rttMs: sv.getFloat64(0, true),
      loss: sv.getFloat64(8, true),
      rxKbps: sv.getFloat64(16, true),
      txKbps: sv.getFloat64(24, true),
      snapHz: sv.getFloat64(32, true),
      inHz: sv.getFloat64(40, true),
      tick: sv.getUint32(48, true),
      serverHz: sv.getUint16(52, true),
      connected: sv.getUint8(54) !== 0,
      connecting: sv.getUint8(55) !== 0,
    };

    if (stats.connected || stats.connecting) {
      hadSession = true;
    } else if (hadSession && !closing) {
      const statusMsg = readStatusString(wasm.popgun_client_get_status_text);
      void shutdownSession(true, statusMsg || "session ended");
      return null;
    }

    if (stats.connected && !mapLoadStarted) {
      mapLoadStarted = true;
      const mapUrl = wasm.popgun_client_get_map_file_url
        ? readStatusString(wasm.popgun_client_get_map_file_url)
        : "";
      if (!mapUrl) {
        showBanner("Map geometry unavailable (server did not announce a FastDL map URL).");
      } else {
        void (async () => {
          try {
            const resp = await fetch(mapUrl, { cache: "no-store" });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const bytes = new Uint8Array(await resp.arrayBuffer());
            if (!client || closing) return;
            if (wasm.popgun_client_verify_map_file) {
              const ptr = wasm.popgun_alloc(bytes.byteLength, 1);
              if (!ptr) throw new Error("popgun_alloc failed for map file");
              try {
                new Uint8Array(wasm.memory.buffer, ptr, bytes.byteLength).set(bytes);
                if (wasm.popgun_client_verify_map_file(client, ptr, bytes.byteLength) !== 0) {
                  throw new Error("map file SHA-256 verification failed");
                }
              } finally {
                wasm.popgun_free(ptr, bytes.byteLength, 1);
              }
            }
            const parsed = parseFpsMapToml(decoder.decode(bytes));
            if (!parsed) {
              showBanner(`Map geometry unavailable for non-TOML map (${mapUrl}).`);
              return;
            }
            renderArenaGeometry(arenaGroup, floor, parsed);
          } catch (err) {
            showBanner(`Map geometry unavailable (${err.message}).`);
          }
        })();
      }
    }
    return stats;
  };

  // Keep PacketPump drained and heartbeats flowing while the browser tab is hidden.
  const bgTimer = setInterval(() => {
    if (closing) {
      clearInterval(bgTimer);
      return;
    }
    if (document.hidden) {
      stepNetwork(performance.now());
    }
  }, 50);

  const renderFrame = (nowMs) => {
    if (!closing && client) {
      const stats = stepNetwork(nowMs);
      if (stats && client) {
        let count = wasm.popgun_client_get_entities(client, entityPtr, entityCap);
        while (count === entityCap && entityCap < 4096) {
          const nextCap = entityCap * 2;
          const nextPtr = wasm.popgun_alloc(nextCap * ENTITY_STRIDE, 8);
          if (!nextPtr) break;
          wasm.popgun_free(entityPtr, entityCap * ENTITY_STRIDE, 8);
          entityPtr = nextPtr;
          entityCap = nextCap;
          count = wasm.popgun_client_get_entities(client, entityPtr, entityCap);
        }

        const ev = new DataView(
          wasm.memory.buffer,
          entityPtr,
          count * ENTITY_STRIDE,
        );
        const seenIds = new Set();
        let ownEntity = null;

        for (let i = 0; i < count; i++) {
          const off = i * ENTITY_STRIDE;
          const id = ev.getBigUint64(off + 0, true);
          const x = ev.getFloat32(off + 8, true);
          const y = ev.getFloat32(off + 12, true);
          const z = ev.getFloat32(off + 16, true);
          const entYaw = ev.getFloat32(off + 20, true);
          const entPitch = ev.getFloat32(off + 24, true);
          const hp = ev.getFloat32(off + 28, true);
          const shield = ev.getFloat32(off + 32, true);
          const team = ev.getUint8(off + 40);
          const alive = ev.getUint8(off + 41) !== 0;
          const isOwn = ev.getUint8(off + 42) !== 0;
          const shotSeq = ev.getUint8(off + 44);

          seenIds.add(id);
          let actor = actors.get(id);
          if (!actor) {
            actor = makePlayerActor(isOwn, team);
            scene.add(actor.group);
            actors.set(id, actor);
          }

          actor.group.position.set(x, y, z);
          actor.group.rotation.y = -entYaw;
          actor.barrel.rotation.x = entPitch;
          actor.group.visible = alive && (!isOwn || thirdPerson);

          if (actor.lastShotSeq !== null && actor.lastShotSeq !== shotSeq) {
            actor.flashUntil = nowMs + 90;
          }
          actor.lastShotSeq = shotSeq;
          actor.mat.emissive.setHex(nowMs < actor.flashUntil ? 0xffb703 : 0x000000);

          if (isOwn) {
            ownEntity = { x, y, z, hp, shield, alive };
          }
        }

        for (const [id, actor] of actors) {
          if (!seenIds.has(id)) {
            scene.remove(actor.group);
            actors.delete(id);
          }
        }

        camera.rotation.y = -yaw;
        camera.rotation.x = pitch;
        if (ownEntity) {
          if (thirdPerson) {
            const fwdX = Math.sin(yaw);
            const fwdZ = -Math.cos(yaw);
            camera.position.set(
              ownEntity.x - fwdX * 4.5,
              ownEntity.y + 2.6,
              ownEntity.z - fwdZ * 4.5,
            );
          } else {
            camera.position.set(ownEntity.x, ownEntity.y + EYE_HEIGHT, ownEntity.z);
          }
          ui.vitals.textContent = ownEntity.alive
            ? `${Math.round(ownEntity.hp)} HP / ${Math.round(ownEntity.shield)} AP`
            : "RESPAWNING…";
        }

        const pid = wasm.popgun_client_get_player_id(client);
        const mapName = readStatusString(wasm.popgun_client_get_map_name) || "arena";
        const statusText = readStatusString(wasm.popgun_client_get_status_text);

        ui.status.textContent = stats.connected
          ? "connected (QUIC)"
          : statusText || "handshaking…";
        ui.player.textContent = `#${pid || "—"} · ${mapName}`;
        ui.entities.textContent = String(count);
        ui.net.textContent = `${stats.rttMs.toFixed(1)} ms · ${stats.snapHz.toFixed(0)} Hz`;
        ui.tick.textContent = `${stats.tick} (${stats.serverHz} Hz · ↓${stats.rxKbps.toFixed(1)} ↑${stats.txKbps.toFixed(1)} kbps)`;
        ui.cam.textContent = `${thirdPerson ? "3P" : "1P"} · ${WEAPON_NAMES[selectedWeapon - 1]}`;
      }
    }
    renderer.render(scene, camera);
    if (!closing) {
      requestAnimationFrame(renderFrame);
    }
  };

  requestAnimationFrame(renderFrame);
}

main().catch((err) => {
  ui.status.textContent = "error";
  showBanner(`Failed to start WebTransport client: ${err?.message || err}`);
});

// Remote-control input rules in the main process (CLAUDE.md §7): what reaches SendInput. remote.ts runs
// for real; Electron and the native module are stand-ins that record the calls. Run: pnpm test
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const calls = [];
const world = globalThis.__world = { target: { kind: "window", hwnd: 7 }, rect: { x: 100, y: 200, width: 1000, height: 500 }, idle: Infinity, foreground: 7, ipc: {} };
globalThis.__native = {
  inputMove: (x, y) => calls.push(["move", x, y]),
  inputButton: (b, d) => calls.push(["button", b, d]),
  inputWheel: (dx, dy) => calls.push(["wheel", dx, dy]),
  inputKey: (vk, d) => calls.push(["key", vk, d]),
  inputGuardStart() {}, inputGuardStop() {},
  physicalIdleMs: () => world.idle,
  windowRect: () => world.rect,
  foregroundWindow: () => world.foreground,
};
const stubs = {
  electron: `
    const w = globalThis.__world;
    export class BrowserWindow { setIgnoreMouseEvents(){} setAlwaysOnTop(){} setVisibleOnAllWorkspaces(){} setContentProtection(){} async loadURL(){} once(){} isDestroyed(){return false} destroy(){} showInactive(){} }
    export const globalShortcut = { register(){}, unregister(){} };
    export const ipcMain = { handle: (n, f) => (w.ipc[n] = f), on: (n, f) => (w.ipc[n] = f) };
    const d = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
    export const screen = { getAllDisplays: () => [d], getPrimaryDisplay: () => d, dipToScreenRect: (_, r) => r, screenToDipRect: (_, r) => r };`,
  "./media": `
    export const native = globalThis.__native;
    export const currentShareTarget = () => globalThis.__world.target;
    export const vkFromCode = () => 65;`,
};
const out = await build({
  entryPoints: [fileURLToPath(new URL("../src/main/remote.ts", import.meta.url))], bundle: true, write: false, format: "esm", platform: "node", logLevel: "warning",
  plugins: [{ name: "stubs", setup(b) {
    b.onResolve({ filter: /^(electron|\.\/media)$/ }, (a) => ({ path: a.path, namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: stubs[a.path] }));
  } }],
});
const { registerRemoteIpc } = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].contents).toString("base64"));
registerRemoteIpc();
const sender = { once() {}, isDestroyed: () => false, send() {} };
const begin = () => { calls.length = 0; assert.equal(world.ipc["remote:begin"]({ sender }, "x").ok, true); };
const input = (...ev) => { calls.length = 0; world.ipc["remote:input"]({ sender }, ev); return JSON.stringify(calls); };
const down = { k: "b", b: 0, d: true }, up = { k: "b", b: 0, d: false }, mid = { k: "m", x: 0.5, y: 0.5 };
const ok = (m) => console.log("  ✓", m);

begin();
assert.equal(input(down, up), "[]");
ok("no click before the controller pointed anywhere");
assert.equal(input(mid, down, up), JSON.stringify([["move", 600, 450], ["move", 600, 450], ["button", 0, true], ["button", 0, false]]));
ok("a click lands where the controller points, inside the window");
world.rect = null; // minimised
assert.equal(input(down, up, mid, { k: "w", dx: 0, dy: 120 }), "[]");
ok("nothing is clicked or scrolled while the shared window is minimised");
world.rect = { x: 0, y: 0, width: 200, height: 100 }; // back, elsewhere
assert.equal(input(down), JSON.stringify([["move", 100, 50], ["button", 0, true]]));
world.rect = null;
assert.equal(input(up), JSON.stringify([["button", 0, false]]));
ok("restored: clicks follow the window; a held button is still released");
world.idle = 100;
world.rect = { x: 0, y: 0, width: 200, height: 100 };
assert.equal(input(mid, down), "[]");
ok("the streamer's own input wins");
world.ipc["remote:end"]();
world.idle = Infinity;
world.target = { kind: "screen", displayId: "1" };
begin();
assert.equal(input(mid, down, up), JSON.stringify([["move", 960, 540], ["move", 960, 540], ["button", 0, true], ["button", 0, false]]));
ok("whole monitor: unchanged");
console.log("\nREMOTE INPUT PASS");

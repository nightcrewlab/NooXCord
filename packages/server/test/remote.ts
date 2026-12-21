// Remote-control rules on the host (CLAUDE.md §7.3): request/grant/input/stop; viewers by role (browsers too),
// only desktop streamers controllable; browser screen share; P2P signalling relay.
// Run: pnpm --filter @nooxcord/server test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { P, type AuthResponse, type Events, type GuildState, type MethodName, type VoiceJoinResult, type VoiceState } from "@nooxcord/shared";
import { startHost } from "../src/index";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nx-remote-"));
const host = await startHost({ dataDir, port: 0 });
const base = `http://127.0.0.1:${host.port}`;
let passed = 0;
const ok = (m: string) => { passed++; console.log("  ✓", m); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post<T>(p: string, body: unknown): Promise<T> {
  const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (await r.json()) as T;
}

class Client {
  ws!: WebSocket;
  events: { e: string; d: unknown }[] = [];
  id = "";
  private seq = 0;
  private pending = new Map<number, (f: { ok: boolean; d?: unknown; e?: { code: string; msg: string } }) => void>();
  constructor(private token: string, private client: "desktop" | "web") {}
  connect(): Promise<void> {
    return new Promise((resolve) => {
      this.ws = new WebSocket(base.replace("http", "ws") + "/ws");
      this.ws.on("open", () => this.ws.send(JSON.stringify({ t: "auth", d: { token: this.token, client: this.client } })));
      this.ws.on("message", (raw) => {
        const f = JSON.parse(String(raw));
        if (f.t === "res") this.pending.get(f.id)?.(f);
        if (f.t === "evt") {
          this.events.push({ e: f.e, d: f.d });
          if (f.e === "ready") { this.id = (f.d as Events["ready"]).user.id; resolve(); }
        }
      });
    });
  }
  call<T = unknown>(m: MethodName, d: unknown): Promise<T> {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ t: "req", id, m, d }));
    return new Promise((res, rej) => this.pending.set(id, (f) => (f.ok ? res(f.d as T) : rej(Object.assign(new Error(f.e?.msg), { code: f.e?.code })))));
  }
  rc(to: string, ev: unknown[]) { this.ws.send(JSON.stringify({ t: "rc", to, ev })); }
  count(e: string) { return this.events.filter((x) => x.e === e).length; }
  async waitFor<T>(e: string, pred: (d: T) => boolean = () => true, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = this.events.find((x) => x.e === e && pred(x.d as T));
      if (hit) return hit.d as T;
      await sleep(20);
    }
    throw new Error(`timeout waiting for ${e}`);
  }
}

const rejects = async (p: Promise<unknown>, code: string) => {
  try { await p; } catch (e) { assert.equal((e as { code?: string }).code, code); return; }
  assert.fail(`expected ${code}`);
};

try {
  const reg = (n: string) => post<AuthResponse>("/api/auth/register", { nickname: n, email: `${n}@t.local`, password: "testtest123" });
  const [ra, rb, rw] = await Promise.all([reg("Yayinci"), reg("Izleyici"), reg("Tarayici")]);
  const rg = await post<AuthResponse>("/api/auth/guest", { nickname: "Misafir" });
  const A = new Client(ra.token, "desktop"), B = new Client(rb.token, "desktop"), W = new Client(rw.token, "web"), G = new Client(rg.token, "web");
  await Promise.all([A, B, W, G].map((c) => c.connect()));

  const gs = await A.call<GuildState>("guild.create", { name: "RC" });
  const vc = gs.channels.find((c) => c.kind === "voice")!.id;
  const inv = await A.call<{ code: string }>("invite.create", { guildId: gs.guild.id });
  for (const c of [B, W, G]) await c.call("invite.join", { code: inv.code });
  const joined = await A.call<VoiceJoinResult>("voice.join", { channelId: vc });
  assert.equal(joined.peers.length, 0);
  assert.ok(joined.iceServers.length > 0);
  const joinedB = await B.call<VoiceJoinResult>("voice.join", { channelId: vc });
  assert.deepEqual(joinedB.peers.map((p) => p.userId), [A.id]);
  for (const c of [W, G]) await c.call("voice.join", { channelId: vc });
  ok("voice.join lists who is already there and the ICE servers");

  // --- P2P signalling: relayed only between two people in the same channel ---
  await A.call("rtc.signal", { to: B.id, gen: 1, description: { type: "offer", sdp: "v=0 test" } });
  const sig = await B.waitFor<Events["rtc.signal"]>("rtc.signal", (d) => d.from === A.id);
  assert.equal(sig.description?.sdp, "v=0 test");
  assert.equal(sig.gen, 1);
  await B.call("rtc.signal", { to: A.id, gen: 1, candidate: { candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host", sdpMid: "0", sdpMLineIndex: 0 } });
  const cand = await A.waitFor<Events["rtc.signal"]>("rtc.signal", (d) => d.from === B.id);
  assert.equal(cand.candidate?.sdpMid, "0");
  await A.call("rtc.signal", { to: "nobody-here", gen: 1, candidate: null }); // left meanwhile: ignored
  await rejects(A.call("rtc.signal", { to: B.id, gen: 1, description: { type: "pranswer", sdp: "x" } }), "bad_request");
  const outsider = new Client((await reg("Disarida")).token, "desktop");
  await outsider.connect();
  await rejects(outsider.call("rtc.signal", { to: A.id, gen: 1, candidate: null }), "bad_request");
  outsider.ws.close();
  ok("rtc.signal reaches the other person; strangers and bad descriptions rejected");

  // Everyone's round trip to the host, for the ping chip: relayed to the others in the channel only.
  await A.call("voice.ping", { ms: 42 });
  const ping = await B.waitFor<Events["voice.ping"]>("voice.ping", (d) => d.userId === A.id);
  assert.equal(ping.ms, 42);
  await A.call("voice.ping", { ms: 900 }); // right after the last one: dropped, not an error
  await rejects(A.call("voice.ping", { ms: 0 }), "bad_request");
  await rejects(A.call("voice.ping", { ms: 12.5 }), "bad_request");
  ok("voice.ping reaches the others in the channel; too frequent ones are dropped");

  // Camera state (media itself is P2P): guests may turn it on (VIDEO by default).
  const cam = await G.call<VoiceState>("voice.update", { camera: true });
  assert.equal(cam.camera, true);
  await A.waitFor<VoiceState>("voice.state", (v) => v.userId === G.id && v.camera);
  await G.call("voice.update", { camera: false });
  ok("camera on/off reaches everyone");

  const live = await A.call<VoiceState>("stream.start", { width: 1280, height: 720, fps: 30, audio: false, codec: "video/h264" });
  assert.equal(live.stream?.codec, "video/h264");
  assert.equal(live.stream?.controllable, true);
  for (const c of [B, W, G]) await c.call("stream.watch", { userId: A.id, watching: true });
  ok("streamer live (controllable), three viewers");

  await rejects(B.call("remote.request", { userId: B.id }), "not_found");
  await rejects(A.call("remote.request", { userId: A.id }), "bad_request");
  await rejects(G.call("remote.request", { userId: A.id }), "forbidden");
  await rejects(A.call("remote.respond", { userId: G.id, allow: true }), "forbidden");
  ok("a guest without a role granting it can neither ask for nor be given control");

  // A browser viewer with the permission (registered member) may ask; the streamer sees it.
  await W.call("remote.request", { userId: A.id });
  await A.waitFor<Events["remote.request"]>("remote.request", (d) => d.userId === W.id);
  // The host gives the guest an explicit role with the bit: now they may ask too.
  const role = await A.call<{ id: string }>("role.create", { guildId: gs.guild.id, name: "Kontrol", perms: P.REQUEST_REMOTE_CONTROL });
  await A.call("member.setRoles", { guildId: gs.guild.id, userId: G.id, roleIds: [role.id] });
  await G.waitFor<{ myPerms: number }>("perms.update", (d) => (d.myPerms & P.REQUEST_REMOTE_CONTROL) !== 0);
  await G.call("remote.request", { userId: A.id });
  await A.waitFor<Events["remote.request"]>("remote.request", (d) => d.userId === G.id);
  ok("browser viewers and guests may ask when a role grants it");

  await B.call("remote.request", { userId: A.id });
  await A.waitFor<Events["remote.request"]>("remote.request", (d) => d.userId === B.id);
  await rejects(B.call("remote.request", { userId: A.id }), "rate_limited");
  ok("request reaches the streamer (and is rate limited)");

  // Input before grant is dropped.
  B.rc(A.id, [{ k: "m", x: 0.5, y: 0.5 }]);
  await sleep(150);
  assert.equal(A.count("remote.input"), 0);

  await A.call("remote.respond", { userId: B.id, allow: true });
  await B.waitFor<Events["remote.answer"]>("remote.answer", (d) => d.allow);
  const st = await W.waitFor<VoiceState>("voice.state", (v) => v.userId === A.id && v.stream?.controllerId === B.id);
  assert.equal(st.stream!.controllerId, B.id);
  ok("grant: everyone sees who controls the stream");

  B.rc(A.id, [{ k: "m", x: 0.25, y: 0.75 }, { k: "b", b: 0, d: true }, { k: "b", b: 0, d: false }, { k: "k", c: "KeyA", d: true }]);
  const inp = await A.waitFor<Events["remote.input"]>("remote.input");
  assert.equal(inp.from, B.id);
  assert.equal(inp.ev.length, 4);
  // Bad frames and non-controllers are ignored.
  B.rc(A.id, [{ k: "m", x: 2, y: 0 }]);
  B.rc(A.id, [{ k: "k", c: "<script>", d: true }]);
  W.rc(A.id, [{ k: "m", x: 0.1, y: 0.1 }]);
  await sleep(200);
  assert.equal(A.count("remote.input"), 1);
  ok("controller input forwarded; invalid frames and other viewers dropped");

  await rejects(W.call("remote.stop", { streamerId: A.id }), "forbidden");
  await B.call("remote.stop", { streamerId: A.id });
  await W.waitFor<VoiceState>("voice.state", (v) => v.userId === A.id && !!v.stream && v.stream.controllerId === null);
  ok("controller can release; others cannot stop it");

  await A.call("remote.respond", { userId: B.id, allow: true });
  await W.waitFor<VoiceState>("voice.state", (v) => v.userId === A.id && v.stream?.controllerId === B.id && W.count("voice.state") > 0);
  await A.call("remote.stop", { streamerId: A.id });
  await sleep(100);
  await A.call("remote.respond", { userId: B.id, allow: true });
  await B.call("stream.watch", { userId: A.id, watching: false });
  const last = () => (W.events.filter((x) => x.e === "voice.state" && (x.d as VoiceState).userId === A.id).at(-1)!.d as VoiceState);
  await sleep(150);
  assert.equal(last().stream?.controllerId, null);
  ok("streamer revokes; stopping watching ends control");

  await B.call("stream.watch", { userId: A.id, watching: true });
  await A.call("remote.respond", { userId: B.id, allow: true });
  await A.call("stream.stop", {});
  await sleep(150);
  assert.equal(last().stream, null);
  B.rc(A.id, [{ k: "m", x: 0.5, y: 0.5 }]);
  await sleep(150);
  assert.equal(A.count("remote.input"), 1);
  ok("stream stop ends control; later input is dropped");

  // --- browser screen share: needs STREAM (guests only through a role), cannot be controlled ---
  await rejects(G.call("stream.start", { width: 1280, height: 720, fps: 15, audio: true }), "forbidden");
  const role2 = await A.call<{ id: string }>("role.create", { guildId: gs.guild.id, name: "Yayin", perms: P.STREAM });
  await A.call("member.setRoles", { guildId: gs.guild.id, userId: G.id, roleIds: [role.id, role2.id] });
  await G.waitFor<{ myPerms: number }>("perms.update", (d) => (d.myPerms & P.STREAM) !== 0);
  const gl = await G.call<VoiceState>("stream.start", { width: 1280, height: 720, fps: 15, audio: true });
  assert.equal(gl.stream?.controllable, false);
  await B.call("stream.watch", { userId: G.id, watching: true });
  await rejects(B.call("remote.request", { userId: G.id }), "forbidden");
  await G.call("stream.stop", {});
  ok("browser can screen share with a role; browser streams are not controllable");

  // --- direct messages ---
  const dm = await A.call<{ id: string; userIds: string[] }>("dm.open", { userId: B.id });
  assert.deepEqual([...dm.userIds].sort(), [A.id, B.id].sort());
  await B.waitFor<Events["dm.create"]>("dm.create", (d) => d.dm.id === dm.id);
  const again = await B.call<{ id: string }>("dm.open", { userId: A.id });
  assert.equal(again.id, dm.id);
  ok("dm.open creates one conversation per pair, both sides notified");

  await A.call("message.send", { channelId: dm.id, content: "selam" });
  await B.waitFor<{ channelId: string; content: string }>("message.create", (m) => m.channelId === dm.id && m.content === "selam");
  await sleep(100);
  assert.ok(!W.events.some((x) => x.e === "message.create" && (x.d as { channelId: string }).channelId === dm.id));
  await rejects(W.call("message.list", { channelId: dm.id }), "not_found");
  await rejects(W.call("message.send", { channelId: dm.id, content: "x" }), "not_found");
  assert.equal((await B.call<unknown[]>("message.list", { channelId: dm.id })).length, 1);
  ok("DM messages reach only the two members");

  await rejects(A.call("dm.open", { userId: A.id }), "bad_request");
  const rx = await reg("Yabanci");
  await rejects(A.call("dm.open", { userId: (await (async () => { const X = new Client(rx.token, "desktop"); await X.connect(); X.ws.close(); return X.id; })()) }), "forbidden");
  const gdm = await G.call<{ id: string }>("dm.open", { userId: A.id });
  assert.ok(gdm.id);
  await rejects(A.call("channel.delete", { channelId: dm.id }), "not_found");
  ok("no DMs to self or strangers; guests can DM co-members; DMs are not guild channels");

  const R = new Client(ra.token, "desktop");
  await R.connect();
  const ready = R.events.find((x) => x.e === "ready")!.d as Events["ready"];
  assert.equal(ready.dms.length, 2);
  assert.ok(ready.users.some((u) => u.id === G.id));
  R.ws.close();
  ok("ready payload lists DMs and their users");

  // Call timer: one start time for the channel, kept across a quick empty moment (a reconnect).
  const since = live.callSince;
  assert.ok(since > 0 && since <= Date.now());
  const mutedState = await B.call<VoiceState>("voice.update", { muted: true });
  assert.equal(mutedState.callSince, since);
  for (const c of [A, B, W, G]) await c.call("voice.leave", {}).catch(() => {});
  await A.call<VoiceJoinResult>("voice.join", { channelId: vc });
  const back = await A.call<VoiceState>("voice.update", { muted: false });
  assert.equal(back.callSince, since);
  await A.call("voice.leave", {});
  ok("call timer: same start for everyone, survives a quick rejoin");

  // A socket that breaks off (no closing handshake) keeps its seat: media is P2P, the call is still fine.
  const seatA = (await A.call<VoiceJoinResult>("voice.join", { channelId: vc })).state;
  await B.call<VoiceJoinResult>("voice.join", { channelId: vc });
  await A.call("stream.start", { width: 1280, height: 720, fps: 30, audio: false });
  await B.call("stream.watch", { userId: A.id, watching: true });
  const leavesBefore = B.count("voice.leave");
  A.ws.terminate();
  await sleep(300);
  assert.equal(B.count("voice.leave"), leavesBefore);
  const A2 = new Client(ra.token, "desktop");
  await A2.connect();
  const resumed = await A2.call<VoiceJoinResult>("voice.join", { channelId: vc, resume: true });
  assert.equal(resumed.resumed, true);
  assert.equal(resumed.state.joinedAt, seatA.joinedAt);
  assert.deepEqual(resumed.state.stream?.viewers, [B.id]);
  assert.deepEqual(resumed.peers.map((p) => p.userId), [B.id]);
  await A2.call("rtc.signal", { to: B.id, gen: 7, candidate: null }); // the session answers to the new socket
  assert.equal(B.count("voice.leave"), leavesBefore);
  A2.ws.close(1000); // a clean close ends it at once
  await B.waitFor<Events["voice.leave"]>("voice.leave", (d) => d.userId === A.id && B.count("voice.leave") > leavesBefore);
  const fresh = await B.call<VoiceJoinResult>("voice.join", { channelId: vc, resume: true }); // nothing to resume on the same socket
  assert.ok(!fresh.resumed);
  await B.call("voice.leave", {});
  ok("a broken socket keeps its voice session (stream, viewers) for the client to resume; a clean close ends it");

  for (const c of [A, B, W, G]) c.ws.close();
  await host.close();
  console.log(`\nREMOTE PASS (${passed} checks)`);
} catch (e) {
  console.error("\nREMOTE FAIL:", e);
  await host.close().catch(() => {});
  process.exitCode = 1;
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}

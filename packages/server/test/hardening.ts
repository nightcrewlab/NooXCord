// A host that is open to the internet: broken sockets, role escalation, voice rights that end with the
// role, long addresses in paths, preview titles, and reading file contents from Turso in small pages.
// Run: pnpm --filter @nooxcord/server test
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type Client as Remote } from "@libsql/client";
import WebSocket from "ws";
import { P, type AuthResponse, type Events, type GuildState, type MethodName, type Role, type VoiceState } from "@nooxcord/shared";
import { Blobs } from "../src/blobs";
import { Db } from "../src/db";
import { startHost } from "../src/index";
import { meta, proxiedImage } from "../src/unfurl";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nx-hard-"));
const host = await startHost({ dataDir: path.join(tmp, "host"), port: 0 });
const base = `http://127.0.0.1:${host.port}`;
const wsUrl = base.replace("http", "ws") + "/ws";
let passed = 0;
const ok = (m: string) => { passed++; console.log("  ✓", m); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = async () => assert.equal((await fetch(base + "/api/info")).status, 200);

class Client {
  events: { e: string; d: unknown }[] = [];
  id = "";
  private ws!: WebSocket;
  private seq = 0;
  private pending = new Map<number, (f: { ok: boolean; d?: unknown; e?: { code: string; msg: string } }) => void>();
  async connect(token: string, client: "desktop" | "web"): Promise<this> {
    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve) => {
      this.ws.on("open", () => this.ws.send(JSON.stringify({ t: "auth", d: { token, client } })));
      this.ws.on("message", (raw) => {
        const f = JSON.parse(String(raw));
        if (f.t === "res") this.pending.get(f.id)?.(f);
        if (f.t !== "evt") return;
        this.events.push({ e: f.e, d: f.d });
        if (f.e === "ready") { this.id = (f.d as Events["ready"]).user.id; resolve(); }
      });
    });
    return this;
  }
  call<T = unknown>(m: MethodName, d: unknown): Promise<T> {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ t: "req", id, m, d }));
    return new Promise((res, rej) => this.pending.set(id, (f) => (f.ok ? res(f.d as T) : rej(Object.assign(new Error(f.e?.msg), { code: f.e?.code })))));
  }
  state(userId: string): VoiceState | undefined {
    return this.events.filter((x) => x.e === "voice.state" && (x.d as VoiceState).userId === userId).at(-1)?.d as VoiceState | undefined;
  }
  close() { this.ws.close(); }
}
const forbidden = (p: Promise<unknown>) => assert.rejects(p, (e: { code?: string }) => e.code === "forbidden");

try {
  // --- broken sockets, not signed in ---
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.on("open", () => ws.send("x".repeat(70 * 1024))); // over maxPayload
    ws.on("error", () => {});
    ws.on("close", () => resolve());
  });
  await alive();
  for (const target of ["//", "/ws/../x", "http://", "/%"]) {
    await new Promise<void>((resolve) => {
      const s = net.connect(host.port, "127.0.0.1", () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`));
      s.on("error", () => {});
      s.on("close", () => resolve());
      s.resume();
    });
  }
  await alive();
  ok("an oversized frame or a broken upgrade path costs that socket only");

  // --- roles ---
  const reg = async (n: string) => (await (await fetch(base + "/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nickname: n, email: `${n}@t.local`, password: "testtest123" }) })).json() as AuthResponse).token;
  const [ta, tb, tc] = [await reg("Sahip"), await reg("Mod"), await reg("Uye")];
  const [A, B, C] = await Promise.all([new Client().connect(ta, "desktop"), new Client().connect(tb, "desktop"), new Client().connect(tc, "desktop")]);
  const gs = await A.call<GuildState>("guild.create", { name: "Sert" });
  const guildId = gs.guild.id;
  const inv = await A.call<{ code: string }>("invite.create", { guildId });
  for (const c of [B, C]) await c.call("invite.join", { code: inv.code });
  const admin = gs.roles.find((r) => r.name === "Yönetici")!, everyone = gs.roles.find((r) => r.isDefault)!;
  const plain = await A.call<Role>("role.create", { guildId, name: "Renk", perms: P.STREAM });
  const mod = await A.call<Role>("role.create", { guildId, name: "Moderator", perms: P.MANAGE_ROLES | P.KICK_MEMBERS });
  await A.call("member.setRoles", { guildId, userId: B.id, roleIds: [mod.id] });
  await forbidden(B.call("member.setRoles", { guildId, userId: B.id, roleIds: [mod.id, admin.id] }));
  await forbidden(B.call("role.delete", { roleId: admin.id }));
  await forbidden(B.call("role.update", { roleId: admin.id, perms: 0 }));
  await A.call("member.setRoles", { guildId, userId: C.id, roleIds: [admin.id] });
  await forbidden(B.call("member.kick", { guildId, userId: C.id }));
  await forbidden(B.call("member.setRoles", { guildId, userId: C.id, roleIds: [] }));
  await A.call("member.setRoles", { guildId, userId: C.id, roleIds: [] });
  ok("a moderator cannot take, give, edit or delete the administrator role, nor kick an administrator");
  await B.call("member.setRoles", { guildId, userId: C.id, roleIds: [plain.id] });
  await B.call("member.setRoles", { guildId, userId: C.id, roleIds: [] });
  ok("a moderator still gives and takes roles within their own rights");

  // --- voice rights end with the role ---
  await A.call("role.update", { roleId: everyone.id, perms: everyone.perms & ~(P.STREAM | P.VIDEO | P.REQUEST_REMOTE_CONTROL) });
  const caller = await A.call<Role>("role.create", { guildId, name: "Yayinci", perms: P.STREAM | P.VIDEO | P.REQUEST_REMOTE_CONTROL });
  await A.call("member.setRoles", { guildId, userId: C.id, roleIds: [caller.id] });
  const channelId = gs.channels.find((c) => c.kind === "voice")!.id;
  for (const c of [A, C]) await c.call("voice.join", { channelId });
  for (const c of [A, C]) await c.call("stream.start", { width: 1280, height: 720, fps: 30, audio: false });
  await C.call("voice.update", { camera: true });
  await C.call("stream.watch", { userId: A.id, watching: true });
  await C.call("remote.request", { userId: A.id });
  await A.call("remote.respond", { userId: C.id, allow: true });
  await sleep(100);
  assert.equal(A.state(A.id)?.stream?.controllerId, C.id);
  assert.ok(A.state(C.id)?.stream && A.state(C.id)?.camera);
  await A.call("member.setRoles", { guildId, userId: C.id, roleIds: [] });
  await sleep(100);
  assert.equal(A.state(A.id)?.stream?.controllerId, null);
  assert.equal(A.state(C.id)?.stream, null);
  assert.equal(A.state(C.id)?.camera, false);
  ok("taking the role away ends the stream, the camera and the remote control it allowed");
  for (const c of [A, B, C]) c.close();

  // --- long path parts, preview titles ---
  const link = proxiedImage(`https://example.invalid/${"a".repeat(1500)}.png`);
  assert.equal((await fetch(base + link)).status, 404); // reached the handler (the image itself is not there), not 414
  assert.equal((await fetch(`${base}/files/none/${"b".repeat(240)}.png`)).status, 404);
  assert.equal(meta(`<meta property="og:title" content="Türkiye'nin en iyisi">`, ["og:title"]), "Türkiye'nin en iyisi");
  assert.equal(meta(`<meta name='og:title' content='"Merhaba" dedi'>`, ["og:title"]), `"Merhaba" dedi`);
  assert.equal(meta(`<meta property="og:image" content="https://x.test/${"c".repeat(900)}">`, ["og:image"], 2000)?.length, 915);
  ok("long image addresses and file names are served; preview titles keep their quotes");

  // --- file contents are read from Turso a few rows at a time ---
  const remote = (): Remote => createClient({ url: pathToFileURL(path.join(tmp, "turso.db")).href });
  const db = await Db.open(path.join(tmp, "a.db"), remote(), () => {});
  const data = Buffer.alloc(20 * 512 * 1024 + 5, 9); // 21 parts
  const id = new Blobs(db).put(data);
  assert.ok(await db.flush(20_000));
  db.close();
  const spy = remote();
  let biggest = 0;
  const execute = spy.execute.bind(spy) as (q: unknown) => ReturnType<Remote["execute"]>;
  spy.execute = (async (q: unknown) => {
    const rs = await execute(q);
    if (JSON.stringify(q).includes("blob_parts")) biggest = Math.max(biggest, rs.rows.length);
    return rs;
  }) as Remote["execute"];
  const db2 = await Db.open(path.join(tmp, "b.db"), spy, () => {});
  assert.ok(new Blobs(db2).get(id)!.equals(data));
  assert.ok(biggest > 0 && biggest <= 8, `${biggest} rows at once`);
  db2.close();
  ok(`start-up reads file contents in small pages (${biggest} parts at most) and gets every byte back`);

  await host.close();
  console.log(`\nHARDENING PASS (${passed} checks)`);
} catch (e) {
  console.error("\nHARDENING FAIL:", e);
  await host.close().catch(() => {});
  process.exitCode = 1;
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a libSQL handle may still be open on Windows */ }
}

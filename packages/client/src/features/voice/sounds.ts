/*
 * Voice channel cues: someone joins / leaves my voice channel, mutes / unmutes, deafens / undeafens
 * (me included), starts a screen stream. All are bundled audio files (media/sfx.ts); deafen and
 * undeafen share the mute and unmute sounds.
 */
import { useVoice } from "../../media/engine";
import { voiceSettings } from "../../media/settings";
import { playSfx, preloadSfx, type Sfx } from "../../media/sfx";
import { useStore } from "../../state/store";

type Cue = "join" | "leave" | "mute" | "unmute" | "deafen" | "undeafen" | "stream";

const FILES: Record<Cue, Sfx> = { join: "join", leave: "leave", mute: "mute", unmute: "unmute", deafen: "mute", undeafen: "unmute", stream: "stream" };

const lastPlayed = new Map<Sfx, number>();

export function playCue(cue: Cue): void {
  if (!voiceSettings().voiceSounds) return;
  const file = FILES[cue];
  const now = performance.now();
  if (now - (lastPlayed.get(file) ?? 0) < 150) return; // a burst of events → one cue
  lastPlayed.set(file, now);
  playSfx(file);
}

interface Member { muted: boolean; deafened: boolean; streaming: boolean }

let started = false;

export function initVoiceSounds(): void {
  if (started) return;
  started = true;
  let preloaded = false;
  let members: Map<string, Member> | null = null; // my channel's others; null = not in voice
  let channel: string | null = null;
  let selfStreaming = false;
  const pendingLeave = new Map<string, number>();

  const snapshot = (): Map<string, Member> => {
    const st = useStore.getState();
    const v = useVoice.getState();
    const me = st.me?.id;
    const out = new Map<string, Member>();
    const g = v.guildId ? st.guilds[v.guildId] : undefined;
    for (const x of g?.voice ?? []) {
      if (x.channelId === v.channelId && x.userId !== me) out.set(x.userId, { muted: x.muted || x.suppressed, deafened: x.deafened, streaming: !!x.stream });
    }
    return out;
  };

  const amStreaming = (): boolean => {
    const st = useStore.getState();
    const v = useVoice.getState();
    const g = v.guildId ? st.guilds[v.guildId] : undefined;
    return !!g?.voice.some((x) => x.userId === st.me?.id && x.channelId === v.channelId && x.stream);
  };

  const diff = () => {
    const v = useVoice.getState();
    if (v.status !== "connected" || !v.channelId) return;
    const now = snapshot();
    const streamingNow = amStreaming();
    if (!members || channel !== v.channelId) {
      members = now; // fresh baseline (joined, switched or reconnected): no cues for who was already there
      channel = v.channelId;
      selfStreaming = streamingNow;
      return;
    }
    if (streamingNow && !selfStreaming) playCue("stream");
    selfStreaming = streamingNow;
    for (const [id, m] of now) {
      const before = members.get(id);
      if (!before) {
        // Back within a moment (their reconnect): neither a leave nor a join cue.
        const p = pendingLeave.get(id);
        if (p) { clearTimeout(p); pendingLeave.delete(id); } else playCue("join");
        continue;
      }
      if (before.deafened !== m.deafened) playCue(m.deafened ? "deafen" : "undeafen");
      else if (before.muted !== m.muted) playCue(m.muted ? "mute" : "unmute");
      if (m.streaming && !before.streaming) playCue("stream");
    }
    for (const id of members.keys()) {
      if (now.has(id) || pendingLeave.has(id)) continue;
      pendingLeave.set(id, window.setTimeout(() => {
        pendingLeave.delete(id);
        if (useVoice.getState().channelId === channel) playCue("leave");
      }, 1500));
    }
    members = now;
  };

  useVoice.subscribe((v, prev) => {
    if (!preloaded && v.status !== "idle") {
      preloaded = true;
      preloadSfx(["join", "leave", "mute", "unmute", "stream"]);
    }
    // Me: join / leave / mute / deafen.
    if (v.status === "connected" && prev.status === "connecting") playCue("join");
    if (v.status === "idle" && prev.status !== "idle" && prev.channelId) playCue("leave");
    if (v.channelId && v.status !== "idle" && prev.status !== "idle") {
      if (v.deafened !== prev.deafened) playCue(v.deafened ? "deafen" : "undeafen");
      else if (v.muted !== prev.muted) playCue(v.muted ? "mute" : "unmute");
    }
    if (v.status !== "connected" || v.channelId !== prev.channelId) {
      // Reconnecting / left / switched: start over once connected again.
      if (v.status !== "connected") members = null;
      for (const p of pendingLeave.values()) clearTimeout(p);
      pendingLeave.clear();
    }
    diff();
  });
  useStore.subscribe((st, prev) => {
    if (st.guilds !== prev.guilds) diff();
  });
}

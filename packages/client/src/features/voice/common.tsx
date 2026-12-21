import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { inPip } from "../../media/pip";
import { create } from "zustand";
import type { VoiceState } from "@nooxcord/shared";
import { t } from "../../i18n";
import { useVoice, voice } from "../../media/engine";
import { MAX_USER_VOLUME, useVoiceSettings } from "../../media/settings";
import { useStore } from "../../state/store";
import s from "./voice.module.css";

/** Is this user speaking right now? Self uses the local detector (no network delay). */
export function useIsSpeaking(channelId: string, userId: string): boolean {
  const meId = useStore((st) => st.me?.id);
  const server = useStore((st) => !!st.speaking[channelId]?.includes(userId));
  const local = useVoice((v) => v.selfSpeaking && v.channelId === channelId);
  return userId === meId ? local : server;
}

/** Voice states of one channel, oldest joiner first. */
export function useChannelVoice(guildId: string, channelId: string): VoiceState[] {
  const list = useStore((st) => st.guilds[guildId]?.voice);
  return (list ?? []).filter((v) => v.channelId === channelId).sort((a, b) => a.joinedAt - b.joinedAt);
}

/** "m:ss" or "h:mm:ss". */
export function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = sec % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(x)}` : `${m}:${two(x)}`;
}

/** How long the call in this channel has been going (live, from the host's call start). Nothing while empty. */
export function CallTimer({ guildId, channelId, className }: { guildId: string; channelId: string; className?: string }) {
  const states = useChannelVoice(guildId, channelId);
  // Older hosts send no callSince: fall back to the earliest joiner.
  const since = states.length ? Math.min(...states.map((v) => v.callSince || v.joinedAt)) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [since]);
  if (!since) return null;
  return <span className={className ?? s.callTimer} title={t("voice.callTime")}>{formatDuration(now - since)}</span>;
}

export function LiveBadge() {
  return <span className={s.live}>{t("stream.live")}</span>;
}

/** <video> bound to a MediaStream. */
export function StreamVideo({ stream, muted, volume }: { stream: MediaStream; muted: boolean; volume: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const tracks = stream.getTracks().length;
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (v.srcObject !== stream) v.srcObject = stream;
    void v.play().catch(() => {});
  }, [stream, tracks]);
  useEffect(() => {
    if (!ref.current) return;
    ref.current.muted = muted;
    ref.current.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume]);
  // A live stream is never paused on purpose, but phones pause it: iPhone when its native fullscreen or
  // picture-in-picture closes or the page goes to the background, any browser on a hardware media key.
  // Resume while someone can see it (the page in front, or the video floating in PiP).
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let recent: number[] = [];
    const resume = () => {
      if (!v.isConnected || !v.paused || !v.srcObject) return; // removed from the page: let it stop
      if (document.visibilityState !== "visible" && !inPip(v)) return;
      const now = performance.now();
      recent = recent.filter((x) => now - x < 5000);
      if (recent.length >= 3) return; // the browser keeps pausing it: do not fight
      recent.push(now);
      void v.play().catch(() => {});
    };
    v.addEventListener("pause", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      v.removeEventListener("pause", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  return <video ref={ref} autoPlay playsInline muted={muted} />;
}

/** Small popover with a volume slider for one user (or one stream: key "stream:<id>"). */
export function VolumePopover({ x, y, userId, name, onClose }: { x: number; y: number; userId: string; name: string; onClose: () => void }) {
  const vol = useVoiceSettings((st) => st.volumes[userId] ?? 1);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", down);
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("mousedown", down); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 232);
  const top = Math.min(y, window.innerHeight - 90);
  return createPortal(
    <div className={s.pop} ref={ref} style={{ left, top }} role="dialog" aria-label={t("voice.volume")}>
      <div className={s.popHead}><span>{t("voice.volume")} · {name}</span><span>{Math.round(vol * 100)}%</span></div>
      {/* Up to 300 %; 100 % is a third of the way, so a dragged thumb snaps to it (arrow keys step freely). */}
      <input type="range" min={0} max={MAX_USER_VOLUME * 100} step={1} value={Math.round(vol * 100)} autoFocus
        onChange={(e) => { const v = Number(e.target.value); const cur = Math.round(vol * 100); voice.setUserVolume(userId, (Math.abs(v - cur) > 1 && Math.abs(v - 100) <= 6 ? 100 : v) / 100); }} />
    </div>,
    document.body,
  );
}

export function useVolumePopover() {
  const [pop, setPop] = useState<{ x: number; y: number; userId: string; name: string } | null>(null);
  const node = pop ? <VolumePopover {...pop} onClose={() => setPop(null)} /> : null;
  return { open: (e: React.MouseEvent, userId: string, name: string) => { e.preventDefault(); setPop({ x: e.clientX, y: e.clientY, userId, name }); }, node };
}

/** Whether the screen share picker is open (opened from several places). */
export const useShareModal = create<{ open: boolean }>()(() => ({ open: false }));
export const openShareModal = () => useShareModal.setState({ open: true });

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Channel } from "@nooxcord/shared";
import { Icon } from "@nooxcord/icons";
import { t } from "../../i18n";
import { DM_HOME, useStore } from "../../state/store";
import { Button, IconButton, Spinner, cx } from "../../ui";
import { useBack } from "../../ui/back";
import { ChannelPanel } from "../channels/ChannelPanel";
import { ChatView } from "../chat/ChatView";
import { CreateGuildModal } from "../guilds/CreateGuildModal";
import { GuildRail } from "../guilds/GuildRail";
import { MemberPanel } from "../members/MemberPanel";
import { SettingsModal } from "../settings/SettingsModal";
import { useVoice } from "../../media/engine";
import { usePipActive } from "../../media/pip";
import { ShareModal } from "../voice/ShareModal";
import { VoiceStage } from "../voice/VoiceStage";
import { DmPanel } from "../dm/DmPanel";
import { openShareModal, useShareModal } from "../voice/common";
import s from "./layout.module.css";
import { useMobile } from "./screen";
import { attachSwipe, swipeCompletes } from "./swipe";

export function AppShell() {
  const guest = useStore((st) => !!st.me?.guest);
  const ready = useStore((st) => !!st.me && st.connStatus !== "connecting");
  const connStatus = useStore((st) => st.connStatus);
  const selectedGuild = useStore((st) => st.selectedGuild);
  const gs = useStore((st) => (st.selectedGuild ? st.guilds[st.selectedGuild] : undefined));
  const selectedChannel = useStore((st) => (st.selectedGuild ? st.selectedChannel[st.selectedGuild] : undefined));
  const selectChannel = useStore((st) => st.selectChannel);
  const showMembers = useStore((st) => st.showMembers);
  const [creating, setCreating] = useState(false);
  const shareOpen = useShareModal((x) => x.open);
  const selected = gs?.channels.find((c) => c.id === selectedChannel);
  const mobile = useMobile();
  // Watching a stream in the open voice channel: the stage takes the whole right side (no member list).
  const theater = useVoice((x) => selected?.kind === "voice" && x.channelId === selected.id && Object.keys(x.watching).length > 0);
  const members = showMembers && !theater;

  // Pick the first text channel when a guild is opened (or the selected one disappears).
  useEffect(() => {
    if (!gs) return;
    if (selectedChannel && gs.channels.some((c) => c.id === selectedChannel)) return;
    const first = gs.channels.filter((c) => c.kind === "text").sort((a, b) => a.position - b.position)[0];
    if (first) selectChannel(gs.guild.id, first.id);
  }, [gs, selectedChannel, selectChannel]);

  if (!ready) {
    return (
      <div style={{ height: "100%", display: "grid", placeItems: "center", color: "var(--nx-text-2)" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}><Spinner />{t("conn.connecting")}</div>
      </div>
    );
  }

  if (mobile) {
    return (
      <>
        {connStatus === "reconnecting" && <div className={s.banner} role="status">{t("conn.reconnecting")}</div>}
        {shareOpen && <ShareModal onClose={() => useShareModal.setState({ open: false })} />}
        <MobileShell selected={selected} onCreate={() => setCreating(true)} />
        {creating && <CreateGuildModal onClose={() => setCreating(false)} />}
      </>
    );
  }

  return (
    <div className={s.shell} style={{ gridTemplateColumns: `72px ${gs || selectedGuild === DM_HOME ? "248px" : ""} minmax(0, 1fr) ${gs && members ? "auto" : ""}` }}>
      {connStatus === "reconnecting" && <div className={s.banner} role="status">{t("conn.reconnecting")}</div>}
      <GuildRail />
      {shareOpen && <ShareModal onClose={() => useShareModal.setState({ open: false })} />}
      {selectedGuild === DM_HOME ? (
        <>
          <DmPanel />
          <ChatView guildId={DM_HOME} channelId={selectedChannel} />
        </>
      ) : gs && selectedGuild ? (
        <>
          <ChannelPanel guildId={selectedGuild} />
          {selected?.kind === "voice" ? <VoiceStage guildId={selectedGuild} channel={selected} onShare={openShareModal} /> : <ChatView guildId={selectedGuild} channelId={selectedChannel} />}
          {members && <MemberPanel guildId={selectedGuild} />}
        </>
      ) : (
        <main className={s.card}>
          <div className={s.empty}>
            <div className={s.emptyInner}>
              <div className={s.emptyIcon}><Icon name="server" size={30} /></div>
              <h2 className={s.emptyTitle}>{t("guild.empty")}</h2>
              <p className={s.emptyDesc}>{guest ? t("guild.emptyGuestDesc") : t("guild.emptyDesc")}</p>
              <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{guest ? t("guild.joinTitle") : t("rail.addGuild")}</Button>
            </div>
          </div>
          {creating && <CreateGuildModal onClose={() => setCreating(false)} />}
        </main>
      )}
    </div>
  );
}

// ---------- mobile (CLAUDE.md §9.1; which screens count as mobile: ./screen) ----------

type MobileTab = "servers" | "chat" | "voice";
type Content = "chat" | "voice";
const SLIDE_MS = 240; // the same as .mSlide's transition

/** True while `on`, and a little longer: a pane that slides away stays in the page until it is gone. */
function useLinger(on: boolean): boolean {
  const [late, setLate] = useState(on);
  useEffect(() => {
    if (on) return setLate(true);
    const timer = window.setTimeout(() => setLate(false), SLIDE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [on]);
  return on || late;
}

/** How far a pane is slid away: 0 in place, 1 off to the right. */
const slide = (el: HTMLElement | null, x: number) => el?.style.setProperty("--mx", String(x));

/** A pane that slides in from the right over what is behind it. */
function SlideLayer({ open, innerRef, children }: { open: boolean; innerRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  // Put into the page already open: opened by a tap, so it gets the move a swipe would have shown.
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!open || !el?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ transform: "translate3d(100%, 0, 0)" }, { transform: "none" }], { duration: SLIDE_MS, easing: "cubic-bezier(.2, .8, .2, 1)" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={innerRef} className={cx(s.mLayer, s.mSlide)} style={{ "--mx": open ? 0 : 1 } as CSSProperties} aria-hidden={!open || undefined}>
      {children}
    </div>
  );
}

/**
 * Three panes stacked like cards, plus a bottom tab bar (Servers / Chat / Voice / Profile):
 * the server and channel lists at the back, the open channel (chat or voice) over them, the member
 * list over that. Swiping right peels the top pane off, swiping left brings the next one in (./swipe);
 * the tabs, the header buttons and the phone's "back" do the same moves.
 */
function MobileShell({ selected, onCreate }: { selected: Channel | undefined; onCreate: () => void }) {
  const guest = useStore((st) => !!st.me?.guest);
  const selectedGuild = useStore((st) => st.selectedGuild);
  const guilds = useStore((st) => st.guilds);
  const showMembers = useStore((st) => st.showMembers);
  const toggleMembers = useStore((st) => st.toggleMembers);
  const voiceGuild = useVoice((v) => v.guildId);
  const voiceChannel = useVoice((v) => v.channelId);
  const [tab, setTab] = useState<MobileTab>("servers");
  const [kind, setKind] = useState<Content>("chat");
  const [peek, setPeek] = useState<"content" | "side" | null>(null);
  const [profile, setProfile] = useState(false);
  const [lastText, setLastText] = useState<{ guildId: string; channelId: string } | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);

  // The member list is a desktop side panel; on a phone it is a pane you pull in over the channel.
  useEffect(() => {
    if (useStore.getState().showMembers) useStore.getState().toggleMembers();
  }, []);
  useEffect(() => {
    if (selected?.kind === "text" && selectedGuild) setLastText({ guildId: selectedGuild, channelId: selected.id });
  }, [selected, selectedGuild]);
  const dmSelected = useStore((st) => st.selectedChannel[DM_HOME]);
  useEffect(() => {
    if (selectedGuild === DM_HOME && dmSelected) setLastText({ guildId: DM_HOME, channelId: dmSelected });
  }, [selectedGuild, dmSelected]);
  // Tapping a channel in the list opens it.
  useEffect(() => {
    const open = (e: Event) => setTab((e as CustomEvent<"text" | "voice">).detail === "voice" ? "voice" : "chat");
    window.addEventListener("nx:channel-open", open);
    return () => window.removeEventListener("nx:channel-open", open);
  }, []);
  useEffect(() => {
    if (tab !== "servers") setKind(tab);
  }, [tab]);

  const voiceCh = voiceGuild && voiceChannel ? guilds[voiceGuild]?.channels.find((c) => c.id === voiceChannel) : undefined;
  const stageCh = voiceCh ?? (selected?.kind === "voice" ? selected : undefined);
  const stageGuild = voiceCh ? voiceGuild : selectedGuild;

  const open = tab !== "servers" && !!selectedGuild;
  /** What the channel pane shows; on the Servers tab: what a swipe brings back. */
  const shown: Content = tab === "servers" ? kind : tab;
  const sideCandidate = shown === "voice" ? (stageCh ? stageGuild : null) : lastText?.guildId;
  const sideGuild = sideCandidate && sideCandidate !== DM_HOME && guilds[sideCandidate] ? sideCandidate : null;
  const sideOpen = open && showMembers && !!sideGuild;
  const contentIn = useLinger(open) || peek === "content";
  const sideIn = (useLinger(sideOpen) || peek === "side") && !!sideGuild;
  // A stream floating in picture-in-picture lives in the voice pane's <video>: keep that pane in the
  // page (out of sight) while the user reads chat or picks a channel, or the mini player would close.
  const voiceIn = contentIn && shown === "voice";
  const keepVoice = usePipActive() && !!stageCh;

  const goBack = () => {
    if (sideOpen) toggleMembers();
    else setTab("servers");
  };
  useBack(open, goBack);

  const live = useRef({ open, sideOpen, canContent: !!selectedGuild, canSide: !!sideGuild, shown, showMembers });
  live.current = { open, sideOpen, canContent: !!selectedGuild, canSide: !!sideGuild, shown, showMembers };
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    return attachSwipe(body, (dir) => {
      const st = live.current;
      let which: "content" | "side";
      let from: 0 | 1;
      if (dir > 0) {
        if (st.sideOpen) which = "side";
        else if (st.open) which = "content";
        else return null;
        from = 0;
      } else {
        if (!st.open && st.canContent) which = "content";
        else if (st.open && !st.sideOpen && st.canSide) which = "side";
        else return null;
        from = 1;
        flushSync(() => setPeek(which)); // put the pane that is being pulled in into the page
      }
      const width = body.clientWidth || 1;
      const at = (dx: number) => Math.min(1, Math.max(0, from + dx / width));
      const set = (x: number) => {
        slide(which === "content" ? contentRef.current : sideRef.current, x);
        if (which === "content") slide(navRef.current, x);
      };
      const settle = (to: 0 | 1) => {
        body.classList.remove(s.mDragging!);
        set(to);
        if (to !== from) {
          const now = live.current;
          if (which === "content") setTab(to === 0 ? now.shown : "servers");
          else if (now.showMembers !== (to === 0)) useStore.getState().toggleMembers();
        }
        if (from === 1) window.setTimeout(() => setPeek((p) => (p === which ? null : p)), SLIDE_MS + 40);
      };
      body.classList.add(s.mDragging!);
      return {
        move: (dx) => set(at(dx)),
        end: (dx, vx) => settle(swipeCompletes(Math.abs(at(dx) - from), from === 0 ? vx : -vx) ? ((1 - from) as 0 | 1) : from),
        cancel: () => settle(from),
      };
    });
  }, []);

  const nav = (
    <div className={s.mNav}>
      <GuildRail />
      {selectedGuild === DM_HOME ? <DmPanel /> : selectedGuild ? <ChannelPanel guildId={selectedGuild} /> : (
        <main className={s.card}>
          <div className={s.empty}><div className={s.emptyInner}>
            <div className={s.emptyIcon}><Icon name="server" size={30} /></div>
            <h2 className={s.emptyTitle}>{t("guild.empty")}</h2>
            <p className={s.emptyDesc}>{guest ? t("guild.emptyGuestDesc") : t("guild.emptyDesc")}</p>
            <Button variant="primary" icon="plus" onClick={onCreate}>{guest ? t("guild.joinTitle") : t("rail.addGuild")}</Button>
          </div></div>
        </main>
      )}
    </div>
  );

  const tabs: { id: MobileTab | "profile"; icon: "server" | "hash" | "speaker" | "user"; label: string }[] = [
    { id: "servers", icon: "server", label: t("mobile.servers") },
    { id: "chat", icon: "hash", label: t("mobile.chat") },
    { id: "voice", icon: "speaker", label: t("mobile.voice") },
    { id: "profile", icon: "user", label: t("mobile.profile") },
  ];
  return (
    <div className={s.mShell}>
      <div className={s.mBody} ref={bodyRef}>
        <div ref={navRef} className={cx(s.mLayer, s.mNavLayer, open && s.mCovered)} style={{ "--mx": open ? 0 : 1 } as CSSProperties} aria-hidden={open || undefined}>
          {nav}
        </div>
        {(contentIn || keepVoice) && (
          <SlideLayer open={open} innerRef={contentRef}>
            {contentIn && shown === "chat" && (
              <div key="chat" className={s.mPane}>
                {lastText ? <ChatView guildId={lastText.guildId} channelId={lastText.channelId} /> : <MobileEmpty icon="hash" text={t("mobile.pickText")} />}
              </div>
            )}
            {(voiceIn || keepVoice) && (
              <div key="voice" className={cx(s.mPane, !voiceIn && s.mPaneOff)}>
                {stageCh && stageGuild ? <VoiceStage guildId={stageGuild} channel={stageCh} onShare={openShareModal} /> : <MobileEmpty icon="speaker" text={t("mobile.pickVoice")} />}
              </div>
            )}
          </SlideLayer>
        )}
        {sideIn && sideGuild && (
          <SlideLayer open={sideOpen} innerRef={sideRef}>
            <div className={cx(s.mPane, s.mSide)}>
              <div className={s.mSideHead}>
                <IconButton icon="chevron-left" label={t("common.back")} onClick={() => { if (useStore.getState().showMembers) toggleMembers(); }} />
                <span>{t("guild.members")}</span>
              </div>
              <MemberPanel guildId={sideGuild} />
            </div>
          </SlideLayer>
        )}
      </div>
      <nav className={s.mTabs} aria-label={t("mobile.tabs")}>
        {tabs.map((x) => (
          <button key={x.id} className={cx(s.mTab, (x.id === "profile" ? profile : tab === x.id) && s.mTabOn)} aria-current={x.id === tab} aria-label={x.label} title={x.label}
            onClick={() => {
              if (x.id === "profile") return setProfile(true);
              if (showMembers) toggleMembers(); // any tab leaves the member list
              setTab(x.id);
            }}>
            <span className={s.mTabIcon}>
              <Icon name={x.icon} size={23} />
              {x.id === "voice" && voiceChannel && <span className={s.mLive} />}
            </span>
          </button>
        ))}
      </nav>
      {profile && <SettingsModal onClose={() => setProfile(false)} />}
    </div>
  );
}

function MobileEmpty({ icon, text }: { icon: "hash" | "speaker"; text: string }) {
  return (
    <main className={s.card} style={{ flex: 1 }}>
      <div className={s.empty}><div className={s.emptyInner}>
        <div className={s.emptyIcon}><Icon name={icon} size={30} /></div>
        <p className={s.emptyDesc}>{text}</p>
      </div></div>
    </main>
  );
}

import { Icon } from "@nooxcord/icons";
import type { GuildState } from "@nooxcord/shared";
import { t } from "../../i18n";
import { useStore } from "../../state/store";
import { Avatar, Button, IconButton, Modal, STATUS_COLOR } from "../../ui";
import { roleColor } from "../chat/MessageList";
import s from "./members.module.css";

/** A member up close: big picture, status, roles; roles/kick/ban stay in the menu behind "more". */
export function ProfileCard({ gs, userId, onMenu, onClose }: { gs: GuildState; userId: string; onMenu: (e: React.MouseEvent, userId: string) => void; onClose: () => void }) {
  const user = useStore((st) => st.users[userId]);
  const meId = useStore((st) => st.me?.id);
  const member = gs.members.find((m) => m.userId === userId);
  if (!user || !member) return null;
  const roles = gs.roles.filter((r) => !r.isDefault && member.roleIds.includes(r.id)).sort((a, b) => b.position - a.position);
  const status = user.online ? user.status : null;
  return (
    <Modal onClose={onClose}>
      <div className={s.profile}>
        <span className={s.profileClose}><IconButton icon="close" label={t("common.close")} onClick={onClose} data-close /></span>
        {/* avatars are stored at 256 px: this is as large as they stay sharp */}
        <Avatar user={user} size={232} />
        <h2 className={s.profileName} style={{ color: roleColor(gs, userId) ?? undefined }}>
          <span>{user.nickname}</span>
          {gs.guild.ownerId === userId && <span title={t("members.owner")} className={s.crown}><Icon name="crown" size={20} label={t("members.owner")} /></span>}
        </h2>
        <div className={s.profileStatus}>
          <span className={s.profileDot} style={{ background: (status && STATUS_COLOR[status]) || "var(--nx-text-3)" }} />
          {status ? t(`status.${status}`) : t("members.offline")}
        </div>
        {roles.length > 0 && (
          <div className={s.profileRoles} aria-label={t("members.roles")}>
            {roles.map((r) => <span key={r.id} className={s.profileRole}><span className={s.profileDot} style={{ background: r.color ?? "var(--nx-text-3)" }} />{r.name}</span>)}
          </div>
        )}
        <div className={s.profileActions}>
          {userId !== meId && <Button variant="primary" icon="mail" onClick={() => { onClose(); void useStore.getState().openDm(userId); }}>{t("dm.send")}</Button>}
          <IconButton icon="more" label={t("members.more")} onClick={(e) => onMenu(e, userId)} />
        </div>
      </div>
    </Modal>
  );
}

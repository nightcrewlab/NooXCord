import { useEffect, useState } from "react";
import { Icon } from "@nooxcord/icons";
import { t } from "../../i18n";
import { platform } from "../../platform";
import s from "./titlebar.module.css";

// The window has no Windows title bar: reserve the strip this one is drawn in (tokens.css, --nx-titlebar).
if (platform.window) document.documentElement.classList.add("nx-frameless");

/** Desktop app only: the window's own title bar (drag to move, double-click to maximise). */
export function TitleBar() {
  const win = platform.window;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!win) return;
    const off = win.onMaximized(setMaximized);
    void win.isMaximized().then(setMaximized);
    return off;
  }, [win]);
  if (!win) return null;
  const size = maximized ? t("window.restore") : t("window.maximize");
  // Out of the tab order, like the Windows buttons they replace (Alt+F4, Win+arrows still work).
  return (
    <header className={s.bar}>
      <div className={s.mark}>NooX<span>Cord</span></div>
      <div className={s.controls}>
        <button className={s.btn} tabIndex={-1} title={t("window.minimize")} aria-label={t("window.minimize")} onClick={() => win.control("minimize")}>
          <span><Icon name="minimize" size={15} /></span>
        </button>
        <button className={s.btn} tabIndex={-1} title={size} aria-label={size} onClick={() => win.control("maximize")}>
          <span><Icon name={maximized ? "restore" : "maximize"} size={15} /></span>
        </button>
        <button className={`${s.btn} ${s.close}`} tabIndex={-1} title={t("common.close")} aria-label={t("common.close")} onClick={() => win.control("close")}>
          <span><Icon name="close" size={15} /></span>
        </button>
      </div>
    </header>
  );
}

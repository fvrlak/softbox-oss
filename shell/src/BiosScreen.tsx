import { useEffect, useState, type ReactNode } from "react";
import softboxMark from "./assets/softbox-mark.png";
import "./PowerScreen.css";

export function BiosScreen({
  children,
  footer,
  restart = false,
}: {
  children: ReactNode;
  footer?: ReactNode;
  restart?: boolean;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const pad = (value: number) => String(value).padStart(2, "0");
  const clock = `${pad(now.getMonth() + 1)}/${pad(now.getDate())}/${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return (
    <div className="power-bios__screen">
      <header className="power-bios__header">
        <div className="power-bios__brand">
          <img className="power-bios__mark" src={softboxMark} alt="" />
          <div>
            <p>Softbox Modular BIOS v1.0</p>
            <p>Copyright (C) Softbox</p>
          </div>
        </div>
        <span className="power-bios__logo" aria-hidden="true">
          Softbox
        </span>
      </header>
      {children}
      <footer className="power-bios__footer">
        {footer}
        <p>SOFTBOX-PNP / {restart ? "WARM BOOT" : "SYSTEM POST"}</p>
        <time dateTime={now.toISOString()} title="Local date and time">
          {clock}
        </time>
      </footer>
    </div>
  );
}

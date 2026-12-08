import {
  MessageSquare,
  PanelLeft,
  PanelRight,
  PanelBottom,
} from "lucide-react";
import type {
  ChatLayoutPreference,
  ChatPosition,
  ChatMode,
} from "./chatLayout";

export function ChatLayoutPicker({
  preference,
  mobile,
  onChange,
}: {
  preference: ChatLayoutPreference;
  mobile: boolean;
  onChange: (update: Partial<ChatLayoutPreference>) => void;
}) {
  const positions = [
    ["floating", "Floating", MessageSquare],
    ["left", "Left", PanelLeft],
    ["right", "Right", PanelRight],
    ["bottom", "Bottom", PanelBottom],
  ] as const;
  return (
    <div
      id="chat-layout-picker"
      className="chat-layout-picker"
      aria-label="Panel layout settings"
    >
      <fieldset>
        <legend>Position</legend>
        <div className="chat-layout-options">
          {positions.map(([position, label, Icon]) => (
            <label key={position}>
              <input
                type="radio"
                name="chat-position"
                value={position}
                checked={preference.position === position}
                onChange={() =>
                  onChange({ position: position as ChatPosition })
                }
              />
              <span>
                <Icon size={18} aria-hidden="true" />
                {label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={preference.position === "floating"}>
        <legend>Layout</legend>
        <div className="chat-layout-options modes">
          {(["docked", "overlay"] as const).map((mode) => (
            <label key={mode}>
              <input
                type="radio"
                name="chat-mode"
                value={mode}
                checked={preference.mode === mode}
                onChange={() => onChange({ mode: mode as ChatMode })}
              />
              <span>{mode === "docked" ? "Docked" : "Overlay"}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <p>
        {preference.position === "floating"
          ? "The original floating chat."
          : mobile && preference.mode === "docked"
            ? "Using an overlay on this narrow screen. Your docked preference is saved."
            : preference.mode === "docked"
              ? "Resizes the app to make room for the panel."
              : "Sits over the app. You can still use the app."}
      </p>
    </div>
  );
}

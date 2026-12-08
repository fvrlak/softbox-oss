export type ChatPosition = "floating" | "left" | "right" | "bottom";
export type ChatMode = "docked" | "overlay";
export type ChatInsets = { left: number; right: number; bottom: number };
export type ChatLayoutPreference = {
  position: ChatPosition;
  mode: ChatMode;
  left: number;
  right: number;
  bottom: number;
};
export const CHAT_LAYOUT_KEY = "softbox:chat-layout:v1";
export const defaultChatLayout: ChatLayoutPreference = {
  position: "floating",
  mode: "docked",
  left: 420,
  right: 420,
  bottom: 360,
};
export const noChatInsets: ChatInsets = { left: 0, right: 0, bottom: 0 };

export function readChatLayout(): ChatLayoutPreference {
  try {
    const value = JSON.parse(localStorage.getItem(CHAT_LAYOUT_KEY) ?? "null");
    if (
      !value ||
      !["floating", "left", "right", "bottom"].includes(value.position) ||
      !["docked", "overlay"].includes(value.mode)
    )
      return { ...defaultChatLayout };
    const size = (key: "left" | "right" | "bottom") =>
      Number.isFinite(value[key])
        ? Math.max(200, Math.min(1200, value[key]))
        : defaultChatLayout[key];
    return {
      position: value.position,
      mode: value.mode,
      left: size("left"),
      right: size("right"),
      bottom: size("bottom"),
    };
  } catch {
    return { ...defaultChatLayout };
  }
}

export function resolveChatLayout(
  preference: ChatLayoutPreference,
  width: number,
  height: number,
  open: boolean,
) {
  const mobile = width < 768;
  const mode: ChatMode = mobile ? "overlay" : preference.mode;
  const { position } = preference;
  const vertical = position === "bottom";
  const max = Math.max(
    120,
    vertical
      ? height - (mode === "docked" ? 180 : 64)
      : Math.min(720, width - (mode === "docked" ? 320 : 16)),
  );
  const min = Math.min(vertical ? 240 : 280, max);
  const size =
    position === "floating"
      ? 0
      : Math.max(min, Math.min(max, preference[position]));
  const insets = { ...noChatInsets };
  if (open && mode === "docked" && position !== "floating")
    insets[position] = size;
  return { position, mode, mobile, size, min, max, insets };
}

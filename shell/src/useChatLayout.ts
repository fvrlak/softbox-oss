import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type PointerEvent,
  type KeyboardEvent,
} from "react";
import {
  CHAT_LAYOUT_KEY,
  readChatLayout,
  resolveChatLayout,
  type ChatInsets,
  type ChatLayoutPreference,
} from "./chatLayout";

export function useChatLayout(
  open: boolean,
  dockRef: RefObject<HTMLDivElement | null>,
  onInsetsChange?: (insets: ChatInsets) => void,
) {
  const [preference, setPreference] = useState(readChatLayout);
  const [viewport, setViewport] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    size: number;
    pointer: number;
  } | null>(null);
  const scrollSnapshot = useRef<number | null>(null);
  const effective = resolveChatLayout(
    preference,
    viewport.width,
    viewport.height,
    open,
  );
  const getScroller = () =>
    dockRef.current?.querySelector<HTMLElement>(
      '[data-slot="message-scroller-viewport"]',
    );
  const rememberScroll = () => {
    const scroller = getScroller();
    if (
      scroller &&
      scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 24
    )
      scrollSnapshot.current = scroller.scrollTop;
  };
  const update = (change: Partial<ChatLayoutPreference>) => {
    rememberScroll();
    setPreference((current) => ({ ...current, ...change }));
  };
  useEffect(() => {
    const resize = () => {
      rememberScroll();
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useEffect(() => {
    if (resizing) return;
    try {
      localStorage.setItem(CHAT_LAYOUT_KEY, JSON.stringify(preference));
    } catch {
      /* Storage can be disabled by the browser. */
    }
  }, [preference, resizing]);
  useLayoutEffect(() => {
    onInsetsChange?.(effective.insets);
  }, [
    effective.insets.left,
    effective.insets.right,
    effective.insets.bottom,
    onInsetsChange,
  ]);
  useLayoutEffect(() => {
    if (scrollSnapshot.current === null) return;
    const top = scrollSnapshot.current;
    scrollSnapshot.current = null;
    const frame = requestAnimationFrame(() => {
      const scroller = getScroller();
      if (scroller) scroller.scrollTop = top;
    });
    return () => cancelAnimationFrame(frame);
  }, [preference, viewport]);
  useEffect(() => {
    if (!open) {
      drag.current = null;
      setResizing(false);
    }
  }, [open]);
  const resizeTo = (size: number) => {
    if (effective.position !== "floating")
      update({
        [effective.position]: Math.round(
          Math.max(effective.min, Math.min(effective.max, size)),
        ),
      });
  };
  const stopResize = () => {
    drag.current = null;
    setResizing(false);
  };
  return {
    preference,
    effective,
    resizing,
    update,
    resizeHandle: {
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          x: event.clientX,
          y: event.clientY,
          size: effective.size,
          pointer: event.pointerId,
        };
        setResizing(true);
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const start = drag.current;
        if (!start || start.pointer !== event.pointerId) return;
        const delta =
          effective.position === "bottom"
            ? start.y - event.clientY
            : effective.position === "right"
              ? start.x - event.clientX
              : event.clientX - start.x;
        resizeTo(start.size + delta);
      },
      onPointerUp: stopResize,
      onPointerCancel: stopResize,
      onLostPointerCapture: stopResize,
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        const step = event.shiftKey ? 50 : 10;
        const positive =
          effective.position === "left"
            ? "ArrowRight"
            : effective.position === "right"
              ? "ArrowLeft"
              : "ArrowUp";
        const negative =
          effective.position === "left"
            ? "ArrowLeft"
            : effective.position === "right"
              ? "ArrowRight"
              : "ArrowDown";
        if (
          event.key === positive ||
          event.key === negative ||
          event.key === "Home" ||
          event.key === "End"
        ) {
          event.preventDefault();
          resizeTo(
            event.key === "Home"
              ? effective.min
              : event.key === "End"
                ? effective.max
                : effective.size + (event.key === positive ? step : -step),
          );
        }
      },
    },
  };
}

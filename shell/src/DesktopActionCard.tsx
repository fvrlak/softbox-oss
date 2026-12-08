import { forwardRef, useState, type ReactNode } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";

export type DesktopActionCardAction = {
  label: string;
  onClick: () => void;
  tone?: "primary" | "secondary";
  icon?: ReactNode;
  iconOnly?: boolean;
};

type DesktopActionCardProps = {
  title: string;
  iconSrc?: string;
  selected?: boolean;
  actions?: DesktopActionCardAction[];
  creating?: boolean;
  error?: string;
  onRetry?: () => void;
  onClick?: () => void;
  className?: string;
};

export const DesktopActionCard = forwardRef<HTMLButtonElement, DesktopActionCardProps>(
function DesktopActionCard(props, ref) {
  const { title, iconSrc, selected = false, actions = [], onClick, creating = false, error, onRetry, className = "" } = props;
  const fallbackLabel = title.slice(0, 2).toUpperCase();
  const [failedIconSrc, setFailedIconSrc] = useState<string>();
  const visibleIconSrc = iconSrc && iconSrc !== failedIconSrc ? iconSrc : undefined;

  const trigger = (
    <button
      ref={ref}
      type="button"
      aria-label={`${title}${creating ? " — Creating…" : error ? " — Creation failed — Retry" : ""}`}
      aria-disabled={creating || undefined}
      title={error ?? title}
      data-app-context-menu-trigger="true"
      data-desktop-context-menu-block="true"
      onClick={creating ? undefined : onRetry ?? onClick}
      onContextMenu={(event) => {
        event.stopPropagation();
      }}
      className={`group flex w-[92px] flex-col items-center ${creating || error ? "gap-1 py-1" : "gap-2 py-2"} rounded-xl px-2 text-center outline-none transition-colors ${
        selected
          ? "bg-cyan-300/10 ring-1 ring-cyan-200/25"
          : "hover:bg-white/6 focus-visible:bg-white/6"
      } ${className}`}
    >
      <span
        className={`${creating ? "desktop-creation-pulse" : ""} pointer-events-none flex ${creating || error ? "size-[64px]" : "size-[72px]"} items-center justify-center transition-transform group-hover:scale-[1.03] ${
          visibleIconSrc
            ? ""
            : "border border-white/10 bg-[linear-gradient(180deg,rgba(148,163,184,0.22),rgba(15,23,42,0.9))]"
        }`}
      >
        {visibleIconSrc ? (
          <img
            key={visibleIconSrc}
            src={visibleIconSrc}
            onError={() => setFailedIconSrc(visibleIconSrc)}
            alt=""
            className="pointer-events-none max-h-full max-w-full object-contain"
            draggable={false}
          />
        ) : (
          <span className="pointer-events-none text-lg font-semibold tracking-[0.08em] text-slate-100">
            {fallbackLabel}
          </span>
        )}
      </span>
      <span
        data-desktop-app-label="true"
        className={`pointer-events-none max-w-full ${creating || error ? "truncate" : "break-words"} text-[12px] leading-4 ${
          selected ? "font-semibold text-cyan-100" : "font-medium text-slate-100"
        }`}
      >
        {title}
      </span>
      {(creating || error) && (
        <span role="status" className={`text-[11px] leading-3 ${error ? "text-rose-200" : "text-cyan-100"}`}>
          {error ? "Creation failed — Retry" : "Creating…"}
        </span>
      )}
    </button>
  );

  if (actions.length === 0 && !onClick) {
    return trigger;
  }

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{trigger}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          collisionPadding={12}
          className="z-[70] min-w-[180px] overflow-hidden rounded-[1rem] border border-cyan-200/12 bg-[#060a0f]/96 p-1.5 text-slate-100 shadow-[0_28px_90px_rgba(0,0,0,0.6)] backdrop-blur-xl"
        >
          <div className="rounded-[0.85rem] border border-white/6 bg-[linear-gradient(180deg,rgba(103,232,249,0.06),rgba(255,255,255,0.02)_22%,rgba(255,255,255,0.01))] p-1">
            {onClick ? (
              <>
                <ContextMenu.Item
                  onSelect={() => onClick()}
                  className="flex cursor-default select-none items-center gap-3 rounded-[0.8rem] px-3 py-2 text-sm font-medium text-slate-100 outline-none transition-colors data-[highlighted]:bg-cyan-300/12"
                >
                  Open
                </ContextMenu.Item>
                <ContextMenu.Separator className="mx-2 my-1 h-px bg-white/8" />
              </>
            ) : null}

            {actions.map((action) => (
              <ContextMenu.Item
                key={action.label}
                onSelect={() => action.onClick()}
                className={`flex cursor-default select-none items-center gap-3 rounded-[0.8rem] px-3 py-2 text-sm outline-none transition-colors data-[highlighted]:bg-white/8 ${
                  action.tone === "secondary" ? "text-rose-200" : "text-slate-100"
                }`}
              >
                {action.icon ? <span className="inline-flex items-center justify-center">{action.icon}</span> : null}
                <span>{action.label}</span>
              </ContextMenu.Item>
            ))}
          </div>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});

DesktopActionCard.displayName = "DesktopActionCard";

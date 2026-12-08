import "./HomeButton.css";

export function HomeButton({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <button
      type="button"
      aria-label="Open Settings"
      title="Settings"
      className="home-settings-button fixed bottom-6 left-1/2 z-20 -translate-x-1/2 rounded-lg bg-transparent p-2 text-white opacity-85 transition-opacity hover:bg-transparent hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white motion-reduce:transition-none"
      onClick={onOpenSettings}
    >
      <svg
        viewBox="0 0 1024 1024"
        width={64}
        height={64}
        fill="none"
        stroke="currentColor"
        strokeWidth={19}
        aria-hidden="true"
        focusable="false"
        className="size-16"
      >
        <rect
          x={137}
          y={137}
          width={750}
          height={750}
          transform="rotate(30 512 512)"
          strokeWidth={12}
          strokeDasharray="42 29"
          strokeLinecap="round"
        />
        <rect
          x={206}
          y={206}
          width={612}
          height={612}
          transform="rotate(45 512 512)"
        />
        <rect
          x={266}
          y={266}
          width={492}
          height={492}
          transform="rotate(60 512 512)"
        />
        <rect
          x={316}
          y={316}
          width={392}
          height={392}
          transform="rotate(75 512 512)"
        />
        <rect x={348} y={348} width={328} height={328} />
      </svg>
    </button>
  );
}

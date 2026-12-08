import { useState } from "react";
import type { CreateAppInput } from "./useAppCreation";

export function CreateAppDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: CreateAppInput) => void;
}) {
  const [appName, setAppName] = useState("");
  const [appSlug, setAppSlug] = useState("");
  const [iconDescription, setIconDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const normalizedAppName = appName.trim();
  const normalizedAppSlug = appSlug.trim().toLowerCase();
  const canSubmit =
    normalizedAppName.length > 0 &&
    (!normalizedAppSlug || /^[a-z0-9][a-z0-9-]*$/.test(normalizedAppSlug));
  async function handleCreateApp() {
    if (!canSubmit) {
      setCreateError(
        normalizedAppName.length === 0
          ? "App name is required."
          : "Slug must use lowercase letters, numbers, and hyphens only.",
      );
      return;
    }

    onCreate({
      name: normalizedAppName,
      slug: normalizedAppSlug || undefined,
      iconDescription: iconDescription.trim() || undefined,
    });
    onClose();
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 px-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Create a new app"
        className="w-full max-w-md rounded-[1.5rem] border border-white/10 bg-[#10141a] p-5 shadow-[0_24px_84px_rgba(0,0,0,0.5)]"
      >
        <h3 className="text-lg font-semibold text-white">Create a new app</h3>
        <p className="mt-2 text-sm leading-6 text-slate-300">
          Start with the Softbox welcome screen and choose an icon.
        </p>
        <label
          htmlFor="create-app-name"
          className="mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-400"
        >
          Display name
        </label>
        <input
          autoFocus
          type="text"
          value={appName}
          onChange={(event) => {
            setAppName(event.target.value);
            setCreateError(null);
          }}
          id="create-app-name"
          placeholder="My App"
          className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-black/20 px-3 text-sm text-white outline-none transition-colors placeholder:text-slate-500 focus:border-cyan-300/50"
        />
        <label
          htmlFor="create-app-slug"
          className="mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-400"
        >
          Slug
        </label>
        <input
          type="text"
          value={appSlug}
          onChange={(event) => {
            setAppSlug(event.target.value);
            setCreateError(null);
          }}
          id="create-app-slug"
          placeholder="my-app"
          className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-black/20 px-3 text-sm text-white outline-none transition-colors placeholder:text-slate-500 focus:border-cyan-300/50"
        />
        <p className="mt-2 text-xs text-slate-500">
          Optional. Lowercase letters, numbers, and hyphens only. Softbox still
          creates a separate stable app id.
        </p>
        <label
          htmlFor="create-app-icon"
          className="mt-4 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-400"
        >
          Icon (optional)
        </label>
        <textarea
          value={iconDescription}
          onChange={(event) => {
            setIconDescription(event.target.value);
            setCreateError(null);
          }}
          rows={3}
          id="create-app-icon"
          placeholder="Describe your icon, e.g. a gold coin on a dark blue background. Leave blank to use the default icon."
          className="mt-2 w-full rounded-xl border border-white/10 bg-black/20 px-3 py-3 text-sm text-white outline-none transition-colors placeholder:text-slate-500 focus:border-cyan-300/50"
        />
        <p className="mt-2 text-xs text-slate-500">
          With Images connected, OpenAI can generate your icon. Otherwise, the
          app uses a default icon. Open the app and use chat when you’re ready
          to build it.
        </p>
        {createError ? (
          <p className="mt-3 text-sm text-rose-300">{createError}</p>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
            }}
            className="inline-flex h-9 items-center justify-center rounded-xl border border-white/10 bg-white/6 px-3.5 text-sm font-medium text-slate-200 transition-colors hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleCreateApp()}
            className="inline-flex h-9 items-center justify-center rounded-xl bg-cyan-300 px-3.5 text-sm font-medium text-black transition-colors hover:bg-cyan-200 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
          >
            Create app
          </button>
        </div>
      </div>
    </div>
  );
}

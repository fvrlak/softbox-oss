import { createRoot, type Root } from "react-dom/client";
import { bindApi, type HostedApi } from "../api";
import App from "../App";
type Context = {
  api?: HostedApi;
  root: HTMLElement;
  initialState: unknown;
  publishState(value: unknown): void;
  reportHealthy(): void;
  reportError(error: { message: string }): void;
};
let root: Root | undefined;
export function mount(ctx: Context) {
  unmount();
  bindApi(ctx.api);
  root = createRoot(ctx.root);
  root.render(
    <App
      hosted
      onHealthy={ctx.reportHealthy}
      onError={() => ctx.reportError({ message: "Database unavailable" })}
    />,
  );
}
export function unmount() {
  root?.unmount();
  root = undefined;
  bindApi(undefined, false);
}

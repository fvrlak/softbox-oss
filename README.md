<a id="readme-top"></a>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/softbox-github-hero-logo-for-light-theme.svg">
    <img src="docs/assets/softbox-github-hero-logo-for-dark-theme.svg" alt="Softbox" width="500">
  </picture>
</p>

<p align="center"><strong>Operating system for dynamic user interfaces.</strong></p>

<p align="center">
  <a href="#architecture"><img src="https://img.shields.io/badge/runtime-React%20%2B%20Vite-2563eb" alt="React and Vite"></a>
  <a href="https://www.convex.dev/"><img src="https://img.shields.io/badge/control%20plane-Convex-f97316" alt="Convex"></a>
  <a href="#architecture"><img src="https://img.shields.io/badge/storage-MinIO%20%2F%20R2-059669" alt="MinIO or Cloudflare R2"></a>
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#create-an-app">Create an App</a> ·
  <a href="#star-trek-interface">Star Trek Interface</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="./SETUP.md">Full Setup</a>
</p>

## What if apps were not fixed?

Most software ships with an interface someone designed ahead of time. Softbox explores a different model: apps that can change while you use them.

Ask for dark mode, a database, a different layout, or a new way to inspect your data. Softbox sends the request to an AI coding worker, builds a candidate version, lets you preview it, and only promotes it after health checks pass.

The mental model is closer to the computer in Star Trek than to a normal settings screen: describe what you need, and the interface adapts to the task.

## ELI5

- Softbox is like a computer desktop in your browser.
- You right-click the desktop, make a new app, and tell it what you want.
- Think of it as a sibling to bolt.new, v0, or Lovable, but with a different runtime model.
- If you do not like a button, want a new database, or need the app to behave differently, you tell Codex and it edits the app for you.

Hosted machines support Daytona or a VPS, with machine-local Codex, Claude Code
or OpenCode connections. New workspaces install prepared Tasks and Mini CRM.
Signed runner updates are owner-controlled and preserve existing apps. See the
[runner update guide](docs/runner-updates.md).

## Quickstart

Use Claude Code, Codex, or another agentic CLI tool, and give it `SETUP.md` to install Softbox.

For local development and tests:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
# Configure .env.development.local from dev/env.example; start Docker Desktop.
pnpm run doctor
pnpm dev
```

`pnpm dev` runs the shell, API and worker at `http://127.0.0.1:4173`, with local
Redis/MinIO and a separate Convex development database. Edits reload automatically.
`pnpm dev:seed` adds the local app fixtures; Ctrl+C stops the stack and preserves
data. `pnpm start` runs only the shell. See [SETUP.md](SETUP.md) for local setup
and the opt-in hosted deployment templates.

> [!NOTE]
> If you run into installation issues, ask your AI agent to inspect `/docs/` as a reference.

## How It Works

Softbox runs as a hosted desktop in your browser, with execution on Daytona or your own VPS. Create apps, select Codex, Claude Code or OpenCode, preview generated versions, and promote the version you want to keep. AI credentials and app data stay on your machine.

## Create an App

Let's say you want to create a calendar application.

1. Right-click the desktop.
2. Click `Create app`.
3. Choose a name. In this case, use `Calendar`.
4. Choose a slug. This is the internal Softbox name for the Vite application.
5. In the description, explain what the app should do.
6. Once the application is created, Softbox generates the default Vite boilerplate.
7. Prompt Softbox to generate the calendar app. For example: `create calendar app. basic stuff`

> Notice that the browser and prompt input do not reload. The prompt input wraps the Vite application, so you can keep interacting with the app while Softbox prepares the next version.

## Change the Interface

After generating the calendar app, let's say you do not like the background.

> [!TIP]
> You can think of Softbox as an interface that changes when you ask. Instead of waiting for developers to build a night theme, you can simply ask for one.

### Inspect mode

Click the prompt bar to enter inspect mode. From there, you can select elements to change or modify. For example, you might ask Softbox to move a sidebar into a modal instead of keeping it on the side.

## Add Backend State

A calendar also needs a backend. Prompt Softbox to create a SQL database, and the app can store data across future runs. The data persists between sessions.

## Preview, Promote, and Roll Back

If you are not satisfied with a generated version, roll back with one click.

## Switch Apps

When you want to switch applications, click `Back to desktop`.

## Change Wallpapers

You can also change the desktop background.

## Star Trek Interface

Dynamic interfaces make some applications feel closer to science fiction. In Star Trek, characters like Captain Picard or Geordi La Forge do not click through a fixed settings panel for every task. They ask the ship computer for the view, data, simulation, or adjustment they need, and the interface responds to the intent.

That is the mental model Softbox explores for normal software: instead of treating the interface as fixed, you describe the change you want and the app can be rewritten around that request.

Similar ideas show up across science fiction, from the Enterprise computer in Star Trek to ship computers in films like Alien. The important part is not the voice assistant. The important part is that the interface becomes something you can negotiate with.

In an earlier Space 3D demo, the prompt `lock my view to jupiter` asked Codex to rewrite the app code and point the camera at Jupiter. The old demo apps have since been removed; new apps start as normal React/Vite projects.

You can extend the same idea further. You might ask Softbox to show asteroids approaching Jupiter, zoom in on a specific asteroid, display its known orbital path, or add a panel for its mineral profile if the app has access to that data.

This means you do not need to hard-code every possible action, such as navigation, distance, camera movement, planet selection, asteroid overlays, or data panels. You can describe what you want, and Softbox can prepare a new version of the app.

This still has limitations. See [Limitations](#limitations).

## What Softbox Solves

Softbox is for exploring software that is not locked to one interface forever.

Traditional apps usually ask users to adapt to the product. Softbox explores the opposite direction: the app can adapt to the user by changing its own code, rebuilding, and shipping a new candidate version.

The generated result is still a real Vite application. Each app in Softbox is standalone-first, so it can be extracted from Softbox and run separately.

This repo is experimental. A basic generated calendar app will not replace a mature product like Google Calendar today. The point is to explore a different path: interfaces that can be negotiated, regenerated, previewed, and promoted as the user's needs change.

You can think of Softbox as:

- a builder app, similar to v0, bolt.new, or Lovable
- a novel and experimental runtime for dynamic interfaces

## Architecture

Softbox keeps the browser shell stable while app code changes underneath it. The shell records prompts and previews generated app versions. The runner asks the selected harness to edit the selected app workspace, builds a candidate version, uploads the artifacts, and only promotes the candidate after health checks pass.

## Limitations

Model inference is currently slow. Most changes require a few minutes of waiting.

## Requirements

| Requirement | Notes |
| --- | --- |
| Node.js 24 | Runtime for local checks and shell |
| pnpm 10.17.1 | Use pnpm at the repo root |
| Convex | Hosted control plane; separate development backend for local UI work |
| Coding harness | Codex, Claude Code or OpenCode with a machine-local connection |
| Daytona or VPS | Portable runner, isolated apps and persistent app services |
| Vercel and WorkOS | Hosted desktop, sessions and authenticated forwarding |

> WorkOS handles Softbox login. Configure your machine, harness and feature connections in Settings; see [portable operations](docs/machine-operations.md).

## Documentation

| Document | Use it for |
| --- | --- |
| [`docs/machine-operations.md`](./docs/machine-operations.md) | Portable setup, credentials, limits, costs and recovery |
| [`docs/test-account-reset.md`](./docs/test-account-reset.md) | Operator preview/reset of designated test accounts for onboarding |
| [`SETUP.md`](./SETUP.md) | Supported local and hosted workflows |
| [`AGENTS.md`](./AGENTS.md) | Repository instructions for coding agents |
| [`CLAUDE.md`](./CLAUDE.md) | Claude-specific repository instructions |
| [`skills/softbox-wrap-app/SKILL.md`](./skills/softbox-wrap-app/SKILL.md) | App onboarding and wrapper work |
| [`docs/shell-host-surface.md`](./docs/shell-host-surface.md) | Shell host surface notes |


## License

[MIT](./LICENSE)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

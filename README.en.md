<div align="center">

<img src="app/build/icon.png" width="96" height="96" alt="PurpleFlow logo">

# PurpleFlow

**Chat, tasks and design in one app for AI agents**

A free desktop app. Your Claude Code, Codex, Antigravity and OpenCode answer in chat, take a task from plan to pull request and edit mockups right on the canvas — and you see every step.

[![CI](https://github.com/PurpleSchool/purpleflow/actions/workflows/ci.yml/badge.svg)](https://github.com/PurpleSchool/purpleflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/PurpleSchool/purpleflow?include_prereleases&color=7c5cff)](https://github.com/PurpleSchool/purpleflow/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-7c5cff)](LICENSE)
![Status: beta](https://img.shields.io/badge/status-beta-e0a458)
![macOS · Linux · Windows](https://img.shields.io/badge/macOS_·_Linux_·_Windows-3b3d45)

[**Download**](https://github.com/PurpleSchool/purpleflow/releases/latest) · [Website](https://purpleschool.ru/flow) · [Getting started](#getting-started) · [Architecture](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md) · [Русский](README.md)

<img src="docs/screenshots/home.png" alt="PurpleFlow home screen: new chat, task or design" width="900">

</div>

> The interface, prompts and code comments are in Russian. Issues and pull requests in English are welcome.

## Three modes

A quick question goes to chat. A feature that should end in a pull request becomes a task. A screen that isn't built yet goes on the canvas. Agents, projects and history are shared across all three.

| Mode | What it does | Good for |
| --- | --- | --- |
| **Chat** | Ask, dig in and fix things as you go. The agent reads the project, runs commands and answers with tables — no pipeline. | Questions about code, small edits |
| **Task** | Agents take the task from plan to pull request: plan, approval, code, checks, review and acceptance. Every step is visible. | Features, bugs, refactoring |
| **Design** | A `.pen` mockup on a canvas. Edit it with the mouse or ask the agent — it changes blocks and tokens, and you see its cursor right on the mockup. | Screens, design systems, building from a mockup |

PurpleFlow has no agent of its own: it runs the `claude` ([Claude Code](https://docs.anthropic.com/en/docs/claude-code)), `codex` ([Codex](https://github.com/openai/codex)), `opencode` or `agy` (Antigravity CLI) you already have, and any of them can be turned off in settings. `opencode` connects any provider — OpenRouter, DeepSeek, local models; `agy` works through the PurpleSchool AI proxy or your Google account.

### Chat

A regular conversation with Claude Code or Codex, but with the project at hand: the agent runs the build, reads configs and edits files, and the answer comes with a table of checks. When the conversation grows into a feature, turn it into a task in one click.

<img src="docs/screenshots/chat.png" alt="Chat: the agent fixed the build and answers with a table of checks" width="900">

### Task

Describe the task, and the agents go through the pipeline on a separate branch and worktree. You're called twice: to approve the plan and to accept the result.

<img src="docs/screenshots/run-timeline.png" alt="Run screen: task stages on a timeline" width="900">

### Design

Open a `.pen` file from the project: layers, properties and the design system are at hand. Ask the agent and watch its cursor and the highlight on the block it's editing. Edits stay in the session until you press Save; if you don't like a turn, undo all of it with one button.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/design-agent.png" alt="The agent edits a mockup on the canvas"></td>
    <td width="50%"><img src="docs/screenshots/design-system.png" alt="Design system: tokens, themes and a consistency check"></td>
  </tr>
  <tr>
    <td><b>The agent on the canvas.</b> Its cursor and highlight show which block it's changing right now. The selected block's properties are on the right.</td>
    <td><b>Design system.</b> Tokens, themes and text styles shared by every mockup in a folder or pulled from a shared repository. The consistency check binds hand-typed values to tokens.</td>
  </tr>
</table>

From mockup to code: mention a mockup in a chat or task, and the agent builds it in your code, then starts the app itself and compares the page with the mockup at several screen sizes.

## How a task runs

A team of agents instead of one model: a strong model plans, a cheaper one writes, a different one checks. The eight stages can't be skipped — red tests or a reviewer finding send the task back to the executor, and two decisions stay with you. **Whoever writes the code doesn't accept it.**

```mermaid
flowchart LR
  A[Clarify] --> B[Plan] --> C{{Approve}} --> D[Implement] --> E[Checks] --> F[Review] --> G{{Accept}} --> H[Commit and PR]
  E -- red tests --> D
  F -- findings --> D
  G -- comments --> D
```

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/gate1-plan.png" alt="Plan approval"></td>
    <td width="50%"><img src="docs/screenshots/gate2-accept.png" alt="Acceptance: diff and decision"></td>
  </tr>
  <tr>
    <td><b>Plan approval.</b> See what the agent will do before the first line of code.</td>
    <td><b>Acceptance.</b> The diff, reviewer findings and your line comments, then merge or open a PR.</td>
  </tr>
</table>

| | Agent in a terminal | PurpleFlow |
| --- | --- | --- |
| Models | One for everything | Planner, executor and reviewer, each with its own model |
| Tests and linter | When the agent feels like it | Required; red tests go back to the executor |
| Review | None | A different model checks the diff against the plan |
| Browser check | None | A separate agent looks at the running app |
| Your part | Reread the whole diff | Approve the plan, accept the result |

## Features

- **Quick setup:** pick a main agent and a preset — Economy, Balanced or Maximum quality — and roles and models are assigned for you. The reviewer always runs on a different model from the executor.
- **Different models per role:** planner, executor and reviewer can each get their own `claude`, `codex`, `opencode` or `agy` and model. Most of the work is implementation, so put a cheaper model there and keep a strong one on plan and review.
- **Modes:** quick fix, bug (a failing test reproduces the bug first), task, large task (phased implementation), refactoring (checks must be green before and after). Not sure — press Auto.
- **Checks:** lint and tests run against the run's worktree and are compared with the base code, so pre-existing failures are not blamed on the task. Flaky tests are detected and retried.
- **Visual check:** a separate agent opens the app in a browser and looks at the result; the agent can start the dev server itself and compare the page with a mockup.
- **Isolation:** each task gets its own worktree and `purpleflow/…` branch. Your working copy doesn't change; merging or opening a PR is up to you.
- **Multiple repositories:** pick a folder with several repositories (say, `api` and `web`) — the agent edits them in one task, and commit, merge and PR happen in each.
- **Pull requests on GitHub,** with CI status and a follow-up round on review comments and failed checks.
- **Run manager:** a chat next to the run — ask how it's going or steer it.
- **Everything in one window:** a built-in browser (tabs, screen size, Pick element), terminal, file tree, git and branches, and the mockup next to the chat — in the right panel beside the agent.
- **Composer:** files via `@`, skills via `/`, images and video, voice input. MCP servers and skills are set up in settings.
- **Limits at a glance:** Claude and Codex limits and the PurpleSchool credit balance at the bottom of the sidebar.
- **Recovery:** close the app mid-run and continue the run after restart.

## What to run it on

The app is free either way.

| Your own subscriptions | PurpleSchool credits |
| --- | --- |
| Claude Pro / Max or ChatGPT Plus / Pro: PurpleFlow runs Claude Code and Codex under your sign-in. Press Skip on first launch — no registration, usage comes out of your subscription limits. | All models through one subscription, paid in rubles, with requests going through the PurpleSchool AI proxy. Credit usage is shown in every run. After signing up and confirming your email you get **500,000 credits** to try it. |

## Getting started

**New to the terminal?** Download the installer: it sets up PurpleFlow, Node.js, Git and the agents, and connects Claude Code, Codex and your editors to PurpleSchool models with a few toggles.

| macOS | Windows | Linux |
| --- | --- | --- |
| [PurpleFlow-Installer.dmg](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer.dmg) | [x64](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer-x64.exe) · [ARM](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer-arm64.exe) | [deb (Ubuntu, Debian)](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer-amd64.deb) · [rpm (Fedora, RHEL)](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer-x86_64.rpm) · [AppImage](https://github.com/PurpleSchool/purpleflow/releases/latest/download/PurpleFlow-Installer-x86_64.AppImage) |

**Arch Linux:** `yay -S purpleflow-bin` from the [AUR](https://aur.archlinux.org/packages/purpleflow-bin) — updates come through pacman. Or grab the `.pacman` package from [Releases](https://github.com/PurpleSchool/purpleflow/releases/latest): `sudo pacman -U PurpleFlow-*.pacman`, and the app updates itself from then on.

Or step by step:

You need Node.js ≥ 22.18, git, and the agents:

```bash
npm i -g @anthropic-ai/claude-code @openai/codex @fission-ai/openspec
```

```bash
npm install
```

```bash
npm run dev
```

On first launch the app finds `git`, `claude`, `codex` and `openspec` in your login shell's PATH. You can also point to each tool manually.

The optional PurpleSchool account provides an AI proxy for `claude` and `codex`. Without an account, the agents run on your own subscriptions. To remove the account entirely (sign-in screen, Account and Usage tabs, default proxy URLs), run or build with `PURPLEFLOW_ACCOUNT=off`. Everything provider-specific lives in `app/src/main/provider.ts`.

**Updates and releases.** The app checks GitHub releases on launch and every 6 hours and offers to update; downloading and restarting happen on a button press. To release, run `npm run release -- 0.2.0` from `main`: the tag makes CI build all platforms into a draft release, and users get the update once you publish the draft. This needs a public repository and, for macOS, Developer ID signing secrets (see the Russian README): an unsigned macOS app can't update itself and shows a manual download link instead.

## Building

```bash
npm run dist:mac -w @purpleflow/app
```

`dist:win` and `dist:linux` work the same way. The output goes to `app/release/`. Signing and notarization settings are described in the Russian README, in the «Сборка» section.

## Development

```bash
npm run check
```

This runs typecheck, ESLint, Prettier and tests, the same as CI. The pipeline tests drive a whole run on a temporary git repository with real git and openspec and fake agents. They need neither `claude` nor `codex` and finish in seconds.

Window end-to-end tests and the real-CLI check run separately:

```bash
npm run test:e2e                      # real window and git, fake claude; spends no tokens
npm run check:agents -w core          # claude and codex versions, gh output format
npm run check:agents -w core -- --live  # also a short request to the agents; spends tokens
```

A sample project to try a run on:

```bash
npm run make-sample -- ~/purpleflow-sample
```

## Repository layout

```
core/       orchestrator core, plain TypeScript, no Electron
  src/      kernel → stages/ + services/ → engine → orchestrator (see ARCHITECTURE.md)
  prompts/  stage prompts and the reviewer's JSON schema
app/        Electron + electron-vite + React; the core runs in a utilityProcess
installer/  one-screen installer: PurpleFlow, Node.js, Git, agents and PurpleSchool connections
examples/   sample projects for trying runs end to end
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the process model, the core's layers and the IPC contract. The architecture doc is in Russian; the diagrams and file names should be easy to follow.

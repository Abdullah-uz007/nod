# Nod: system design

Nod is a small desktop app that answers your AI coding agents' permission prompts from a floating card. When Claude Code or Codex needs your OK to run a command or edit a file, the card appears on top of whatever you're doing. You read exactly what the agent wants, then allow or deny it with a click or a shortcut, without switching windows.

This document explains how it works and why it's built this way.

## The problem

Coding agents pause and wait whenever they need permission. The prompt lives inside the agent's own terminal or app, so you either keep that window in front of you or keep checking on it. If you're in a browser, an editor, or a meeting, the agent sits idle until you notice.

## Goals

1. **Answer from anywhere.** The card shows up over any app and never steals keyboard focus.
2. **When anything fails, hand back to the agent.** If Nod is closed, paused, crashes, or you don't answer, the agent shows its own prompt, as if Nod weren't installed. A failure never approves anything, and Nod can never hang an agent. Nothing is approved unless you approve it, on the card or with a rule you wrote.
3. **Show exactly what you're approving.** You see the full command, a diff for edits, or the URL, plus plain-language warnings for risky actions.
4. **Work everywhere.** Windows, macOS, and Linux, with Claude Code and Codex.
5. **Be easy to install and remove.** One command adds the hooks and one removes them. Every file it edits gets a backup first.
6. **Be easy to contribute to.** No framework, no build step, and no runtime dependencies besides Electron.

Out of scope for v1: approvals from your phone, editing a command before you approve it, and chat apps like ChatGPT or claude.ai, which have no hook API.

## How the agents let other programs answer

Both agents have a `PermissionRequest` hook. It fires only when the agent is about to ask you something, so it never fires for actions you've already allowed.

| | Claude Code | Codex |
|---|---|---|
| Hook | `PermissionRequest` | `PermissionRequest` |
| How it reaches Nod | **HTTP hook.** Claude Code POSTs the request JSON straight to Nod. No script is involved. | **Command hook.** Codex runs `bridge/nod-hook.js`, which forwards the request to Nod. Codex has no HTTP hooks. |
| Allow | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` | Same |
| Always allow | Allow, plus `updatedPermissions` echoing one of Claude Code's own `permission_suggestions` | Not supported (Codex rejects the field) |
| Deny | `"decision":{"behavior":"deny","message":"…"}` | Same |
| No answer | An empty response, so Claude Code shows its own dialog | Empty output with exit 0, so Codex shows its own prompt |
| If the hook fails or times out | Not a blocking error, so the normal dialog appears | The hook run fails, so the normal prompt appears |
| Native prompt while Nod waits | Claude Desktop and the IDE extensions show their prompt at the same time; whichever answer comes first wins. In the terminal, Claude Code waits for the hook. | Codex waits for the hook, then shows its prompt |
| One-time setup | Adds a hook to `~/.claude/settings.json` | Adds a hook to `~/.codex/hooks.json`, then you trust it once in Codex (`/hooks`, or **Settings → Hooks** in the app) |

Facts above come from the Claude Code hooks reference (code.claude.com/docs/en/hooks) and the Codex hooks docs and source (`codex-rs/hooks`). They were checked against Claude Code 2.1.330 and the Codex desktop app 26.1201 (codex-cli 0.174) with real end-to-end tests (see Testing).

Codex hands the hook command to the system shell (`cmd.exe` on Windows), so the command Nod installs has no quotes in it. On Windows it uses short 8.3 paths instead (`C:\PROGRA~1\nodejs\node.exe`). A command without quotes reaches the shell intact however it's passed along, including when it's escaped C-style on the way, and a test runs it every one of those ways. Setup copies the bridge to `~/.nod/bridge/` and points the hook at that copy, so the command stays the same when Nod updates or the project moves. That matters because Codex ties its trust to the exact command. Packaged builds run the copy with the app's own runtime, so Node doesn't need to be installed.

Codex runs the hook only when it would ask you. In the live test, a command that needed the network reached Nod as `tool_name: "Bash"` with `tool_input: {command, description}`, and Allow let it run. In the Codex app that takes **Approve for me** mode (`on-request`, with Nod's hook running before ChatGPT's automatic review). **Full access** (`never`) never asks, and **Ask for approval** (a granular policy with `sandbox_approval: false`) refuses commands that need more access instead of asking.

## Architecture

```mermaid
flowchart LR
  CC[Claude Code] -- "HTTP POST\n(hook JSON)" --> S
  CX[Codex] -- spawns --> B[nod-hook.js\nbridge]
  B -- "HTTP POST" --> S
  subgraph Nod [Nod app]
    S[Local server\n127.0.0.1:46630] --> N[Normalize +\nrisk check]
    N --> Q[Request queue\nmain process]
    Q <-- IPC --> W[Floating card\nsandboxed renderer]
    T[Tray menu +\nglobal shortcuts] --> Q
  end
```

The HTTP request stays open, which makes it a long poll, until you decide. **The HTTP response body is the hook's answer.** That one idea keeps the whole system simple. Nod doesn't need callbacks, a database, or a daemon protocol: an agent asks, Nod holds the line, and you answer.

### Components

| Component | File | Job |
|---|---|---|
| Local server | `src/core/server.js` | Listens on `127.0.0.1` only. Authenticates each request, holds it open until it's decided, and notices when the agent hangs up. |
| Normalizer | `src/core/normalize.js` | Turns each agent's payload into one card model: title, command, diff, file, URL, or JSON. |
| Risk check | `src/core/risk.js` | Spots destructive or sensitive actions and explains them in plain words. It warns and slows Allow down; it never blocks. |
| Patch and diff | `src/core/patch.js`, `src/core/diff.js` | Renders Claude Code edits and Codex `apply_patch` changes as compact diffs. |
| Decisions | `src/core/decisions.js` | Builds each agent's exact response JSON. |
| Setup | `src/core/setup.js`, `scripts/setup.js` | Safely adds or removes Nod's hooks in each agent's config. |
| Bridge | `bridge/nod-hook.js` | A dependency-free Node script for agents that only run commands, like Codex. Fails open. |
| Queue and rules | `src/core/controller.js` | Keeps waiting requests in order and enforces the decision rules: only the card on top can be answered, Allow waits out the arming delay, and every request gets exactly one answer. Plain logic with no Electron, so it's unit tested. |
| Placement and shortcuts | `src/core/layout.js`, `src/core/keys.js` | Where the card sits on each display, and which global shortcuts are valid and how they're labeled on each platform. |
| App shell | `src/main/*.js` | The window, tray menu, global shortcuts, settings, IPC, and the connect and disconnect dialogs. |
| Rules | `src/core/rules.js` | One set of never-allow and allow rules for every agent. Checks each request before a card is shown (see Rules and history). |
| History | `src/core/history.js` | A local log of every request and who answered it, with secrets masked. |
| Card UI | `src/renderer/index.html`, `app.js`, `styles.css` | Plain HTML, CSS, and JS. Display only: it never sees raw payloads, only the normalized card. |
| History & rules window | `src/renderer/panel.*` | Browse and export the history, and add or remove rules. |

## Request lifecycle

```mermaid
sequenceDiagram
  participant A as Agent
  participant S as Nod server
  participant M as Main process
  participant U as Card (you)
  A->>S: POST /v1/hooks/claude (tool, input, cwd)
  S->>S: check token, Host, no Origin, JSON
  alt Nod is paused, or the tool needs a real conversation
    S-->>A: 200, empty body (agent shows its own prompt)
  else
    S->>M: request(id, agent, payload)
    M->>M: normalize, assess risk, enqueue
    M->>U: show card (without taking focus), chime, register shortcuts
    U->>M: Allow / Always allow / Deny / Answer in agent
    M->>S: decision
    S-->>A: 200 + hook decision JSON
  end
  Note over A,S: If the agent hangs up first (you answered in the agent,<br/>pressed Esc, or it timed out), the card closes as "Answered in Claude Code"
```

Some tools need a real conversation, not a yes or no: `AskUserQuestion` (Claude asks you to pick an option) and `ExitPlanMode` (Claude shows you a plan). Nod passes these straight back so the agent's own UI handles them.

## Failure modes

Every path below ends at the agent's own prompt. None of them ends in a silent approval or a stuck agent.

| What happens | Result |
|---|---|
| Nod isn't running | Claude Code's connection is refused, which is a non-blocking error, so its dialog appears. The bridge prints nothing and exits 0, so Codex's prompt appears. |
| Nod is paused from the tray | Nod answers at once with no decision, so the agent's prompt appears. |
| You don't answer within the timeout (10 minutes by default) | The agent gives up on the hook and shows its prompt. The card closes as "Timed out". |
| You answer in the agent first | The agent hangs up, Nod notices the closed connection, and the card closes. |
| Nod crashes mid-request | The socket closes and the agent treats it as a failed hook, so its prompt appears. |
| Payload is malformed | Nod returns 400, the agent treats it as a failed hook, and its prompt appears. |
| The port is taken | The tray says so and the hooks fail open. Change the port in `~/.nod/config.json` and run setup again. |

## Security model

Anything that can approve actions for an AI agent is a security boundary, so Nod is built like one.

1. **Loopback only.** The server binds to `127.0.0.1`, never `0.0.0.0`.
2. **Token auth.** Every request needs a random 256-bit bearer token, compared in constant time. It's stored in `~/.nod/config.json`, readable only by you.
3. **Browser-proof.** Web pages can send requests to localhost, so Nod rejects any request with an `Origin` header, checks the `Host` header (which blocks DNS rebinding), and accepts only `application/json`.
4. **One-way door.** HTTP can only *ask*. No endpoint approves anything. Decisions come only from your click or your shortcut in the app.
5. **The card can't be tricked into clicking itself.** The renderer is sandboxed, with context isolation, no Node, and a strict Content Security Policy. Agent text is always inserted as text, never as HTML. A command like `<img src=x onerror=…>` shows up as literal characters.
6. **No focus stealing.** The card appears without taking keyboard focus, so pressing Enter in your editor can't approve anything.
7. **Arming delay.** Buttons wake up 0.6 s after the card appears (1.2 s for risky actions), so a click meant for the window underneath can't land on Allow. The main process enforces this too.
8. **Risk hints.** Nod flags deletes, force pushes, scripts piped from the internet, admin rights, credential files, and edits to the agent's own settings or hooks. On risky actions, Allow becomes "Allow anyway".
9. **Codex's trust review stays.** Nod never writes Codex's trust state. You approve the hook yourself in Codex.
10. **Reversible setup.** Every edited file is backed up first. Uninstall removes only Nod's entries, and Codex's other hooks keep their positions so their trust isn't reset.
11. **Rules are a narrow exception, not a bypass.** Never-allow rules always win. Allow rules never override a risk warning and only cover simple, fully visible requests (see Rules and history). Every decision a rule makes is shown briefly and written to the history.
12. **The history keeps secrets out.** Values that look like API keys, tokens, passwords or credentials in URLs are masked before anything is written to disk.

What Nod doesn't defend against: malware already running as your user. Such code can edit your agent settings directly, with or without Nod.

## The card model

```js
{
  id: "c8f1…",                 // Nod's own id (the hook input has no stable id)
  agent: "claude",             // "claude" | "codex"
  agentName: "Claude Code",
  project: "my-app",           // basename of cwd
  cwd: "/Users/me/code/my-app",
  sessionId: "abc123",
  kind: "shell",               // shell | edit | write | read | web | mcp | agent | other
  title: "Run a command",
  summary: "Install dependencies",            // the agent's own description, if any
  detail: { type: "command", text: "npm install express", shell: "bash" },
  // or { type: "diff", files: [{ path, status, lines: [{ t: "+", s: "…" }] }] }
  // or { type: "file", path, preview, lineCount } | { type: "url", url, host, note }
  // or { type: "json", text }
  risk: { level: "careful", reasons: ["Deletes files recursively"] },
  alwaysAllow: { label: "Always allow", hint: "Adds Bash(npm install:*) to this project" } | null,
  receivedAt: 1765843200000,
  timeoutMs: 600000
}
```

## Rules and history

Nod's two safety features beyond the card itself.

### Rules

One rules file covers every agent: `~/.nod/rules.json`. You manage it from **History & rules** in the tray menu, from the card, or by hand.

```json
{
  "version": 1,
  "rules": [
    { "id": "r1", "action": "deny", "agent": "any", "kind": "shell", "pattern": "*rm -rf /*", "note": "Never wipe a disk" },
    { "id": "r2", "action": "allow", "agent": "any", "kind": "shell", "pattern": "npm test*", "project": "C:/code/acme-web" }
  ]
}
```

| Field | Meaning |
|---|---|
| `action` | `deny`: never allow, so Nod answers no at once. `allow`: allow without asking. |
| `agent` | `claude`, `codex`, or `any` |
| `kind` | What the pattern is matched against: `shell` (the full command), `edit` (any change to files, new ones included; `write` means the same) and `read` (file paths, relative to the project), `web` (the host), `mcp` (`server/tool`), or `any` (never-allow rules only; checked against all of these, and `*` also crosses folders) |
| `pattern` | `*` matches anything. In paths, `*` stays inside one folder and `**` crosses folders. |
| `project` | The project folder the rule applies to. Leave it out for every project. |

Each request is checked in this order:

1. **Never-allow rules win.** If one matches, Nod answers no straight away, with the rule's note as the reason. A chained command (`a && b`, `a | b`, `a; b`) is checked part by part too, so putting something in front can't dodge a rule. Case doesn't matter here.
2. **Rules never override a warning.** If the risk check flags the request, it comes to you, whatever the allow rules say.
3. **Allow rules only cover simple, fully visible requests.** A command qualifies only without chaining, pipes, redirection or substitution, and it must match in full, case included. A change to several files qualifies only if every file matches.
4. Anything else shows the card, as before.

Rules match the full request, never the shortened text the card shows. An allow from a rule is the same answer as clicking Allow: Nod never grants more than the agent asked for. On a Codex card, **Always allow** creates a project rule for the command's prefix, such as `npm install*`. For interpreters like `node`, `python` or `bash`, where a prefix would allow any script, it uses the exact command instead. Claude Code cards keep Claude Code's own "always allow" rules.

When a rule decides, a short card says so ("Blocked by your rule"), so nothing happens out of sight.

### History

Every request and its outcome is added to `~/.nod/history.jsonl` on your computer: when, which agent and project, what it asked, the risk level, and who answered it (you, a rule, the agent's own prompt, or the timeout). Values that look like secrets are masked before they're written. Each entry stores the SHA-256 hash of the one before it, so editing or removing an entry outside Nod breaks the chain, and the window says so. Trimming the oldest entries is expected and doesn't. The history keeps the latest 5,000 entries, and you can export it as JSON or CSV, clear it, or turn it off. CSV cells that a spreadsheet would run as a formula are escaped, because agents choose that text.

## Technology choices

| Choice | Why | Trade-off |
|---|---|---|
| Electron | One codebase for Windows, macOS, and Linux. It gives real transparent always-on-top windows, a tray, global shortcuts, and a web-tech UI that's easy to make beautiful and easy to contribute to. | Larger download: the Windows installer is about 108 MB, nearly all of it Electron's runtime (Nod's own code is about 300 KB). Tauri would be smaller, but every contributor would need a Rust toolchain. |
| No framework, no bundler | You can read the whole app in an afternoon and `npm start` just works. | Hand-written DOM code. |
| Zero runtime dependencies | Fewer supply-chain risks for a tool that sits on a security boundary. | A few small utilities written by hand, like the PNG icon encoder and the diff. |
| Claude Code via an HTTP hook | Nothing extra to install and no process spawned per request. | Claude Code 2.1 or later. |
| Codex via a Node bridge | Codex hooks run commands only. | When running from source, it uses the Node on your PATH. Packaged builds run the bridge with the app's own runtime, so Node isn't needed. |
| Node's built-in test runner | Tests need no dependencies either. | |

## UX spec

- **Card:** 380 px wide with a 18 px radius. It shows the agent and project at the top, then a title and plain-language summary, then the details (command, diff, file preview, or URL), then actions.
- **Actions:** **Deny** and **Allow** (primary), plus **Always allow** when Claude Code suggests a rule, and **Answer in Claude Code** or **Answer in Codex**, which hands the decision back.
- **States:** arriving, arming, pending, deciding (the button morphs into a check or cross), and closed (as allowed, denied, answered elsewhere, or timed out).
- **Queue:** the top card is fully visible and up to two more peek out behind it, with a "1 of 3" counter.
- **Shortcuts:** `Ctrl+Alt+Y` allows and `Ctrl+Alt+N` denies (`⌥⌘Y` and `⌥⌘N` on macOS). They're global, registered only while a card is waiting. When the card has focus, `Y` and `N` work too. Both can be changed in the settings file (`ui.allowKey`, `ui.denyKey`), which matters on keyboard layouts where `Ctrl+Alt` is AltGr and types characters.
- **Placement:** on the display under your mouse, in a corner you choose (bottom right by default on Windows and Linux, top right on macOS).
- **Themes:** follows the system, or set dark or light. Honors reduced motion and high contrast.
- **Accessibility:** the card is an `alertdialog` with a live-region announcement, real buttons, visible focus rings, and full keyboard use.
- **Sound:** a soft two-note chime synthesized with Web Audio, so there are no audio files. You can turn it off.
- **Timeout bar:** a hairline along the bottom of the card shows how long until the agent takes the question back.

## Testing

- **Unit** (`npm test`): risk rules, normalization for every tool type, patch parsing, diffing, decision JSON, setup merges, the queue rules, card placement, and shortcut parsing. They use temporary folders and never your real config.
- **Integration** (`npm test`): server round trips (auth, Origin and Host checks, hang-up detection, pause) and the bridge (forwarding, and failing open when Nod is down). The exact Codex command is also run through the shell every way it might arrive: raw, wrapped in quotes, and escaped C-style.
- **App end to end** (`npm run e2e`): starts the real app with a throwaway settings folder, sends hook requests the way an agent does, clicks the real buttons through the DevTools protocol, and checks every answer. It also builds and clicks the real tray menu to test pausing and moving the card, checks that rules answer (and refuse chained commands), that the history records every answer, and that the History & rules window lists and adds rules. Set `NOD_E2E_APP` to run it against a packaged build.
- **Live agents:** `node scripts/verify-claude.js` runs a real `claude -p` session whose PermissionRequest hook points at Nod's server, answered with Deny. The hook is passed with `--settings`, so your own settings files are untouched. This checks the real payload shape without approving anything, and uses a little of your Claude usage. Codex was checked by hand in its desktop app: a real request reached the card, and Allow let the command run.
- **Visual** (`npm run screenshots`): renders every card type offscreen into `docs/images/`.

## Roadmap

- Signed installers for each platform (the GitHub Actions workflow already builds unsigned ones).
- An automated live check for Codex, like the one for Claude Code.
- Enforce never-allow rules even in full-access modes, where agents never ask, by also listening to the agents' `PreToolUse` hooks.
- More agents with blocking hooks: Gemini CLI, Cursor, and GitHub Copilot CLI.
- Edit a Claude Code command before allowing it (`updatedInput`).
- "Agent finished" notifications using `Stop` hooks.
- Approvals from your phone through an end-to-end encrypted relay.

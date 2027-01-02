# Nod: system design

Nod is a small desktop app that answers your AI coding agents' permission prompts from a floating card. When Claude Code or Codex needs your OK to run a command or edit a file, the card appears on top of whatever you're doing. You read exactly what the agent wants, then allow or deny it with a click or a shortcut, without switching windows, and with a no you can say what to do instead. When Claude Code gives you options to choose from, you choose on the card too, and when an agent has finished something longer, a card tells you. Your own rules can answer requests for you, and the ones that stop or ask hold even when the agent runs without asking. And one switch stops every agent at once.

This document explains how it works and why it's built this way.

## The problem

Coding agents pause and wait whenever they need permission. The prompt lives inside the agent's own terminal or app, so you either keep that window in front of you or keep checking on it. If you're in a browser, an editor, or a meeting, the agent sits idle until you notice. The same goes for the end of its work: until you look, you don't know that it's done, or how it went.

The other way out is to let the agent run without asking, in Claude Code's Auto mode or Codex's Full access. Then nothing waits, but a push or a publish goes through as easily as everything else.

## Goals

1. **Answer from anywhere.** The card shows up over any app and never steals keyboard focus.
2. **When anything fails, hand back to the agent.** If Nod is closed, paused, crashes, or you don't answer, the agent shows its own prompt, as if Nod weren't installed. A failure never approves anything, and Nod can never hang an agent. Nothing is approved unless you approve it, on the card or with a rule you wrote. Where one of your never-allow or always-ask rules applies and nobody can be asked, the action doesn't run.
3. **Keep your rules in every mode.** What you never allow stays blocked and what you always want to see comes to you, also when the agent runs without asking, and also while Nod is closed.
4. **Show exactly what you're approving.** You see the full command, a diff for edits, or the URL, plus plain-language warnings for risky actions.
5. **Work everywhere.** Windows, macOS, and Linux, with Claude Code and Codex.
6. **Be easy to install and remove.** One command adds the hooks and one removes them. Every file it edits gets a backup first.
7. **Be easy to contribute to.** No framework, no build step, and no runtime dependencies besides Electron.

Out of scope for v1: approvals from your phone, editing a command before you approve it, and chat apps like ChatGPT or claude.ai, which have no hook API.

## How the agents let other programs answer

Nod uses three hooks that both agents have. `PermissionRequest` fires only when the agent is about to ask you something, so it never fires for actions you've already allowed. `PreToolUse` fires before every action, whether the agent would ask or not. `Stop` fires when the agent has finished.

### When the agent asks: `PermissionRequest`

| | Claude Code | Codex |
|---|---|---|
| Hook | `PermissionRequest` | `PermissionRequest` |
| How it reaches Nod | **HTTP hook.** Claude Code POSTs the request JSON straight to Nod. No script is involved. | **Command hook.** Codex runs `bridge/nod-hook.js`, which forwards the request to Nod. Codex has no HTTP hooks. |
| Allow | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` | Same |
| Always allow | Allow, plus `updatedPermissions` echoing one of Claude Code's own `permission_suggestions` | Not supported (Codex rejects the field) |
| Deny | `"decision":{"behavior":"deny","message":"…"}`. The model reads the message, so that's where your note goes. | Same |
| Answer a question | Allow, plus `updatedInput`: the questions, and your `answers` by question, such as `{"Which database?":"Postgres"}` | Not possible. No hook runs when Codex asks you something. |
| No answer | An empty response, so Claude Code shows its own dialog | Empty output with exit 0, so Codex shows its own prompt |
| If the hook fails or times out | Not a blocking error, so the normal dialog appears | The hook run fails, so the normal prompt appears |
| Native prompt while Nod waits | It's up at the same time, in the desktop app, the IDE extensions and the terminal. Whichever answer comes first wins, and the other prompt goes away. | Codex waits for the hook, then shows its prompt |
| One-time setup | Adds Nod's hooks to `~/.claude/settings.json` | Adds Nod's hooks to `~/.codex/hooks.json`, then you trust them once in Codex (`/hooks`, or **Settings → Hooks** in the app) |

Facts above come from the Claude Code hooks reference (code.claude.com/docs/en/hooks) and the Codex hooks docs and source (`codex-rs/hooks`). They were checked with the real programs: Claude Code 2.1.330, 2.1.355 and 2.1.358, and Codex 0.174 and 0.180 (see Testing).

A no with a note reaches the model as "The user denied this request from Nod. To tell you how to proceed, the user said:", and then your words. Claude Code says nearly the same when you write to it in its own window. It passes on all of it, also to subagents. So does Codex, with one exception: when Codex itself asks about a command, its model gets no more than 900 bytes of the answer, and the middle is what's missing. That's why a note for Codex ends at 600 characters, and one for Claude Code at 4,000. The field on the card counts down the last 60.

Claude Code doesn't tell its hooks when you answer in its own window: the request to Nod just stays open. But it writes the next step to the chat's transcript, and every hook payload says where that file is. So while a Claude Code card is up, `src/core/transcript.js` follows the end of the file, and the card closes when this one action starts, ends or is refused there. In 2.1.330, and for subagents, a yes only shows once the action is done. If the format of the file ever changes, the card simply stays up until you close it.

Claude Code's questions (its `AskUserQuestion` tool) come through the same hook, in every mode but `dontAsk`, where Claude Code turns down its own questions. The answer is a yes with the question's input in it, and with `answers` added: the text of each question, and the label you chose. Several choices are joined with commas, and your own words go in as they are. Claude Code then takes its own prompt away and tells the model what you chose. Because answers go back under the text of their question, and because half an answer could mislead the model, Nod shows questions only when it can show and answer all of them: up to four, all different, with up to eight options each. Any others stay in Claude Code's own window.

Codex runs the hook command in the session's shell. On Windows that's PowerShell, or `cmd.exe` when Codex knows no shell, and the two don't agree on quotes, variables or `&&`. So the command Nod installs is made of plain words that both understand, with short 8.3 paths where a folder has a space in its name (`C:\PROGRA~1\nodejs\node.exe`). Sometimes that isn't enough: the app's own runtime needs a variable set, and drives other than C: often have no short names. Then the command starts a `cmd.exe` of its own, with everything else in one pair of quotes. In there, the program is found on a `PATH` with only its own folder, never in the folder Codex works in, where a project could have put its own `node.exe`. A test runs both forms in both shells, from folders with unusual names. Setup copies the bridge to `~/.nod/bridge/` and points the hook at that copy, so the command stays the same when Nod updates or the project moves. That matters because Codex ties its trust to the exact command. Packaged builds run the copy with the app's own runtime, so Node doesn't need to be installed.

Codex runs this hook only when it would ask you. In the live test, a command that needed the network reached Nod as `tool_name: "Bash"` with `tool_input: {command, description}`, and Allow let it run. In the Codex app that takes **Approve for me** mode (`on-request`, with Nod's hook running before ChatGPT's automatic review). **Full access** (`never`) never asks, and **Ask for approval** (a granular policy with `sandbox_approval: false`) refuses commands that need more access instead of asking.

### Before every action: `PreToolUse`

Never-allow and always-ask rules would be worth little if they only applied when the agent feels like asking. So a small script, `~/.nod/bridge/nod-rules.js`, checks them before every action.

| | Claude Code | Codex |
|---|---|---|
| How it runs | A program and its arguments, with no shell between: `node nod-rules.js claude` | A shell command: `node nod-rules.js codex 600` |
| No rule applies | No output, so the agent's own settings decide | Same |
| Never allow | `"permissionDecision":"deny"` with the reason. It holds in every mode. | Same |
| Always ask | `"permissionDecision":"ask"`. Claude Code then asks in every mode, and its question reaches the card through `PermissionRequest`. `claude -p` has nobody to ask, so there it means no. | Codex ignores `"ask"` and runs the action, so the check holds it instead: it passes the action to Nod, which shows the card. Only a yes lets it go on, and a no brings your note back as the reason. |
| You've stopped everything | Deny, plus `"continue":false`, which ends the turn. On its own, `"continue":false` would let the action run first. | Deny, and nothing else. With `continue` in it, Codex drops the whole answer and runs the action. |
| The check fails or can't start | `"onFailure":"block"` stops the action (Claude Code 2.1.295 or later) | Codex runs the action. It has no setting like that. |
| What never reaches it | Files mentioned with `@`, and commands a skill runs while it loads | The hosted web search, and text typed into a program that's already running |

It's a script and not another HTTP hook for two reasons: it has to work while Nod is closed, and an HTTP hook that gets no answer lets the action go ahead. The script never says "allow". It denies, asks, or stays silent, so it can't grant anything the agent's own settings wouldn't.

`src/core/bundle.js` packs the check and everything it needs into that one file. It doesn't depend on where the app is installed, and an update replaces it in one step, so an agent never runs half of one. Nod starts it with the Node on your `PATH`, which is faster to start, or with the app's own runtime when there is none. In that last case the hook has no `onFailure`, because uninstalling the app would otherwise leave Claude Code unable to do anything.

Codex's newer models don't call tools directly. They write a small script that calls them ("code mode"), and the hook runs for every call inside it. A held call keeps that script waiting. After 30 seconds, Codex tells the model that its script is still running, and the model usually waits on. If it gives up instead, Codex stops the check, the card closes, and the action never runs.

The script leaves a mark in `~/.nod/bridge` when it runs, at most once a minute. That's how **History & rules** can say whether an agent really runs the check, or is only connected (a session that hasn't restarted yet, or a Codex hook you haven't trusted).

### When the work is done: `Stop`

| | Claude Code | Codex |
|---|---|---|
| Hook | `Stop`, and `StopFailure` when an error ended the work | `Stop`. After an error, no hook runs. |
| How it reaches Nod | A program and its arguments: `node nod-hook.js finished claude` | A shell command: `node nod-hook.js finished codex` |
| What it brings | The agent's last message, where the transcript is, and what still runs in the background | The agent's last message, where the transcript is, and which turn it was |
| You stopped the work yourself | No hook runs | Same |
| Nod's answer | Nothing, at once. (An answer could make the agent go on.) | Same |

Claude Code could send this over HTTP too, but then it would show an error each time it finishes while Nod is closed. The script stays quiet, and gives up after 3 seconds. It sends the report to an address of its own, `/v1/finished/…`, that a Nod from before finished cards doesn't know. So if you go back to an older version, it ignores the report instead of taking it for a request.

The hook doesn't say how long the agent worked or what it changed. That's in the chat's transcript, a file both agents write with one JSON entry per line. `src/core/finish.js` reads it from the end back to your message (see Finished cards). These files can be hundreds of megabytes, but the last piece of work is at the end, so this usually takes a few milliseconds.

The formats of these files aren't documented. If one changes, finished cards stay away or say less. Requests, questions and rules don't depend on it.

## Architecture

```mermaid
flowchart LR
  CC[Claude Code] -- "HTTP POST\n(hook JSON)" --> S
  CX[Codex] -- spawns --> B[nod-hook.js\nbridge]
  B -- "HTTP POST" --> S
  CC -- "when it has finished" --> B
  CC -- "before every action" --> R[nod-rules.js\nrule check]
  CX -- "before every action" --> R
  R -. "blocked, or held for you" .-> S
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
| Decisions | `src/core/decisions.js` | Builds each agent's exact response JSON, and puts your note into a no. |
| Setup | `src/core/setup.js`, `scripts/setup.js` | Safely adds or removes Nod's hooks in each agent's config, and writes the scripts they run into `~/.nod/bridge`. |
| Bridge | `bridge/nod-hook.js` | A dependency-free Node script for hooks that can only run a command: all of Codex's, and the ones that report the end of the work. Fails open. |
| Transcript follower | `src/core/transcript.js` | Closes a card when you answer in Claude Code's own window instead. |
| Finished cards | `src/core/finish.js`, `src/core/finished.js` | The first works out what a card says. The second decides when it comes, and when it goes. |
| Transcript reader | `src/core/lines.js` | Follows the end of a transcript, or reads it backwards. Never loads a whole one. |
| Questions | `src/core/questions.js` | Reads the questions Claude Code asks you, and turns what you chose into the answers it expects. |
| Queue and rules | `src/core/controller.js` | Keeps waiting requests in order and enforces the decision rules: only the card on top can be answered, a yes or an answer waits out the arming delay, and every request gets exactly one answer. Plain logic with no Electron, so it's unit tested. |
| Placement and shortcuts | `src/core/layout.js`, `src/core/keys.js` | Where the card sits on each display, and which global shortcuts are valid and how they're labeled on each platform. |
| App shell | `src/main/*.js` | The window, tray menu, global shortcuts, settings, IPC, and the connect and disconnect dialogs. |
| Rules | `src/core/rules.js` | One set of never-allow, always-ask and allow rules for every agent (see Rules and history). |
| Rule check | `src/core/check.js`, `src/core/bundle.js` | Applies never-allow and always-ask rules before every action. Agents run a packed copy of it, so it works without the app. |
| Command reader | `src/core/shell.js`, `shell-lexer.js`, `shell-code.js` | Reads a shell command for the rules: which programs it starts, which files it changes or reads, and which sites it visits. |
| Stop switch | `src/core/stop.js` | The file that says everything is stopped. The rule check, the server and the app all look at it. |
| History | `src/core/history.js` | A local log of every request and who answered it, with secrets masked. |
| Card UI | `src/renderer/index.html`, `app.js`, `questions.js`, `note.js`, `styles.css` | Plain HTML, CSS, and JS. Display only: it never sees raw payloads, only the normalized card. |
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
  alt Nod is paused, or the card can't show it (a plan, for example)
    S-->>A: 200, empty body (agent shows its own prompt)
  else
    S->>M: request(id, agent, payload)
    M->>M: normalize, assess risk, enqueue
    M->>U: show card (without taking focus), chime, register shortcuts
    U->>M: Allow / Always allow / Deny, maybe with a note / your answer / Answer in agent
    M->>S: decision
    S-->>A: 200 + hook decision JSON
  end
  Note over A,S: If you answer in the agent first, or it hangs up,<br/>the card closes as "Handled in Claude Code"
```

A plan (Claude Code's `ExitPlanMode`) needs room to read and a real conversation, so Nod passes it straight back and Claude Code's own UI handles it. The same goes for a question the card can't show in full.

The rule check runs before all that, and for actions the agent never asks about:

```mermaid
flowchart TD
  P["PreToolUse: an action is about to run"] --> C{"nod-rules.js: does a rule apply?"}
  C -- "no" --> N["No output: the agent's own settings decide"]
  C -- "never allow" --> D["Deny, with your note as the reason"]
  C -- "always ask, in Claude Code" --> A["Ask: Claude Code asks you, on the card"]
  C -- "always ask, in Codex" --> H["The action waits while Nod shows the card"]
  H -- "your yes" --> N
  H -- "no, no answer, or no Nod" --> D
```

Codex may still ask about an action you just allowed on such a card, for example to run it outside its sandbox. Your yes covers that question too, once and for two minutes, so you don't answer twice.

## Finished cards

A card that comes too often gets ignored, and one that says "done" too early is wrong. So most of the work is in deciding when to say something:

```mermaid
flowchart TD
  P["Stop: the agent has finished"] --> Y{"Did you start this work?"}
  Y -- "no: a script or a schedule" --> N["No card"]
  Y -- "yes" --> L{"Did it take a minute or more?"}
  L -- "no" --> N
  L -- "yes" --> B{"Does something it started still run?"}
  B -- "no, or only something like a dev server" --> C["The card comes up"]
  B -- "a subagent" --> W["No card yet: the agent goes on when that ends, and finishes again"]
  B -- "another job" --> Q["The card waits up to 5 minutes for the agent to go on"]
  Q -- "it doesn't" --> C
```

| On the card | Where it comes from |
|---|---|
| How long it took | From your message to the end. If the work was over and something else woke the agent later, such as a schedule, the time counts from there. |
| The chat's name | The one you gave it, or else the agent's own |
| What was done | The start of the agent's last message, as plain text without headings, tables and code. Values that look like secrets are masked. |
| Which files changed | The agent's own edits, those of Claude Code's subagents, and what its commands changed in Git projects. A file counts once, one that came and went doesn't count, and neither do temporary files outside the project. |
| What still runs | Claude Code's list of background tasks, but only those from this piece of work |

A chat has one card at most. It goes away when the chat goes on, whether you wrote something or something else woke the agent up, because then it's no longer true. Finished cards come after all requests, don't count as waiting, and don't go into the history. While Nod is paused, there are none.

**Open chat** uses the links that both desktop apps have: `claude://resume?session=…` and `codex://threads/…`. They bring up the chat and do nothing else. The button is only there if the chat runs in that app. Terminals and editors offer no way to find the right window from outside.

Not on the card, because Nod can't know: files that Codex's commands or subagents changed, and files that Claude Code's commands changed outside of Git projects. The agents don't note those in the chat's transcript.

## Stop everything

The switch is a file, `~/.nod/stopped`. While it's there, the rule check blocks every action, before it looks at any rule. A file has three advantages over a setting inside the app: the check can see it while Nod is closed, it's still there after a restart, and you can remove it by hand. The app watches its folder, so the label and the tray follow the file, whoever changed it. If the file can't be read, that counts as stopped. Only when it's missing can agents work.

A plain no isn't enough, because an agent that's told no tries another way. So the answer also has to end the work:

| | Claude Code | Codex |
|---|---|---|
| An action is about to run | Blocked, and the turn ends. The model isn't asked again. | Blocked. The message tells the model to say where it left off and to wait. |
| A card is up | A no with `"interrupt":true`, which is the same as pressing Esc | A no with that message |
| A subagent | Its own work ends. The main chat may say something about that, and ends at its next action. | Blocked, with that message |

This isn't in Codex's hands alone: whatever its model tries next is blocked too.

Nothing starts by itself afterwards. Nod can't write to a chat, so you tell each agent to go on. A yes you gave before the stop doesn't count after it.

While everything is stopped, no agent can lift the stop either, because that would be an action too. What gets past it is what gets past the rules, plus everything that was already running: Nod blocks actions, it doesn't end programs.

## Failure modes

Without a never-allow or always-ask rule in play, every path below ends at the agent's own prompt. None of them ends in a silent approval or a stuck agent.

| What happens | Result |
|---|---|
| Nod isn't running | Claude Code's connection is refused, which is a non-blocking error, so its dialog appears. The bridge prints nothing and exits 0, so Codex's prompt appears. |
| Nod is paused from the tray | Nod answers at once with no decision, so the agent's prompt appears. |
| You choose **Quit Nod** | Nod releases waiting requests and gives the server up to 1.5 seconds to close. It retries the quit on the next event loop turn because Electron can ignore it during the first quit. The end-to-end test checks that the process exits. |
| You don't answer within the timeout (10 minutes by default) | The agent gives up on the hook and shows its prompt. The card closes as "Timed out". |
| You answer in Claude Code's own window first | Nod sees it in the chat's transcript, and the card closes. |
| The agent hangs up (you pressed Esc in Codex, or closed the session) | Nod notices the closed connection, and the card closes. |
| Nod crashes mid-request | The socket closes and the agent treats it as a failed hook, so its prompt appears. |
| Payload is malformed | Nod returns 400, the agent treats it as a failed hook, and its prompt appears. |
| A finish can't be read, or Nod is closed when the agent finishes | There's no finished card. The agent notices nothing. |
| The port is taken | The tray says so and the hooks fail open. Change the port in `~/.nod/config.json` and run setup again. |

Never-allow and always-ask rules, and a stop, fail the other way:

| What happens | Result |
|---|---|
| Nod isn't running, or is paused | Never-allow rules still block. For always-ask rules, Claude Code asks in its own window, and Codex doesn't run the action. |
| Nod isn't running, or is paused, while everything is stopped | Every action is still blocked. |
| The stop can't be saved, or can't be lifted | Nod says so, with the reason, and nothing changes. |
| You don't answer a card for an action that Codex is holding | It doesn't run. The check answers five seconds before Codex's own time limit, because after that Codex would run it. |
| `rules.json` can't be read | Nod can't know what you never allow, so it asks about everything until the file is fixed. The tray and the rules window say so. |
| The check can't make sense of an action | The action is blocked, and the agent is told to tell you. |
| The check can't start (its script or Node is gone) | Claude Code blocks the action. Codex runs it. |

## Security model

Anything that can approve actions for an AI agent is a security boundary, so Nod is built like one.

1. **Loopback only.** The server binds to `127.0.0.1`, never `0.0.0.0`.
2. **Token auth.** Every request needs a random 256-bit bearer token, compared in constant time. It's stored in `~/.nod/config.json`, readable only by you.
3. **Browser-proof.** Web pages can send requests to localhost, so Nod rejects any request with an `Origin` header, checks the `Host` header (which blocks DNS rebinding), and accepts only `application/json`.
4. **One-way door.** HTTP can only *ask*. No endpoint approves anything. Decisions come only from your click or your shortcut in the app, or from a rule you wrote. A note comes only from the card, so nothing else can tell the agent what to do in your name.
5. **The card can't be tricked into clicking itself.** The renderer is sandboxed, with context isolation, no Node, and a strict Content Security Policy. Agent text is always inserted as text, never as HTML. A command like `<img src=x onerror=…>` shows up as literal characters.
6. **No focus stealing.** The card appears without taking the keyboard, so pressing Enter in your editor can't approve anything. It gets the keyboard only when you click on it, or use the shortcut on a question, and your app gets it back once you've answered. (Windows would leave it with the hidden card, so there Nod hands it back itself.) If another card is waiting, keys don't count for that one until you turn to it. While you write on a card, `Y` and `N` are letters, and the global shortcuts are off, because on keyboards where `Ctrl+Alt` is AltGr they are letters too.
7. **Arming delay.** Buttons wake up 0.6 s after the card appears (1.2 s for risky actions), so a click meant for the window underneath can't land on Allow. The main process enforces this too.
8. **Risk hints.** Nod flags deletes, force pushes, scripts piped from the internet, admin rights, credential files, and edits to the agent's own settings or hooks. For high-risk actions, **Allow once** becomes "Allow anyway".
9. **Codex's trust review stays.** Nod never writes Codex's trust state. You approve the hooks yourself in Codex.
10. **Reversible setup.** Every edited file is backed up first. Uninstall removes only Nod's entries, and Codex's other hooks keep their positions so their trust isn't reset.
11. **Rules lean towards no.** Never-allow and always-ask rules match as broadly as they can and hold in every mode. Allow rules never override a risk warning and only cover simple, fully visible requests (see Rules and history). While Nod runs, every decision a rule makes is shown briefly and written to the history.
12. **Rules guard their own switches.** With at least one never-allow or always-ask rule, Nod also asks before an agent changes the files that could turn them off: Nod's own folder, and the settings and hook files of both agents.
13. **The history keeps secrets out.** Values that look like API keys, tokens, passwords or credentials in URLs are masked before anything is written to disk.
14. **Links are Nod's own.** The card's page only reports that you clicked **Open chat**. The link comes from the app itself: a fixed start and the chat's id, which has to be a UUID. Nothing an agent writes gets into it.

What Nod doesn't defend against: malware already running as your user. Such code can edit your agent settings directly, with or without Nod. And rules judge what an agent says it's about to do, not what a script or program does once it runs. The README lists [what rules can't see](../README.md#what-rules-cant-see).

## The card model

```js
{
  id: "c8f1…",                 // Nod's own id (the hook input has no stable id)
  agent: "claude",             // "claude" | "codex"
  agentName: "Claude Code",
  project: "my-app",           // basename of cwd
  cwd: "/Users/me/code/my-app",
  sessionId: "abc123",
  kind: "shell",               // shell | edit | write | read | web | mcp | agent | question | other
  title: "Run a command",
  summary: "Install dependencies",            // the agent's own description, if any
  detail: { type: "command", text: "npm install express", shell: "bash" },
  // or { type: "diff", files: [{ path, status, lines: [{ t: "+", s: "…" }] }] }
  // or { type: "file", path, preview, lineCount } | { type: "url", url, host, note }
  // or { type: "json", text }
  // A question has no detail. It has:
  // questions: [{ question, header, multiSelect, options: [{ label, description, preview }] }]
  risk: { level: "careful", reasons: ["Deletes files recursively"] },
  alwaysAllow: { label: "Always allow", hint: "Adds Bash(npm install:*) to this project" } | null,
  receivedAt: 1765843200000,
  timeoutMs: 600000,
  noteMax: 4000                // how long a note this agent passes on in full
}
```

A finished card has the same start, up to `cwd`. Then:

```js
{
  kind: "finished",
  title: "Finished in 12 min",  // or "Stopped after …" when an error ended the work
  failed: false,
  chat: "New checkout page",
  words: "The checkout now fits on one page, and all 48 tests pass.",
  changed: { count: 6, files: [{ name: "page.tsx", path: "/Users/me/code/my-app/src/page.tsx" }] } | null, // names up to three
  running: ["Dev server"],
  app: "Claude"                 // where "Open chat" goes, or null. The link itself stays in the main process.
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
    { "id": "r2", "action": "ask", "agent": "any", "kind": "shell", "pattern": "git push*", "note": "I want to see every push" },
    { "id": "r3", "action": "allow", "agent": "any", "kind": "shell", "pattern": "npm test*", "project": "C:/code/acme-web" }
  ]
}
```

| Field | Meaning |
|---|---|
| `action` | `deny`: never allow, so the answer is no at once. `ask`: always ask me, even when the agent wouldn't have. `allow`: allow without asking. |
| `agent` | `claude`, `codex`, or `any` |
| `kind` | What the pattern is matched against: `shell` (the full command), `edit` (any change to files, new ones included; `write` means the same) and `read` (file paths, relative to the project), `web` (the host), `mcp` (`server/tool`), or `any` (never-allow and always-ask rules only; checked against all of these, and `*` also crosses folders) |
| `pattern` | `*` matches anything. In paths, `*` stays inside one folder and `**` crosses folders. |
| `project` | The project folder the rule applies to. Leave it out for every project. |

Each request is checked in this order:

1. **Never-allow rules win.** If one matches, the answer is no straight away, with the rule's note as the reason.
2. **Always-ask rules come next.** If one matches, you get the card, and the card names the rule. No allow rule can skip it.
3. **A command Nod can't read to the end asks too**, as soon as you have a never-allow or always-ask rule. What Nod can't read could be exactly what the rule is about.
4. **Rules never override a warning.** If the risk check flags the request, it comes to you, whatever the allow rules say.
5. **Allow rules only cover simple, fully visible requests.** A command qualifies only without chaining, pipes, redirection or substitution, and it must match in full, case included. A change to several files qualifies only if every file matches.
6. Anything else shows the card, as before.

The check before every action covers only the first three. When none of them applies it says nothing, and the agent's own settings decide whether it asks you.

Rules are about actions. A question from Claude Code does nothing by itself, so no rule applies to it, and it always comes to you.

Rules that stop or ask match as broadly as they can. Any part of a request is enough, and case doesn't matter:

- **Commands** are read piece by piece: every part of a chain, the program that `sudo`, `npx`, `xargs`, `docker exec` or `bash -c` starts, what's inside `$(…)`, and the code given to `node -e` or `python -c`. Putting something in front, or options in between (`git -C sub push`), can't dodge a rule. `npm publish` also covers `npm publish --access public`.
- **Files** include the ones a command changes or reads (`cp template .env`, `echo A=1 >> .env`), everything inside a folder the pattern names, and files in a folder that's deleted or moved.
- **Websites** include the addresses inside a command.

Nod adds a few always-ask rules of its own. While you have at least one never-allow or always-ask rule, changes to `~/.nod`, to Claude Code's `settings*.json`, and to Codex's `hooks.json` and `config.toml` always ask, because those files could switch your rules off. And while `rules.json` can't be read, everything asks.

Rules match the full request, never the shortened text the card shows. An allow from a rule is the same answer as clicking **Allow once**. Nod never grants more than the agent asked for. On a Codex card, **Always allow** creates a project rule for the command's prefix, such as `npm install*`. For interpreters like `node`, `python` or `bash`, where a prefix would allow any script, it uses the exact command instead. Claude Code cards keep Claude Code's own "always allow" rules.

When a rule decides, a short card says so ("Blocked by your rule"), so nothing happens out of sight. The one gap is a block while Nod is closed: the agent is told, but there's no card and no history entry.

### History

Every request and its outcome is added to `~/.nod/history.jsonl` on your computer: when, which agent and project, what it asked, the risk level, and who answered it (you, a rule, the agent's own prompt, or the timeout), with the answers you chose and the note you wrote. Values that look like secrets are masked before they're written. Each entry stores the SHA-256 hash of the one before it, so editing or removing an entry outside Nod breaks the chain, and the window says so. Stopping everything and letting agents work again are entries too. Trimming the oldest entries is expected and doesn't break it. The history keeps the latest 5,000 entries, and you can export it as JSON or CSV, clear it, or turn it off. CSV cells that a spreadsheet would run as a formula are escaped, because agents choose that text.

### Insights and monthly recaps

The Settings main frame can request a monthly summary. The main process reads the retained history on demand and groups outcomes by local completion date. It excludes the two sample project paths and switch records. Direct decisions are delivered approvals, always-allow choices, denials and answers by the user. Wait time sums request durations, including simultaneous waits. The daily chart starts on the busiest day. A range input exposes the date and count to keyboard and screen reader users, with future days excluded. The only data returned for Insights is the enabled flag, calendar months and numeric counters.

Nod Wrapped renders those counters to a local 1080 × 1350 canvas. Save PNG opens a native file chooser. The main process bounds the image size, decodes and re-encodes it and writes through a temporary file. No separate analytics store or network request is involved.

## Technology choices

| Choice | Why | Trade-off |
|---|---|---|
| Electron | One codebase for Windows, macOS, and Linux. It gives real transparent always-on-top windows, a tray, global shortcuts, and a web-tech UI that's easy to make beautiful and easy to contribute to. | Larger download: the Windows installer is about 108 MB, nearly all of it Electron's runtime (Nod's own code and icons are about 450 KB). Tauri would be smaller, but every contributor would need a Rust toolchain. |
| No framework, no bundler | You can read the whole app in an afternoon and `npm start` just works. | Hand-written DOM code. |
| Zero runtime dependencies | Fewer supply-chain risks for a tool that sits on a security boundary. | A few small utilities written by hand, like the PNG icon encoder and the diff. |
| Claude Code's questions via an HTTP hook | Nothing extra to install and no process spawned per question. | Claude Code 2.1 or later. |
| Rules via a script before every action | It works while Nod is closed, and Claude Code can be told to block when it fails. An HTTP hook can do neither. | Every action starts a process first: about 0.1 s on an idle PC, and 0.3 to 0.4 s during a heavy build. Nearly all of that is Node starting; the check itself takes 20 to 30 ms. In Codex on Windows it's about 0.3 s, because Codex starts PowerShell for every hook. |
| Finished cards read the transcript | The hook brings only the agent's last words. The transcript has the rest, even if the work began before Nod was started, and there's nothing to keep track of. | Its format isn't documented and can change. A live check notices. |
| Codex via a Node bridge | Codex hooks run commands only. | When running from source, it uses the Node on your PATH. Packaged builds run the bridge with the app's own runtime, so Node isn't needed. |
| Node's built-in test runner | Tests need no dependencies either. | |

## UX spec

**Attention settings.** Nod Live counts pending and visible finished cards in the tray tooltip and Settings.
The main process sends only per-agent counts, oldest request timestamps, Focus and listener status to the
Live view. A local timer updates elapsed time while the page has pending requests. No history is required.
It does not infer whether an agent is running. When enabled, Island reuses the card window at its
measured idle size and yields to cards, rule notices and the stop label. Clicking opens Settings. Dragging the idle pill moves it within the current work area.
The main process reads cursor positions and saves a bounded, relative anchor on release. A preset
clears that anchor. Optional auto-hide applies after five idle seconds, never while a card is visible.
The pill shows a local last-card time per agent on hover or keyboard focus. No command text is retained.
Island animates the clip of the full-size card from the selected screen edge, without delaying the
shown event or changing the arming timer. Queued cards replace one another without folding back to
idle. Finished cards do not count toward the waiting badge. Reduced motion skips the morph, wave and animated waiting border.
The request sound starts with the opening frame. On return to idle a brief result reflects the
delivered outcome. No click on the pill makes a decision.
Focus mode suppresses routine chimes, audible reminders and rule notices. Warnings keep their chime
unless muted globally. The tray toggles Focus and updates open Settings. Explicit previews use the selected agent sound even during Focus. Per-agent request choices override the default clip but never global mute.
The translator matches a small list of entire command strings locally. Explanations are display-only
and never change the risk label, rules, decision, command or timeout.

**History filters.** Totals describe the full local history. The separate search result count
describes matching entries and notes when the list is capped at 500. Reset filters never writes history.

**Nod Recap.** Insights computes seven local calendar days ending today from the same history as
monthly summaries. Allowed and denied include rules. Other covers remaining recorded outcomes.
The settings window receives counts only. Demo folders and stop switches are excluded.

**Smart reminders.** The renderer schedules only future reminders for the front request from its original receipt time. State changes cancel old timers. Finished cards, captures, expired requests and missed reminders after sleep stay quiet. The optional chime uses the normal volume and mute controls. No reminder changes a deadline or sends a decision.

**Settings window.** The tray opens a single sandboxed window with Cards, Sound, General, Insights, Setup guide and About Nod pages. Only its main frame can invoke the preferences handler. The main process validates changes and returns UI preferences and agent status without the server token. On first run the guide opens automatically. Connection buttons reuse the existing agent confirmation dialogs, and the demo is optional.

**Personalization.** Volume defaults to 100 percent and scales the final Web Audio output for previews, clips and built-in chimes. The color picker stores a six-digit hex accent. The preview and card share light and dark contrast adjustments. Warning colors retain their meaning. A card enters from its configured edge over 360 ms and fades back over 220 ms. Reduced motion uses a fade.


- **Tray menu:** The first line shows Nod's status. **Stop everything** sits on its own. **Pause cards** changes to **Resume cards** when you pause. Agent connections stay in the main menu, with card preferences and the config file under **Settings**.
- **Card:** 380 px wide with an 18 px radius. It shows the agent and project at the top, then a title and plain-language summary, then the details (command, diff, file preview, or URL), then actions.
- **Actions:** **Deny** and **Allow once** (or **Allow anyway** on high-risk requests), plus **Always allow** when a rule can be saved, and **Answer in Claude Code** or **Answer in Codex**, which hands the decision back. The Codex handoff has a bordered button. A held Codex action has no native prompt. **Discuss in Codex** opens the existing denial editor with a suggested request to pause and ask in chat. Existing drafts take precedence. Only sending the note denies the command and returns the text.
- **Notes:** **Note** next to **Deny** opens a text field on the card, and the buttons become **Back** and **Deny with note**. **Deny** sits between **Note** and the approval button, so a click just to the right of **Note** lands on **Deny**. **Back** keeps what you wrote, but only this field sends it. Without any words it's a plain no.
- **Questions:** the question is the title, and every option is a button with its explanation. One question with one choice is a single click. Several questions become tabs, and "choose all that apply" becomes checkboxes. Then nothing goes out until every question has an answer and you press **Send**, and the same goes for options with a preview, so you can compare them first. On short screens the options scroll while the tabs and actions stay visible. The last row takes your own words. Previews are shown as text. Claude Code can also send small web pages as previews, and the card never draws those, because they could look like anything.
- **Finished cards:** a green check, "Finished in 12 min" and the chat's name, then up to three lines of the agent's own words, and one line for the files. **Close** and **Open chat** are the only buttons. The card leaves after 30 seconds, but the time stops while you're away (no mouse and no keys for 10 seconds) and while the pointer is on the card. If a request came in between, it starts again. If an error ended the work, it says "Stopped after 7 min" in amber.
- **Everything stopped:** a small label, "All agents are stopped", with a button that ends it, stays in the card's corner. The window is only as wide as the label, so it covers little. The button wakes up as late as those on a card. Below it, the label names the agents a stop may not reach. The tray icon gets a red square.
- **Rules on the card:** when an always-ask rule brought the card up, it names the rule and shows your note, and leaves out **Always allow**.
- **States:** arriving, arming, pending, deciding (the button morphs into a check or cross), and closed (as allowed, denied, answered elsewhere, or timed out).
- **Queue:** the top card is fully visible and up to two more peek out behind it, with a "1 of 3" counter.
- **Shortcuts:** `Ctrl+Alt+Y` allows and `Ctrl+Alt+N` denies (`⌥⌘Y` and `⌥⌘N` on macOS). They're global, registered only while a card is waiting. Once you've clicked on a card, `Y` and `N` work too, and `Shift+N` opens the note. A question needs more than a yes, so there the first one hands the card the keyboard (numbers and arrows choose, `Enter` goes on) and the second passes the question back. Both can be changed in the settings file (`ui.allowKey`, `ui.denyKey`), which matters on keyboard layouts where `Ctrl+Alt` is AltGr and types characters.
- **Placement:** on the display under your mouse, in a corner you choose (bottom right by default on Windows and Linux, top right on macOS).
- **Themes:** follows the system, or set dark or light. Honors reduced motion and high contrast.
- **Accessibility:** the card is an `alertdialog` (a finished one, which needs no answer, a `dialog`) with a live-region announcement, real buttons, visible focus rings, and full keyboard use.
- **Sound:** Settings → Sound offers Original (the default two soft notes), Mm-hm? (a synthesized hum), your own file and Off. Selecting one previews it. Danger and finished cards keep their distinct synthesized chimes unless sound is Off. Legacy true and false settings become original and off.

Custom audio is limited to 3 seconds and 2 MB. The main process reads a bounded regular file, then the sandboxed card decodes it through Web Audio without changing the page's media or connection policy. It rejects unreadable, long or silent audio and normalizes its peak to 0.25. Only a numbered reply to a pending validation can accept it. Validation times out after five seconds.

After successful validation, Nod atomically saves a private copy at its home folder's sound/own and records only its display name in the settings. The source path is not stored. A failed validation leaves the old choice intact. If loading fails later, requests use Original. A new chime stops any playing custom clip, and the audio engine sleeps after the clip finishes. The picker does not block card decisions.
- **Timeout bar:** a hairline along the bottom of the card shows how long until the agent takes the question back, or until a finished card leaves.

## Testing

- **Unit** (`npm test`): risk warnings, normalization for every tool type, patch parsing, diffing, decision JSON, setup merges, your rules and the reading of shell commands, the queue, what finished cards say and when they come, card placement, and shortcut parsing. They use temporary folders and never your real config.
- **Integration** (`npm test`): server round trips (auth, Origin and Host checks, hang-up detection, pause) and the bridge (forwarding, and failing open when Nod is down). The exact Codex command also runs in both shells Codex may use, from a folder with spaces and other special characters in its name. The rule check runs as its own process, the way agents start it, with Nod open, paused, closed and hanging.
- **App end to end** (`npm run e2e`): starts the real app with a throwaway settings folder, sends hook requests the way an agent does, clicks the real buttons through the DevTools protocol, answers questions and writes notes by mouse and keyboard, and checks every answer. It also builds and clicks the real tray menu to test pausing and moving the card, connects both agents in throwaway folders and runs exactly the hook commands it finds there, checks that rules answer (and refuse chained commands), that stopping everything answers the waiting cards and blocks what follows, that finished cards come, wait and go when they should, that the history records every answer, and that the History & rules window lists and adds rules. Set `NOD_E2E_APP` to run it against a packaged build.
- **Rules, stopping, questions, notes and finished cards, live** (`node scripts/verify-rules.js`): runs the real Claude Code and Codex, installs the hooks with `npm run setup`, and checks what actually ran: never-allow and always-ask in every mode, file edits, MCP tools, subagents, both kinds of Codex models, slow answers, answers given in Claude Code's own window, Nod closed, and the check missing. For Claude Code's questions it checks that your answers reach the model, in every mode, and for notes that both agents' models get every word of the longest one. For finished cards it checks that they name the files that changed, also when a subagent changed them, and that work a script started doesn't bring one up. With everything stopped, it checks that nothing runs, in every mode, in subagents, with a card up and with Nod closed, and that Claude Code doesn't ask its model again. The agents talk to a stand-in model on your computer that asks for one harmless action, so it needs no account and costs nothing. All of this depends on how the agents treat their hooks and write their transcripts, so run it after they update.
- **A request, live:** `node scripts/verify-claude.js` runs a real `claude -p` session whose PermissionRequest hook points at Nod's server, answered with Deny. The hook is passed with `--settings`, so your own settings files are untouched. This checks the real payload shape without approving anything, and uses a little of your Claude usage. Codex was checked by hand in its desktop app: a real request reached the card, and Allow let the command run.
- **Visual** (`npm run screenshots`): renders every card type offscreen into `docs/images/`.

## Roadmap

- Signed installers for each platform (the GitHub Actions workflow already builds unsigned ones).
- More agents with blocking hooks: Gemini CLI, Cursor, and GitHub Copilot CLI.
- Edit a Claude Code command before allowing it (`updatedInput`).
- Approvals from your phone through an end-to-end encrypted relay.

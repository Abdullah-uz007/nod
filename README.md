<div align="center">

<img src="assets/icon-256.png" width="88" alt="">

# Nod

**The safety layer between you and your AI coding agents.**

When Claude Code or Codex needs your permission, a card pops up over whatever you're doing.<br>
Read exactly what it wants, allow or deny it, and let your own rules handle the rest.

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.png">
  <img src="docs/images/hero-dark.png" width="508" alt="A Nod card on top of other windows. An agent asks to run a command, and the card shows the full command with Deny and Allow buttons.">
</picture>

Windows · macOS · Linux&nbsp;&nbsp;|&nbsp;&nbsp;Claude Code · Codex&nbsp;&nbsp;|&nbsp;&nbsp;MIT license

</div>

## Why

Coding agents stop and wait whenever they need your OK. The question sits in a terminal or app you're not looking at, so the agent idles until you notice. Nod brings the question to you, on whatever screen you're on, without taking focus from what you're typing.

- **See exactly what you're approving.** The full command with syntax colors, a diff for edits, a preview of new files, or the URL of a web request.
- **Get warned in plain words.** Force pushes, recursive deletes, scripts piped from the internet, admin rights, credential files, and changes outside the project are flagged, and Allow waits a moment longer.
- **One set of rules for every agent.** Never-allow rules stop things like `npm publish` or reading `~/.ssh` in Claude Code and Codex alike. Allow rules skip the card for simple commands you trust, but never for anything Nod flags.
- **A history you can trust.** Every request, and who answered it, stays on your computer. Secrets are masked, and each entry is chained to the one before, so edits show. Export it as CSV or JSON.
- **Stay in your flow.** The card never takes keyboard focus, so typing in your editor can't approve anything. Answer with a click or a global shortcut.
- **Nothing breaks when Nod isn't there.** If Nod is closed, paused or crashes, or you don't answer, the agent shows its own prompt as if Nod weren't installed. A failure never approves anything.
- **Run several agents at once.** Requests from different agents and sessions queue up with a counter.
- **Keep it local.** A loopback-only server with a secret token. No accounts, no telemetry, no network calls, and it works the same with any login, API keys included.
- **Read all of it.** No framework, no build step, and no runtime dependencies besides Electron.

## Gallery

<table>
  <tr>
    <td width="50%"><img src="docs/images/claude-edit-dark.png" alt="Claude Code wants to edit src/auth/session.ts. The card shows the change as a diff."></td>
    <td width="50%"><img src="docs/images/codex-patch-light.png" alt="Codex wants to change 2 files. The card shows a diff of Checkout.tsx in light mode."></td>
  </tr>
  <tr>
    <td align="center">Edits show up as a diff</td>
    <td align="center">Codex patches too, in light or dark</td>
  </tr>
  <tr>
    <td><img src="docs/images/claude-powershell-dark.png" alt="Claude Code wants to run Remove-Item -Recurse -Force on node_modules and .next. An amber warning says it deletes files recursively."></td>
    <td><img src="docs/images/claude-web-light.png" alt="Claude Code wants to open a page on docs.stripe.com. The card shows the full URL."></td>
  </tr>
  <tr>
    <td align="center">Risky commands come with a warning</td>
    <td align="center">Web requests show the full address</td>
  </tr>
  <tr>
    <td><img src="docs/images/claude-write-dark.png" alt="Claude Code wants to write .github/workflows/deploy.yml. The card previews the file and warns that it changes CI workflows."></td>
    <td><img src="docs/images/claude-mcp-light.png" alt="Claude Code wants to use the GitHub MCP tool to create a pull request. The card shows the request."></td>
  </tr>
  <tr>
    <td align="center">New files get a preview</td>
    <td align="center">MCP tools in plain language</td>
  </tr>
  <tr>
    <td><img src="docs/images/history-dark.png" alt="The History & rules window: a list of requests from Claude Code and Codex, each with who answered it, such as Blocked by rule, Allowed by rule, Allowed by you or Denied, under a line saying the tamper check passed."></td>
    <td><img src="docs/images/rules-dark.png" alt="The Rules tab: a form to add a Never allow or Always allow rule, and the list of rules, starting with never allow npm publish*."></td>
  </tr>
  <tr>
    <td align="center">Every answer, kept and tamper-checked</td>
    <td align="center">One set of rules for every agent</td>
  </tr>
</table>

## Get started

You'll need [Node.js](https://nodejs.org) 22.12 or later, and Claude Code 2.1 or later, a recent Codex app or CLI, or both.

```sh
git clone https://github.com/Abdullah-uz007/nod.git
cd nod
npm install
npm start
```

Nod starts in your system tray (the menu bar on macOS). Connect your agents from its menu, or from a terminal:

```sh
npm run setup -- all
```

Then try it without an agent:

```sh
npm run demo
```

Installers for each platform are on the [Releases page](../../releases/latest), or build one for your own system with `npm run dist` (it lands in `dist/`). They aren't code-signed yet:

- **Windows:** if SmartScreen warns you, choose **More info**, then **Run anyway**.
- **macOS:** the first time, open **System Settings → Privacy & Security** and choose **Open Anyway** for Nod.
- **Linux:** make the AppImage executable (`chmod +x`) and run it. Your desktop needs a system tray for Nod's menu. On GNOME, that's the AppIndicator extension.

## Connect your agents

| | Claude Code | Codex |
|---|---|---|
| Connect | Tray → **Connect Claude Code**, or `npm run setup -- claude` | Tray → **Connect Codex**, or `npm run setup -- codex` |
| What it changes | Adds an HTTP hook to `~/.claude/settings.json` | Adds a command hook to `~/.codex/hooks.json`, and keeps the script it runs in `~/.nod/bridge` |
| Then | Restart Claude Code sessions that are already running | **Approve the hook once in Codex.** In the app: **Settings → Hooks** (or the **Review hooks** prompt). In the CLI: run `/hooks`. In the app, use **Approve for me** mode so Codex can ask (see the FAQ). |

Setup only adds Nod's own entries, leaves everything else as it was, and backs each file up first. Run `npm run setup` to see what's connected, and `npm run setup -- all --remove` to take Nod out again (or untick the agent in the tray).

<details>
<summary><b>Set it up by hand</b></summary>

<br>

Claude Code, in `~/.claude/settings.json`. The token is in `~/.nod/config.json`:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "http",
            "url": "http://127.0.0.1:46630/v1/hooks/claude",
            "headers": { "Authorization": "Bearer YOUR-TOKEN" },
            "timeout": 600
          }
        ]
      }
    ]
  }
}
```

Codex, in `~/.codex/hooks.json`. Use full paths without spaces (on Windows, `dir /x` shows the short form of a path):

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "/usr/local/bin/node /path/to/nod/bridge/nod-hook.js codex", "timeout": 600 }]
      }
    ]
  }
}
```

</details>

## Using Nod

| To | Do this |
|---|---|
| Allow | Click **Allow**, or press `Ctrl+Alt+Y` (`⌥⌘Y` on macOS) |
| Deny | Click **Deny**, or press `Ctrl+Alt+N` (`⌥⌘N` on macOS). The agent is told you said no, and tries another way. |
| Always allow | Claude Code only. Saves the rule Claude Code suggested, such as `Bash(npm install:*)`, so it won't ask again. |
| Answer in the agent | Click **Answer in Claude Code** or **Answer in Codex**. The agent's own prompt takes over. |
| Take a break | Tray → **Pause**. Agents ask you directly until you resume. |
| Review answers and set rules | Tray → **History & rules…** |

When the card has focus, `Y` and `N` work too. The shortcuts are only active while a card is waiting. If you don't answer within 10 minutes, the agent takes the question back and asks you itself.

## Rules

Rules answer for you before a card appears, in every agent. Add them in **History & rules**, from any past request in the history, or by hand in `~/.nod/rules.json`.

| Rule | What it does |
|---|---|
| Never allow `npm publish*` | Blocks publishing from any agent. The agent is told why, with your note. |
| Never allow `.env*` (file changes) | No agent edits an `.env` file, in any folder. |
| Never allow `*.ssh*` (anything) | Blocks commands and file reads that touch `.ssh`. |
| Always allow `npm test*` in one project | Runs the tests there without asking. |
| Always allow `*.stripe.com` (websites) | Lets agents read Stripe's docs without asking. |

What rules can never do:

- **Override a never-allow rule.** Never-allow always wins, and it checks each part of a chained command, so `cd x && npm publish` is caught too.
- **Allow anything Nod flags.** Force pushes, recursive deletes, scripts from the internet and the rest of the risk list always come to you.
- **Allow chained, piped or redirected commands.** `npm test && curl … | sh` shows a card, even with an `npm test*` rule.

When a rule answers, a short note says so, so nothing happens out of sight. On a Codex card, **Always allow** saves a rule like these for that command. Claude Code cards keep Claude Code's own "always allow".

## History

Every request is recorded on your computer in `~/.nod/history.jsonl`: when, which agent and project, what it asked, how risky it was, and who answered (you, a rule, the agent's own prompt, or the timeout). Values that look like secrets, such as API keys, tokens and passwords, are masked before anything is written. Each entry carries a fingerprint of the one before it, so an entry edited or removed outside Nod shows up as a failed tamper check. Open it from **History & rules** to search it, export it as CSV or JSON, clear it, or turn it off. It keeps the latest 5,000 entries.

## Settings

Most settings are in the tray menu: position (top right, top center, bottom right, or bottom center), appearance (match system, dark, or light), sound, notes when a rule answers, shortcuts, and open at login. History is turned on or off in **History & rules**.

The rest are in `~/.nod/config.json` (tray → **Show settings file**). Restart Nod after you edit it.

| Setting | Default | |
|---|---|---|
| `ui.allowKey`, `ui.denyKey` | `CommandOrControl+Alt+Y`, `CommandOrControl+Alt+N` | Global shortcuts, in [Electron's accelerator format](https://www.electronjs.org/docs/latest/api/accelerator). On many European keyboard layouts `Ctrl+Alt` works as AltGr and types characters, so pick something like `CommandOrControl+Shift+F9` there. |
| `hookTimeoutSec` | `600` | How long an agent waits for your answer before asking you itself |
| `port` | `46630` | The local port Nod listens on |

After you change `port` or `hookTimeoutSec`, reconnect your agents (`npm run setup -- all`, or from the tray). To keep Nod's settings somewhere else, set the `NOD_HOME` environment variable.

## How it works

```mermaid
flowchart LR
  CC[Claude Code] -- "HTTP hook" --> S
  CX[Codex] -- "command hook" --> B[nod-hook.js] --> S
  subgraph Nod
    S["Local server<br/>127.0.0.1 only"] <--> C[The card]
  end
```

Both agents have a `PermissionRequest` hook that runs right before they would ask you something. Nod's hook sends the request to a small server inside the app, which keeps the connection open while the card is up. **Your answer becomes the hook's response.** If anything goes wrong (Nod is closed, paused, crashes, or you don't answer), the agent shows its own prompt as if Nod weren't there.

The full system design, failure modes, and security model are in [docs/DESIGN.md](docs/DESIGN.md).

## Security

Anything that answers permission prompts for an AI agent is a security boundary, so Nod is built like one:

- The server listens on `127.0.0.1` only and requires a random 256-bit token. It rejects anything that looks like it came from a web page.
- HTTP can only *ask*. Decisions come only from your click or your shortcut.
- The card is a sandboxed page with a strict Content Security Policy, and agent text is always shown as text, never as HTML.
- Buttons wake up a moment after the card appears, so a click meant for the window underneath can't land on **Allow**.
- Nod never approves Codex's hook for you. You trust it yourself, once, in Codex.
- Rules are narrow on purpose: never-allow wins, and allow rules can't cover flagged, chained or partly matching requests. Every rule decision is shown and recorded.
- The history masks secrets before writing, and chains its entries so tampering shows.

Found a vulnerability? Please report it privately. See [SECURITY.md](SECURITY.md).

## FAQ

<details>
<summary><b>Does it work with ChatGPT, claude.ai, or other chat apps?</b></summary>
<br>
No. Nod needs an agent with a permission hook it can answer, and chat apps don't offer one. Claude Code and Codex do. More agents can be added as they add blocking hooks (see <a href="CONTRIBUTING.md">CONTRIBUTING.md</a>).
</details>

<details>
<summary><b>What happens if Nod isn't running?</b></summary>
<br>
Nothing changes: the hook fails quietly and the agent asks you in its own window, as it always did.
</details>

<details>
<summary><b>Can Nod approve things on its own?</b></summary>
<br>
Only through a rule you wrote, and even then never for anything Nod flags as risky, or for chained, piped or redirected commands. Without rules, never. And if Nod fails, the agent shows its own prompt: a failure never approves anything.
</details>

<details>
<summary><b>Codex never shows a card. Why?</b></summary>
<br>
Nod answers the questions Codex would ask you, so Codex has to be in a mode where it asks. In the Codex app, pick <b>Approve for me</b> in the chat's permissions: Nod's card comes before ChatGPT's automatic review. <b>Full access</b> never asks, and <b>Ask for approval</b> blocks commands that need more access instead of asking about them. Also check that Nod's hook is trusted in <b>Settings → Hooks</b> and isn't marked <i>Hook changed since last trusted</i>.
</details>

<details>
<summary><b>I use Claude Code in Claude Desktop or VS Code. Does it still work?</b></summary>
<br>
Yes. There, Claude Code shows its own prompt at the same time as Nod's card. Answer either one; the first answer wins and the other goes away.
</details>

<details>
<summary><b>Why does Codex ask me to review a hook?</b></summary>
<br>
Codex runs a new hook only after you approve it, which keeps other programs from quietly adding one. Nod leaves that decision to you. Approve it once in <b>Settings → Hooks</b> in the app, or with <code>/hooks</code> in the CLI.
</details>

<details>
<summary><b>The card fades in instead of sliding. Why?</b></summary>
<br>
Nod follows your system's reduce-motion setting. On Windows, turn on <b>Settings → Accessibility → Visual effects → Animation effects</b> for the full motion. On macOS, turn off <b>Reduce motion</b> in <b>System Settings → Accessibility → Display</b>.
</details>

<details>
<summary><b>Does Nod see my code?</b></summary>
<br>
It sees only what the agent puts in the permission request, such as the command or the edit, and only on your machine. Nothing is sent anywhere.
</details>

## Develop

```sh
npm start              # run Nod from source
npm test               # unit and integration tests (seconds)
npm run e2e            # starts the real app and clicks through it
npm run demo           # sends sample requests to a running Nod
npm run screenshots    # re-renders the card images in docs/images
npm run screenshots:panel  # re-renders the History & rules images
npm run dist           # builds an installer for this OS into dist/
```

Set `NOD_DEBUG=1` for logs and DevTools. Point `NOD_HOME`, `CLAUDE_CONFIG_DIR`, and `CODEX_HOME` at scratch folders to keep your real settings out of it.

```
bridge/          nod-hook.js: forwards Codex's hook to Nod, and fails open
src/core/        server, card model, risk rules, setup (plain Node, no Electron)
src/main/        Electron main process: window, tray, shortcuts
src/renderer/    the card: plain HTML, CSS, and JavaScript
scripts/         setup and demo CLIs, tests, screenshots, icons
```

Want to ship it under another name? Change `src/core/brand.js`, plus `name`, `productName`, and `build.appId` in `package.json`.

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)

Nod is an independent open-source project, not affiliated with or endorsed by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic. Codex and ChatGPT are trademarks of OpenAI.

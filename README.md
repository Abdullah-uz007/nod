<div align="center">

<img src="assets/icon-256.png" width="88" alt="">

# Nod

**My safety layer for AI coding agents.**

When Claude Code or Codex needs my permission, a card pops up over whatever I'm doing.<br>
I read exactly what it wants, allow or deny it, and my own rules handle the rest.

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/hero-light.png">
  <img src="docs/images/hero-dark.png" width="508" alt="Nod shows the full command an agent wants to run and lets you deny or approve the request.">
</picture>

[![CI](https://github.com/Abdullah-uz007/nod/actions/workflows/ci.yml/badge.svg)](https://github.com/Abdullah-uz007/nod/actions/workflows/ci.yml)&nbsp;&nbsp;Windows · macOS · Linux&nbsp;&nbsp;|&nbsp;&nbsp;Claude Code · Codex&nbsp;&nbsp;|&nbsp;&nbsp;MIT license

</div>

> [!NOTE]
> **A personal project.** I built Nod for my own workflow and I share it as it is. It isn't a product: there are no published releases and no support promises. You're welcome to read the code, run it from source, or fork it.

## Why I built it

### The problem

I use Claude Code and Codex every day. Both stop and ask before they run a command, change a file or open a web page, and I want them to. But the question waits inside their own window. I'd give an agent a task, switch to a browser tab or my editor, and come back later to find it had been waiting the whole time for me to click Allow.

So every approval meant stopping what I was doing, finding the right window, reading the request and answering it. With a few sessions running, that happened all the time. And the more often you're asked, the easier it gets to click Allow without really reading, which defeats the point of being asked.

### What I built

I wanted the question to come to me instead. Nod is a small tray app: when an agent needs permission, a card slides in over whatever I'm working on. It shows exactly what the agent wants to do (the full command, the diff, or the web address), and I answer with a click or a keyboard shortcut without leaving the app I'm in.

Then I added what I needed to actually trust it:

- **Warnings in plain words** for risky actions like force pushes and recursive deletes, with a short delay before Allow works, so a stray click can't approve them.
- **One set of rules for both agents, in every mode.** Things I never want an agent to do, like publishing a package or touching `.env` files or `.ssh`, are blocked in Claude Code and Codex alike, even when they run without asking. Things I always want to see, like a push, bring up the card. Simple commands I trust, like running the tests, skip it.
- **A history of every answer**, kept on my computer with secrets masked and a tamper check, so I can always see what my agents asked and who said yes.

Later I added Claude's own questions. When Claude Code stops to ask which way to go, I pick an answer on the same card instead of going back to its window.

Then came the end of the work. When an agent has finished something longer, a card tells me what it did, how long it took and which files changed, so I don't have to keep looking whether it's done.

The newest part is a better no. Often I don't want to stop an agent, I just want it done another way. So I can add a note, like "use pnpm, not npm", and the agent carries on with that instead of guessing what I didn't like.

If Nod isn't running, the agents ask in their own windows, as they always did, and my never-allow rules still hold. I built it with Claude Code's help, and it has been answering that agent's questions ever since.

### Why it stays personal

Before polishing Nod for a public launch, I looked at what already exists. There are plenty of apps that bring agent prompts to your desktop or your phone, and Anthropic and OpenAI both offer their own ways to answer from somewhere else. So instead of turning Nod into another product, I kept it as my own tool: built around how I work, fully local, no accounts, and covering both of the agents I use. It's here in case the code or the idea is useful to someone else.

## What it does

- **Shows exactly what's being approved.** The full command with syntax colors, a diff for edits, a preview of new files, or the URL of a web request.
- **Lets you say what to do instead.** Deny with a note, and the agent reads it word for word and goes on from there.
- **Takes your answer to Claude's questions.** When Claude Code gives you options to choose from, they're on the card: click one, tick several, or write your own. (Codex doesn't pass its questions on.)
- **Tells you when the work is done.** After a longer piece of work, a card says what was done, how long it took and which files changed. One click brings up the chat.
- **Warns in plain words.** Force pushes, recursive deletes, scripts piped from the internet, admin rights, credential files, and changes outside the project are flagged, and Allow waits a moment longer.
- **One set of rules for every agent, in every mode.** Never-allow rules block an action and always-ask rules bring it to you, even in Claude Code's Auto mode and Codex's Full access. Allow rules skip the card for simple commands, but never for anything Nod flags.
- **Keeps a history you can trust.** Every request and who answered it, on your computer, with secrets masked and each entry chained to the one before, so edits show. Export it as CSV or JSON.
- **Stays out of the way.** The card never takes the keyboard by itself, so typing in your editor can't approve anything. After your answer, you just type on where you were. Several requests queue up with a counter.
- **Hands back when it can't answer.** If Nod is closed, paused or crashes, or nobody answers, the agent shows its own prompt as if Nod weren't installed. A failure never answers yes, and your never-allow rules hold either way.
- **Stays local.** A loopback-only server with a secret token. No accounts, no telemetry, no network calls, and it works the same with any login, API keys included.
- **Is small enough to read.** No framework, no build step, and no runtime dependencies besides Electron.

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
    <td><img src="docs/images/claude-note-dark.png" alt="Claude Code wants to run npm install. Under the command is a text field that says: Use pnpm, not npm. The buttons are Back and Deny with note."></td>
    <td><img src="docs/images/outcome-note-dark.png" alt="The same card after the answer: a red cross, and under it: Denied. Use pnpm, not npm."></td>
  </tr>
  <tr>
    <td align="center">Say no, and what to do instead</td>
    <td align="center">The agent reads it word for word</td>
  </tr>
  <tr>
    <td><img src="docs/images/claude-question-dark.png" alt="Claude Code asks how people should sign in to the admin area. The card lists three options, each with a short explanation, and a field for something else."></td>
    <td><img src="docs/images/claude-questions-light.png" alt="Claude Code asks three questions, shown as tabs. The first is answered. The second takes more than one answer, and two are ticked."></td>
  </tr>
  <tr>
    <td align="center">Claude's questions: one click answers</td>
    <td align="center">Several questions, or several answers</td>
  </tr>
  <tr>
    <td><img src="docs/images/claude-finished-dark.png" alt="Claude Code finished in 12 minutes. The card says what it did, in three lines, and that 6 files changed. The buttons are Close and Open chat."></td>
    <td><img src="docs/images/codex-finished-light.png" alt="Codex finished in 4 minutes. The card says why a test had failed and that one file changed, tests/sign-in.test.ts."></td>
  </tr>
  <tr>
    <td align="center">When it's done: what happened, and what changed</td>
    <td align="center">One click brings up the chat</td>
  </tr>
  <tr>
    <td><img src="docs/images/history-dark.png" alt="The History & rules window: a list of requests from Claude Code and Codex, each with its answer and who gave it, such as Allowed by rule, or Allowed, Answered or Denied by you, under a line saying the tamper check passed."></td>
    <td><img src="docs/images/rules-dark.png" alt="The Rules tab: a line saying your rules are checked before every action in Claude Code and Codex, a form to add a Never allow, Always ask or Always allow rule, and the list of rules, such as never allow npm publish* and always ask git push*."></td>
  </tr>
  <tr>
    <td align="center">Every answer, kept and tamper-checked</td>
    <td align="center">One set of rules for every agent</td>
  </tr>
</table>

## Run it yourself

New to Nod? [Follow the five steps with pictures](docs/guide.md).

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

To have Nod start with your computer instead of running it from a terminal, build an installer for your system with `npm run dist` (it lands in `dist/`), install it, and choose **Settings → General → Open at login** in the tray menu. The installer isn't code-signed, so the first run needs a click-through:

- **Windows:** if SmartScreen warns you, choose **More info**, then **Run anyway**.
- **macOS:** the first time, open **System Settings → Privacy & Security** and choose **Open Anyway** for Nod.
- **Linux:** make the AppImage executable (`chmod +x`) and run it. Your desktop needs a system tray for Nod's menu. On GNOME, that's the AppIndicator extension.

## Connect your agents

| | Claude Code | Codex |
|---|---|---|
| Connect | Tray → **Connect Claude Code**, or `npm run setup -- claude` | Tray → **Connect Codex**, or `npm run setup -- codex` |
| What it changes | Adds Nod's hooks to `~/.claude/settings.json` | Adds Nod's hooks to `~/.codex/hooks.json` |
| Then | Restart Claude Code sessions that are already running | **Approve Nod's hooks once in Codex.** In the app: **Settings → Hooks** (or the **Review hooks** prompt). In the CLI: run `/hooks`. In the app, use **Approve for me** mode so Codex can ask (see [the FAQ](#faq)). |

The hooks do three things. One brings the agent's questions to the card. One checks your rules before every action, with a small script that Nod keeps in `~/.nod/bridge`; **History & rules** shows whether each agent really runs it. And one tells Nod when the agent has finished.

If you connected your agents before Nod had finished cards, the tray menu says **reconnect for finished cards**. Everything else goes on working until you do.

Setup only adds Nod's own entries, leaves everything else as it was, and backs each file up first. Run `npm run setup` to see what's connected, and `npm run setup -- all --remove` to take Nod out again (or untick the agent in the tray). Do that before you delete `~/.nod` or uninstall Node: Claude Code blocks every action while the script it should run is missing.

<details>
<summary><b>See exactly what it adds</b></summary>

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
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "/usr/local/bin/node",
            "args": ["/Users/you/.nod/bridge/nod-rules.js", "claude"],
            "onFailure": "block",
            "timeout": 30
          }
        ]
      }
    ],
    "Stop": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "/usr/local/bin/node",
            "args": ["/Users/you/.nod/bridge/nod-hook.js", "finished", "claude"],
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

The same entry as under `Stop` also goes under `StopFailure`, for when an error ended the work.

Codex, in `~/.codex/hooks.json`. On Windows, Nod uses the short form of paths with spaces, such as `C:\PROGRA~1\nodejs\node.exe`:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "/usr/local/bin/node /Users/you/.nod/bridge/nod-hook.js codex", "timeout": 600 }]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "/usr/local/bin/node /Users/you/.nod/bridge/nod-rules.js codex 600", "timeout": 600 }]
      }
    ],
    "Stop": [
      {
        "matcher": "*",
        "hooks": [{ "type": "command", "command": "/usr/local/bin/node /Users/you/.nod/bridge/nod-hook.js finished codex", "timeout": 10 }]
      }
    ]
  }
}
```

Some hooks also have a `statusMessage`, the text the agent shows while it waits. Setup writes both scripts into `~/.nod/bridge` and fills in the paths.

</details>

## Using Nod

| To | Do this |
|---|---|
| Allow | Click **Allow once** (or **Allow anyway** on a high-risk request), or press `Ctrl+Alt+Y` (`⌥⌘Y` on macOS) |
| Deny | Click **Deny**, or press `Ctrl+Alt+N` (`⌥⌘N` on macOS). The agent is told you said no, and tries another way. |
| Deny, and say what to do instead | Click **Note** next to **Deny**, write a note such as "use pnpm, not npm", and press `Enter`. (`Shift+Enter` starts a new line, `Esc` goes back.) |
| Always allow | Saves a rule so the agent won't ask again: on a Claude Code card, the rule Claude Code suggested (such as `Bash(npm install:*)`); on a Codex card, a Nod rule for that command. |
| Answer a question from Claude Code | Click an option, or write your own answer. Scroll through longer lists of options. With several questions, several answers or previews to compare, choose first and then press **Send**. |
| Answer in the agent | Click **Answer in Claude Code** or **Answer in Codex**. The agent's own prompt takes over. |
| Take a break | Tray → **Pause cards**. Agents ask you directly until you choose **Resume cards**. Your never-allow rules still hold. |
| Close Nod | Tray → **Quit Nod**. Nod hands back waiting requests without approving them. You can start it again right away. |
| Stop all agents | Tray → **Stop everything**. No agent can do anything until you choose **Let agents work again** (see [below](#stop-everything)). |
| Review answers and set rules | Tray → **History & rules…** |
| See some sample cards | Tray → **Show a demo**. Nothing in it is real, so any answer is fine. |

If you don't answer within 10 minutes, the agent takes the question back and asks you itself. On an ordinary Codex request, click **Answer in Codex** to return the decision to Codex. When an always-ask rule holds a command before Codex can ask, use **Discuss in Codex** to open an editable note. Choose **Back** to keep deciding or **Deny with note** to stop the command and ask Codex to discuss it in chat. Any future attempt still follows your rules.

Rules never answer Claude Code's questions, so they always come to you. Two things stay in Claude Code's own window: its plans, and the rare question the card can't show in full.

### Shortcuts

| Key | On a request | On a question |
|---|---|---|
| `Ctrl+Alt+Y` | Allow | Hand the card the keyboard |
| `Ctrl+Alt+N` | Deny | Pass it back to Claude Code |
| `Y` or `N` | Allow or deny | – |
| `Shift+N` | Open the note | – |
| `1` to `9` | – | Choose that option |
| `↑` `↓` | – | Go through the options |
| `←` `→` | – | Go through the questions |
| `Enter` | Send the note | Choose, or go on |
| `Shift+Enter` | New line in the note | New line in your own answer |
| `Esc` | Go back from the note | – |

The first two (`⌥⌘Y` and `⌥⌘N` on macOS) work from any app, but only while a card is waiting, and never while you're writing on it. You can change them in the [settings](#settings). The others work once you've clicked on the card. `Esc` also closes a finished card.

## Finished cards

When an agent has worked for a minute or more, a card tells you that it's done: what it did, in its own words, how long it took, and which files changed. **Open chat** brings up that chat in the Claude or Codex app. A chat in a terminal or an editor has no such button, because Nod can't find its window.

- **There's nothing to answer.** The card leaves after 30 seconds, but only counts the time while you're at the computer. Requests and questions always come first.
- **You choose when it comes.** Tray → **Settings → Cards → Finished card**: after 1 minute of work, after 5, every time, or never.
- **It comes when the work is really over.** While subagents are still busy, there's no card. When a long job runs in the background, the card waits for that too, up to 5 minutes. Something that keeps running, like a dev server, is named on the card.
- **It goes when the chat goes on.** Once you write the next message, the card has done its job.
- **It's only for chats you write in.** `claude -p`, `codex exec` and chats that run on a schedule don't bring up cards. Neither does work you stopped yourself.

If an error ended the work, Claude Code's card says **Stopped after** instead. Codex doesn't report that, so there you get no card.

The list of files comes from what the agent notes in its chat. Files that a command changed, not the agent's own editing tools, are only in there in Claude Code, and only for Git projects. For Codex, the files its subagents changed are missing.

## Stop everything

For when an agent does something you didn't want, or you just need them all to hold still. Choose **Stop everything** in the tray menu, and Claude Code and Codex can't run a command, change a file or use any other tool, in every mode and in every chat, subagents included. **Let agents work again** ends it.

<p align="center">
  <img src="docs/images/stopped-dark.png" width="420" alt="A small dark label with a red square: All agents are stopped. Next to it is a button: Let them work. Above it, a note says that Nod just stopped Claude Code from running npm run db:migrate.">
</p>

- **Cards that are waiting get a no**, and no new ones come up.
- **You can't forget it's on.** A small label stays on screen until you let agents work again, there or in the menu.
- **It holds without Nod.** Quit Nod or restart your computer, and it's still on.
- **Agents don't look for a way around it.** Claude Code's turn ends on the spot. Codex can't be ended from outside, so it's told to stop and wait for you.
- **They don't start again by themselves.** Once they can work again, tell each one to go on.

**Pause cards** hides cards while agents keep working. Choose **Resume cards** to see them again.

What it can't stop is a command that's already running, an agent on another computer or in the cloud, and what [rules can't see](#what-rules-cant-see) either. If it may not reach one of your agents, for example because that agent isn't connected, the label says so.

## Rules

One set of rules covers every agent. Add them in **History & rules**, from any past request in the history, or by hand in `~/.nod/rules.json`.

| Rule | What it does |
|---|---|
| Never allow `npm publish*` | Blocks publishing from any agent. The agent is told why, with your note. |
| Never allow `.env*` (file changes) | No agent edits an `.env` file, in any folder, with its own tools or with a command like `cp`. |
| Never allow `*.ssh*` (anything) | Blocks commands and file reads that touch `.ssh`. |
| Always ask about `git push*` | Every push comes to you, even when the agent runs without asking. |
| Always allow `npm test*` in one project | Runs the tests there without asking. |
| Always allow `*.stripe.com` (websites) | Lets agents read Stripe's docs without asking. |

**Never allow** wins over **always ask**, which wins over **always allow**.

In a rule, `*` stands for any text, so `git push*` covers `git push --force` too. For files, an always-allow rule with `docs/*` covers only what's directly in `docs`, and `docs/**` covers the folders in it as well. In never-allow and always-ask rules, `docs/*` already covers everything in it.

<details>
<summary><b>What rules look like in <code>rules.json</code></b></summary>

<br>

```json
{
  "version": 1,
  "rules": [
    { "action": "deny", "kind": "edit", "pattern": ".env*" },
    { "action": "ask", "kind": "shell", "pattern": "git push*", "note": "I want to see every push" },
    { "action": "allow", "kind": "shell", "pattern": "npm test*", "project": "/Users/you/acme-web" }
  ]
}
```

- `action`: `deny` (never allow), `ask` (always ask) or `allow` (always allow).
- `kind`: `shell` for commands, `edit` or `read` for files, `web` for websites, `mcp` for MCP tools, or `any`, but not in an allow rule.
- `project`, `agent` (`claude` or `codex`) and `note` can be left out. Without the first two, a rule holds in every project and for both agents.

Nod uses the new rules as soon as you save the file.

</details>

<p align="center">
  <img src="docs/images/codex-always-ask-dark.png" width="420" alt="A card for git push --force from Codex. Under the red warning it says: Your rule: always ask about git push*. I want to see every push. At the bottom: Codex is waiting. No answer means no.">
</p>

### Never allow and always ask

These hold in every mode, including the ones where the agent runs without asking: Claude Code's Auto and Bypass permissions modes, and Codex's Full access. They also cover what subagents do. A small script checks them before every action, which adds about a tenth of a second (in Codex on Windows about a third, because it starts PowerShell for every hook).

- **They look inside commands.** `cd x && npm publish`, `bash -c "npm publish"` and `npx npm publish` are all caught. A command Nod can't read to the end comes to you.
- **They hold without Nod.** While Nod is closed or paused, never-allow rules still block. For always-ask rules, Claude Code asks in its own window, but Codex can't ask there, so it doesn't run the action.
- **They protect themselves.** With at least one of these rules, Nod also asks before an agent changes the files that could switch them off: Nod's own folder, and the settings files of Claude Code and Codex.

### Always allow

These skip the card, and stay narrow on purpose. They never cover:

- **Anything Nod flags.** Force pushes, recursive deletes, scripts from the internet and the rest of the risk list still come to you.
- **Chained, piped or redirected commands.** `npm test && curl … | sh` shows a card, even with an `npm test*` rule.

When a rule answers, a short note says so, so nothing happens out of sight. On a Codex card, **Always allow** saves a rule like these for that command. Claude Code cards keep Claude Code's own "always allow".

### What rules can't see

Rules judge what an agent says it's about to do. They're a guard, not a sandbox, and these get past them:

- **What a script or program does once it runs.** `npm run deploy` is checked as `npm run deploy`, not as whatever that script starts.
- **What a search turns up.** Searching a whole folder can show lines from a file you never let agents read.
- **A few things the agents don't report.** In Claude Code, files you mention with `@` and commands a skill runs while it loads. In Codex, its hosted web search and text typed into a program that's already running.
- **A check that can't start.** Then Claude Code blocks the action, but Codex lets it run. (If Node isn't on your computer, Nod runs the check with its own runtime, and then Claude Code lets the action run too.)

`claude -p` has nobody to ask, so there an always-ask rule means no.

## History

Every request is recorded on your computer in `~/.nod/history.jsonl`: when, which agent and project, what it asked, how risky it was, and who answered (you, a rule, the agent's own prompt, or the timeout). Your answers to questions and your notes are kept too, and so is when you stopped everything and what that blocked.

- **Secrets are masked.** Values that look like API keys, tokens or passwords are masked before anything is written.
- **Changes show.** Each entry carries a fingerprint of the one before it, so an entry edited or removed outside Nod shows up as a failed tamper check.
- **You're in charge of it.** Open it from **History & rules** to search it, export it as CSV or JSON, clear it, or turn it off.

It keeps the latest 5,000 entries.

## Settings

Open **Settings** from Nod's tray icon. Changes save automatically.

- **Cards** shows a sample card. Choose a theme, position and accent color, or click **Default** to reset the accent. Nod adjusts the shade for contrast. Cards ease in and out, following your system's reduced motion preference.
- **History & rules** shows totals above the list. Use **Reset filters** to clear your search without removing entries.
- **Nod Live** opens from the tray or Settings. Check each agent’s waiting requests, oldest wait and open
  finished cards. The tray tooltip shows counts at a glance. Answer requests on the floating card.
- **Nod Island** in Settings → Cards expands from a floating pill into a permission card. Hover or focus
  the pill to see the last card time for Claude Code and Codex since enabling it this session. Click for Settings.
  Drag the idle pill to move it. Choose a Position preset to reset it. **Hide when idle** hides it after five
  seconds and brings it back for new requests. The count excludes finished cards. A brief check or cross
  confirms your decision. Island respects reduced motion and never changes approval timing.
- **Command Translator** in Cards adds a plain-English explanation to new cards for recognized commands.
  Always review the original command. Compound commands and unknown flags are left unexplained.
- **Focus mode** in Settings → Sound quiets routine sounds and rule notifications. Requests still appear.
  Toggle Focus from the tray. Choose and preview separate request sounds for Claude Code and Codex. Global Off also silences warnings.
- **Nod Recap** in Insights summarizes seven local calendar days of recorded activity, including rule decisions.
- **Smart reminders** in Settings → Cards can highlight a waiting request after 30 seconds and chime at 2 minutes or at both 2 and 5 minutes. Off by default. Sound Off keeps highlights silent.
- **Sound** includes a volume slider for all cards. Use **Preview** to hear the selected request sound at that volume.
- **General** includes keyboard shortcuts, rule notifications and startup where supported. Manage history in **History & rules**.
- **Setup guide** opens automatically on first run. Choose an installed agent, confirm the connection and try a demo. You can skip connecting and return here later.

### Your month with Nod

Open **Settings → Insights** and choose a month to see activity from the history saved on this computer. The chart counts requests by the local day they ended. Hover over a day or focus the chart and use the arrow keys to inspect the count. The agent bar compares Claude Code and Codex. **Answered by you** includes denials and answers to questions. Rule decisions appear separately. Combined wait time adds up the time each request waited, including overlapping requests.

Choose **Nod Wrapped** to preview a monthly recap, then **Save PNG** to keep a 1080 × 1350 image. The image includes daily activity, request and agent totals, your answer count and rule blocks. Commands, projects, file paths and notes stay out of the image. You decide where to share it.

The built-in demo project and stop/resume switches are excluded. Turning off history pauses new records. Clearing or trimming history also removes those entries from Insights the next time you open it.

**Settings → About Nod** tells the story behind the app and links to its creator and source code.

### Change the pop-up sound

1. Open Nod’s tray menu and select **Settings → Sound**.
2. Pick **Original** or **Mm-hm?** to preview a built-in request sound. To use a clip from your computer, select **Choose your own…** and pick a WAV, MP3, M4A, OGG, FLAC or MP4 file up to 3 seconds and 2 MB.
3. Nod previews your clip and shows its filename under Sound. It keeps a private copy, so you can move the source file afterward.

Regular requests play the selected clip once. For a quick two-part sound, trim a single clip to include both parts at the rhythm you want. Warning and finished cards have their own chimes. Select **Off** to silence all three.

The rest are in `~/.nod/config.json` (tray → **Settings → General → Show settings file**). Restart Nod after you edit it.

| Setting | Default | What it sets |
|---|---|---|
| `ui.allowKey`, `ui.denyKey` | `CommandOrControl+Alt+Y`, `CommandOrControl+Alt+N` | Global shortcuts, in [Electron's accelerator format](https://www.electronjs.org/docs/latest/api/accelerator). On many European keyboard layouts `Ctrl+Alt` works as AltGr and types characters, so pick something like `CommandOrControl+Shift+F9` there. |
| `ui.finishedAfterSec` | `60` | How many seconds an agent has to work for a finished card. `0` means every time, `null` never. |
| `hookTimeoutSec` | `600` | How long an agent waits for your answer before asking you itself |
| `port` | `46630` | The local port Nod listens on |

After you change `port` or `hookTimeoutSec`, reconnect your agents (`npm run setup -- all`, or from the tray).

### Nod's files

Nod keeps them in `~/.nod`. On Windows, `~` is your user folder, such as `C:\Users\you`. To keep them somewhere else, set the `NOD_HOME` environment variable.

| File | What's in it |
|---|---|
| `config.json` | Your settings, and the token the agents' hooks need to reach Nod |
| `rules.json` | Your rules |
| `history.jsonl` | The history |
| `bridge/` | The scripts the hooks run. Nod renews them when it starts. |
| `stopped` | Only there while everything is stopped. Without it, agents can work. |

## How it works

```mermaid
flowchart LR
  A[Claude Code or Codex] -- "before every action" --> R["nod-rules.js<br/>checks your rules"]
  A -- "when it would ask you" --> S
  A -- "when it has finished" --> S
  R -. "blocked, or waiting for you" .-> S
  subgraph Nod
    S["Local server<br/>127.0.0.1 only"] <--> C[The card]
  end
```

Both agents have a `PermissionRequest` hook that runs right before they would ask you something. Nod's hook sends the request to a small server inside the app, which keeps the connection open while the card is up. **Your answer becomes the hook's response**, with your note if you wrote one, and also when Claude Code asks you to choose. If anything goes wrong (Nod is closed, paused, crashes, or you don't answer), the agent shows its own prompt as if Nod weren't there.

They also have a `PreToolUse` hook that runs before every action, asked about or not. That's where your never-allow and always-ask rules are checked, and whether you've stopped everything, by a script that doesn't need Nod to be running. It never says yes: it blocks, asks, or stays out of the way.

The third one, `Stop`, runs when the agent has finished. It brings the agent's last message. The time and the files come from the end of the chat's transcript, a file that both agents keep on your computer.

The full system design, failure modes, and security model are in [docs/DESIGN.md](docs/DESIGN.md).

## Security

Anything that answers permission prompts for an AI agent is a security boundary, so Nod is built like one:

- The server listens on `127.0.0.1` only and requires a random 256-bit token. It rejects anything that looks like it came from a web page.
- HTTP can only *ask*. Decisions come only from your click, your shortcut, or a rule you wrote, and notes only from what you write on the card.
- The card is a sandboxed page with a strict Content Security Policy, and agent text is always shown as text, never as HTML.
- Buttons wake up a moment after the card appears, so a click meant for the window underneath can't land on **Allow once** or **Allow anyway**.
- Nod never approves Codex's hooks for you. You trust them yourself, once, in Codex.
- Rules lean towards no: never-allow and always-ask rules match broadly and hold in every mode, and allow rules can't cover flagged, chained or partly matching requests. While Nod runs, every rule decision is shown and recorded. Rules are still a guard, not a sandbox: see [what they can't see](#what-rules-cant-see).
- The history masks secrets before writing, and chains its entries so tampering shows.
- **Open chat** can only open a chat in the Claude or Codex app. Nod makes that link itself, so an agent can't put in one of its own.

Found a vulnerability? Please report it privately, as described in [SECURITY.md](SECURITY.md).

## FAQ

<details>
<summary><b>Does it work with ChatGPT, claude.ai, or other chat apps?</b></summary>
<br>
No. Nod needs an agent with a permission hook it can answer, and chat apps don't offer one. Claude Code and Codex do. More agents can be added as they add blocking hooks (see <a href="CONTRIBUTING.md">CONTRIBUTING.md</a>).
</details>

<details>
<summary><b>What happens if Nod isn't running?</b></summary>
<br>
The agent asks you in its own window, as it always did. Your never-allow and always-ask rules are still checked, but Codex can't ask about an always-ask rule on its own, so it doesn't run that action. What happens while Nod is closed isn't in the history.
</details>

<details>
<summary><b>My agent says I stopped it with Nod. How do I let it go on?</b></summary>
<br>
Choose <b>Let agents work again</b> in Nod's tray menu, then tell the agent to go on. If Nod isn't running, start it, or delete the file <code>stopped</code> in <code>~/.nod</code>. That does the same.
</details>

<details>
<summary><b>Can Nod approve things on its own?</b></summary>
<br>
Only through a rule you wrote, and even then never for anything Nod flags as risky, or for chained, piped or redirected commands. Without rules, never. And if Nod fails, the agent shows its own prompt: a failure never approves anything.
</details>

<details>
<summary><b>Does Nod use up my Claude or ChatGPT plan?</b></summary>
<br>
No. Nod never talks to a model itself. It shows what the agent sends and passes back your answer, and the agent reads that the same way as an answer in its own window.
</details>

<details>
<summary><b>Codex never shows a card. Why?</b></summary>
<br>
Nod answers the questions Codex would ask you, so Codex has to be in a mode where it asks. In the Codex app, pick <b>Approve for me</b> in the chat's permissions: Nod's card comes before ChatGPT's automatic review. <b>Full access</b> never asks, and <b>Ask for approval</b> blocks commands that need more access instead of asking about them. Also check that Nod's hooks are trusted in <b>Settings → Hooks</b> and aren't marked <i>Hook changed since last trusted</i>.
</details>

<details>
<summary><b>I let my agent run without asking. Is Nod still any use?</b></summary>
<br>
Yes, that's what never-allow and always-ask rules are for. Let the agent work on its own in Claude Code's Auto mode or Codex's Full access, and add rules for the few things that shouldn't just happen, such as pushing, publishing or touching <code>.env</code> files.
</details>

<details>
<summary><b>I use Claude Code in Claude Desktop or VS Code. Does it still work?</b></summary>
<br>
Yes. Claude Code shows its own prompt at the same time as Nod's card, there and in the terminal. Answer either one; the first answer wins and the other goes away.
</details>

<details>
<summary><b>Why does Codex ask me to review a hook?</b></summary>
<br>
Codex runs a new hook only after you approve it, which keeps other programs from quietly adding one. Nod leaves that decision to you. Approve Nod's hooks once in <b>Settings → Hooks</b> in the app, or with <code>/hooks</code> in the CLI.
</details>

<details>
<summary><b>How do I update Nod?</b></summary>
<br>
Quit Nod from its tray menu, run <code>git pull</code> and <code>npm install</code> in its folder, and start it again. If you built an installer, build a new one with <code>npm run dist</code> and open that. If the tray menu then says <b>reconnect</b> next to an agent, click it. Codex asks you to approve hooks that are new.
</details>

<details>
<summary><b>How do I remove Nod?</b></summary>
<br>
Untick your agents in the tray menu, or run <code>npm run setup -- all --remove</code>. Then quit Nod and close the chats that are still open, because they may go on using its scripts. After that you can delete Nod itself and <code>~/.nod</code>, where your rules and history are. Electron, which Nod runs on, also leaves a small cache in a folder named <code>Nod</code> where your system keeps app data (<code>%APPDATA%</code> on Windows).
</details>

<details>
<summary><b>The card fades in instead of sliding. Why?</b></summary>
<br>
Nod follows your system's reduce-motion setting. On Windows, turn on <b>Settings → Accessibility → Visual effects → Animation effects</b> for the full motion. On macOS, turn off <b>Reduce motion</b> in <b>System Settings → Accessibility → Display</b>.
</details>

<details>
<summary><b>Does Nod see my code?</b></summary>
<br>
It sees only what the agent reports, such as the command, the edit or the question it asks you, and only on your machine. While a Claude Code card is up, it also follows the end of that chat's transcript file, to notice when you answer in Claude Code instead. When an agent has finished, Nod reads that file back to your last message, to find out how long it took and which files changed. It keeps nothing from it. Nothing is sent anywhere.
</details>

## Develop

```sh
npm start                     # run Nod from source
npm test                      # unit and integration tests (seconds)
npm run e2e                   # starts the real app and clicks through it
node scripts/verify-rules.js  # checks rules, stopping, questions and notes with the real Claude Code and Codex
npm run demo                  # sends sample requests to a running Nod
npm run screenshots           # re-renders the card images in docs/images
npm run screenshots:panel     # re-renders the History & rules images
npm run dist                  # builds an installer for this OS into dist/
```

Set `NOD_DEBUG=1` for logs and DevTools. Point `NOD_HOME`, `CLAUDE_CONFIG_DIR`, and `CODEX_HOME` at scratch folders to keep your real settings out of it.

```
bridge/          nod-hook.js: forwards hooks that can only run a command to Nod, and fails open
src/core/        server, card model, risk check, rules and the check that applies them, finished cards, history, setup (plain Node, no Electron)
src/main/        Electron main process: window, tray, shortcuts
src/renderer/    the card and the History & rules window: plain HTML, CSS, and JavaScript
scripts/         setup and demo CLIs, tests of the whole app, screenshots, icons
test/            unit and integration tests
docs/            the system design, how to record a demo, and the images in this README
assets/          the app and tray icons
```

Working on it with Claude Code or Codex? Both read [AGENTS.md](AGENTS.md) by themselves. It has the rules, the commands, and how two agents share the project without getting in each other's way.

Forking it for yourself under another name? Change `src/core/brand.js`, plus `name`, `productName`, and `build.appId` in `package.json`.

This is a personal project, so I can't promise to take feature requests, but bug reports and fixes are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)

Nod is an independent personal project, not affiliated with or endorsed by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic. Codex and ChatGPT are trademarks of OpenAI.

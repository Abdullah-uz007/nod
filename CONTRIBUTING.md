# Contributing to Nod

Nod is a personal project (see the README for the story), so it follows what I need day to day. Bug reports and fixes are very welcome. For anything bigger, please open an issue first, so we can check it fits before you spend time on it.

Thanks for helping. Nod answers permission prompts for AI agents, which puts it on a security boundary, so a few rules matter more here than in most projects.

## Ground rules

1. **When anything fails, hand back.** Every error, timeout, or crash must end with the agent asking the person itself. Never with an approval, and never with a stuck agent. Where a never-allow or always-ask rule applies and nobody can be asked, the action doesn't run.
2. **Only a person approves**, on the card or with a rule they wrote. Never-allow rules always win, and allow rules never cover flagged, chained or partly matching requests. No "approve all", and no HTTP endpoint that decides anything.
3. **Agent text is data.** Put it on the page with `textContent`. Never `innerHTML`, never `eval`.
4. **No runtime dependencies.** Development dependencies only when they clearly pay for themselves.
5. **Keep `src/core` free of Electron**, so it stays easy to unit test.

## Getting started

```sh
npm install
npm start
```

Nod starts in your tray, and `npm run demo` sends it sample requests. Set `NOD_DEBUG=1` to log to the terminal and turn on DevTools for the card. Add `NOD_DEBUG_PAYLOADS=1` to also log each request's full payload, which helps when adding an agent. Payloads include commands and file paths, so don't paste them publicly.

While you work, keep your real settings out of it by pointing these at scratch folders:

| Variable | Folder it replaces |
|---|---|
| `NOD_HOME` | `~/.nod` (Nod's settings and token) |
| `CLAUDE_CONFIG_DIR` | `~/.claude` |
| `CODEX_HOME` | `~/.codex` |

## Tests

| Command | What it covers |
|---|---|
| `npm test` | Unit and integration tests. They take seconds and use temporary folders. |
| `npm run e2e` | Starts the real app with throwaway settings and clicks through it. Run it when you change `src/main` or `src/renderer`. To test a packaged build instead, set `NOD_E2E_APP` to its executable, such as `dist/win-unpacked/Nod.exe`. |
| `npm run screenshots` | Re-renders every card into `docs/images`. If you change how cards look, include before and after images in your pull request. |
| `node scripts/verify-rules.js` | Runs the real Claude Code and Codex and checks that rules hold in every mode, that nothing runs once everything is stopped, that notes and answers to Claude Code's questions arrive, and that finished cards say the right things. No account needed: a stand-in model on your computer asks for one harmless action. Run it when you change the rules, the stop, the questions, the finished cards or the hooks, and after an agent updates. `--only question` runs only the checks with that word in their name. |
| `node scripts/verify-claude.js` | A live check of a real request from your installed Claude Code. It denies everything it's asked, and uses a little of your Claude usage. |

## Project layout

```
bridge/nod-hook.js        Forwards hooks that can only run a command to Nod, fails open
src/core/server.js        Local HTTP server: auth, long-poll, hang-up detection
src/core/normalize.js     Turns each agent's payload into one card model
src/core/risk.js          Plain-language warnings for risky actions
src/core/decisions.js     Each agent's exact response JSON
src/core/questions.js     Reads Claude Code's questions, and builds the answers it expects
src/core/controller.js    The queue, and the rules for answering it
src/core/rules.js         Never-allow, always-ask and allow rules for every agent
src/core/shell*.js        Reads a shell command: what it runs, changes, reads and visits
src/core/check.js         Checks the rules before every action (runs as ~/.nod/bridge/nod-rules.js)
src/core/bundle.js        Packs that check into one file
src/core/stop.js          The switch behind "Stop everything"
src/core/transcript.js    Closes a card when you answer in Claude Code's own window
src/core/finish.js        What a finished card says, from the end of the chat's transcript
src/core/finished.js      When a finished card comes, and when it goes
src/core/lines.js         Reads transcripts from the end, a piece at a time
src/core/sound.js         Bounded reads and the private copy of a picked sound
src/core/history.js       The local, tamper-evident history
src/core/setup.js         Adds and removes hooks in agent settings, with backups
src/main/                 Electron: window, tray, shortcuts, dialogs
src/renderer/             The card and the History & rules window: plain HTML, CSS, and JavaScript
scripts/                  Setup and demo CLIs, end-to-end test, live checks, screenshots, icons
docs/DESIGN.md            How it all fits together, and why
AGENTS.md                 Instructions for coding agents that work on Nod (CLAUDE.md points to it)
```

## Adding an agent

Nod can support an agent that has a hook which runs before a permission prompt, waits for the hook's answer, and lets the hook allow or deny. To add one:

1. Map its payload to the card model in `src/core/normalize.js`.
2. Build its exact allow and deny responses in `src/core/decisions.js`.
3. Add install, uninstall, and status to `src/core/setup.js`. Back files up first, and never reorder other hooks.
4. If it has a hook that runs before every action, run the rule check there (`src/core/check.js`). Find out what its answers do in the modes where it never asks, and which one ends its turn (`buildStop` in `src/core/decisions.js`), and add it to `scripts/verify-rules.js`.
5. If it has a hook for the end of its work, teach `src/core/finish.js` to read its transcript: when you last wrote, and which files changed since.
6. Add tests for each of these, and a sample request to `src/core/demo.js`.
7. Write down what the agent does when its hook fails or times out. It must fall back to asking the person.

## Pull requests

- Keep them small and focused. Say what changed and how you tested it.
- For changes you can see, add screenshots in light and dark.
- Match the surrounding style: 2-space indents, single quotes, semicolons, lines up to about 120 characters. `.editorconfig` covers the basics.

## Security issues

Please don't open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

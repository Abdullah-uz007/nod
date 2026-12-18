# Contributing to Nod

Nod is a personal project (see the README for the story), so it follows what I need day to day. Bug reports and fixes are very welcome. For anything bigger, please open an issue first, so we can check it fits before you spend time on it.

Thanks for helping. Nod answers permission prompts for AI agents, which puts it on a security boundary, so a few rules matter more here than in most projects.

## Ground rules

1. **When anything fails, hand back.** Every error, timeout, or crash must end with the agent asking the person itself. Never with an approval, and never with a stuck agent.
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
| `node scripts/verify-claude.js` | A live check against your installed Claude Code. It denies everything it's asked, and uses a little of your Claude usage. |

## Project layout

```
bridge/nod-hook.js        Codex's hook: forwards the request to Nod, fails open
src/core/server.js        Local HTTP server: auth, long-poll, hang-up detection
src/core/normalize.js     Turns each agent's payload into one card model
src/core/risk.js          Plain-language warnings for risky actions
src/core/decisions.js     Each agent's exact response JSON
src/core/controller.js    The queue, and the rules for answering it
src/core/rules.js         Never-allow and allow rules for every agent
src/core/history.js       The local, tamper-evident history
src/core/setup.js         Adds and removes hooks in agent settings, with backups
src/main/                 Electron: window, tray, shortcuts, dialogs
src/renderer/             The card and the History & rules window: plain HTML, CSS, and JavaScript
scripts/                  Setup and demo CLIs, end-to-end test, screenshots, icons
docs/DESIGN.md            How it all fits together, and why
```

## Adding an agent

Nod can support an agent that has a hook which runs before a permission prompt, waits for the hook's answer, and lets the hook allow or deny. To add one:

1. Map its payload to the card model in `src/core/normalize.js`.
2. Build its exact allow and deny responses in `src/core/decisions.js`.
3. Add install, uninstall, and status to `src/core/setup.js`. Back files up first, and never reorder other hooks.
4. Add tests for each of these, and a sample request to `src/core/demo.js`.
5. Write down what the agent does when its hook fails or times out. It must fall back to asking the person.

## Pull requests

- Keep them small and focused. Say what changed and how you tested it.
- For changes you can see, add screenshots in light and dark.
- Match the surrounding style: 2-space indents, single quotes, semicolons, lines up to about 120 characters. `.editorconfig` covers the basics.

## Security issues

Please don't open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

# Working on Nod

These are the shared instructions for every coding agent on this project. Codex reads this file by itself, and Claude Code reads it through `CLAUDE.md`. Both agents work on Nod, sometimes at the same time, and either one can run out of usage in the middle of a task. So work in a way that lets the other one carry on.

Nod is a small Electron tray app. When Claude Code or Codex needs permission, a floating card shows what the agent wants, and a person allows or denies it. It's a personal project, and the code is public.

## Start here

1. Read `HANDOFF.md` in the **main folder**, the first folder that `git worktree list` shows. It says who is working on what, what comes next and what is on hold. It isn't on GitHub. If it's missing, look at the branches and the open pull requests instead.
2. Run `git fetch`, then `git worktree list` and `git status`.
3. If you're asked to carry on with something, look for its line in `HANDOFF.md`, go to its folder, and read `git status`, `git log main..` and `git diff` before you change anything.

## Two agents, one project

- **The main folder stays on `main`, and nobody edits code there.** It always shows the finished version.
- **Every task gets its own branch and its own folder**, inside `.worktrees`. From the main folder:
  ```sh
  git fetch origin
  git worktree add --no-track -b feat/short-name .worktrees/short-name origin/main
  ```
  Use `feat/`, `fix/` or `docs/`. The folder finds the main folder's `node_modules` by itself, so there's nothing to install. If your app already gave you a worktree of your own, use that one.
- **Add your line to `HANDOFF.md` before your first edit**, and take it out when the work is merged. Change only your own lines, and read the file again right before you write to it.
- **Never edit, switch, reset, stash or delete a branch or folder that has someone else's line.** The exception is when the user asks you to take the task over. Then put your name on the line first.
- **Don't use `git stash`.** All folders share one stash, so you could take the other agent's work.
- **Commit each finished step on your task's branch**, without asking. A usage limit comes without a warning, and whatever isn't committed or written down is hard to pick up.
- **Push, open pull requests and merge only when the user says so.** Changes reach `main` through a pull request, unless the user asks for a direct commit. Never force-push.
- If `main` moved while you worked, merge `origin/main` into your branch and run the tests again before the pull request.

### Before you stop

Update your line in `HANDOFF.md`: what works, what doesn't yet, the next step, and which checks you ran. Write it so that someone who hasn't seen your chat can go on. Do it after every bigger step too, not only at the end.

## Rules for the code

Nod answers permission prompts for other agents, so it's a security boundary. `CONTRIBUTING.md` has the full list. These come first:

1. **When anything fails, hand back.** An error, a timeout or a crash ends with the agent asking the person itself. Never with an approval, and never with a stuck agent.
2. **Only a person approves**, on the card or with a rule they wrote. No "approve all", and no HTTP endpoint that decides anything.
3. **Text from agents is data.** Use `textContent`, never `innerHTML` or `eval`.
4. **No runtime dependencies**, no framework and no build step.
5. **`src/core` stays free of Electron.**

Style: plain JavaScript (CommonJS), 2 spaces, single quotes, semicolons, lines up to about 120 characters. Text that people see is short, plain English. Match the code around it.

## Where things are

| | |
|---|---|
| `src/core/` | Everything that decides: server, card model, rules, history, setup |
| `src/main/` | Electron: window, tray, shortcuts |
| `src/renderer/` | The card and the History & rules window |
| `bridge/nod-hook.js` | What Codex runs to reach Nod |
| `scripts/`, `test/` | Setup, demo, checks with the real app and agents, unit tests |
| `docs/DESIGN.md` | How it all works, and why. Read the part you're about to change. |
| `CONTRIBUTING.md` | Every file, every test command, and how to add an agent |

When behaviour changes, change `docs/DESIGN.md` and `README.md` in the same branch.

## Commands

| Command | When |
|---|---|
| `npm test` | After every change. Takes seconds. |
| `npm run e2e` | After a change in `src/main` or `src/renderer`. Opens the real app for about 2 minutes. |
| `node scripts/verify-rules.js` | After a change to rules, stop, questions, notes, finished cards or hooks. Runs the real agents and needs no account. `--only <word>` runs a part, and `--program <path>` picks the agent's program when it isn't on your PATH. |
| `npm start` | Starts Nod. Only one can run at a time. |

Tests use free ports and throwaway folders, so both agents can run them at the same time.

## Don't lock yourself out

You are probably running behind Nod yourself, because its hooks are in the user's Claude Code and Codex.

- **Never test with the real `~/.nod`, `~/.claude` or `~/.codex`.** Point `NOD_HOME`, `CLAUDE_CONFIG_DIR` and `CODEX_HOME` at a throwaway folder. A file called `~/.nod/stopped` stops every agent on the computer, you included, and only the user takes it away.
- **Don't change the user's hooks, rules or Codex's hook trust without asking.** Codex ties its trust to the exact hook command, so another command means the user has to approve it again.
- **A rule can ask the user about your own command**, such as `git push`. Wait for the answer and don't look for a way around it. A note in the answer comes from the user.
- If Nod's check script goes missing, Claude Code blocks every action. Disconnect first: `npm run setup -- all --remove`.

## Traps we already fell into

- **Test hooks with the real agents.** Codex on Windows runs hook commands in PowerShell. Tests that assumed `cmd.exe` passed while the real app got nothing.
- **To stop Codex, send a plain deny.** It ignores `"ask"`, and it drops any `PreToolUse` answer that has `continue` in it and runs the action. In Claude Code, `continue: false` needs a deny next to it, or the action runs first.
- **`npm start` fails with "Cannot read properties of undefined (reading 'requestSingleInstanceLock')"?** Some agent apps set `ELECTRON_RUN_AS_NODE`. Remove it for that command: `env -u ELECTRON_RUN_AS_NODE npm start`, or in PowerShell `Remove-Item Env:ELECTRON_RUN_AS_NODE` first.
- Some regular expressions in `bridge/nod-hook.js` and `src/core` contain an invisible byte-order mark. Edit those lines with care, and run `npm test` afterwards.
- `npm start -- --version` starts a second Nod instead of printing a version.
- Electron unpacks itself the first time it starts, not during `npm install`.
- Before you delete the branch another pull request is based on, point that pull request at `main`. Otherwise GitHub closes it.

## Commits and pull requests

- One subject per commit. Say what changes for the person using Nod, in plain words: "Deny with a note that says what to do instead".
- In the pull request, say what changed, how you tested it and what you didn't test. For changes people can see, add pictures in light and dark.
- Sign with your own name, for example in a `Co-Authored-By` line. Never with the other agent's.
- The repository is public. Keep keys, private paths, and what's in `HANDOFF.md` out of commits and pull requests.

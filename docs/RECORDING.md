# Recording a demo

Tips for a clean screen recording or GIF of Nod, for a pull request, a post, or a video.

## Before you record

1. **Turn animations on.** Nod follows your system's reduce-motion setting and uses simple fades when it's on.
   - Windows: **Settings → Accessibility → Visual effects → Animation effects**.
   - macOS: turn off **Reduce motion** in **System Settings → Accessibility → Display**.
2. **Choose a corner and a theme** from the tray menu. Top right reads well on video, and dark looks best on a dark wallpaper.
3. **Turn on Sound** in the tray menu if you're recording system audio. The chime is part of the effect.
4. **Use a scratch project.** Cards show the project folder's name and the full command, so keep real secrets off screen.
5. **Mind the scale.** The card is 380 points wide. On a large or 4K screen, crop the recording to the corner where it appears.

## Make cards appear

**Without an agent:** `npm run demo` sends five samples to the running app: a command, a question, a patch from Codex, a risky push, and an agent that has finished.

```sh
npm run demo -- --list                              # every sample
npm run demo -- claude-edit codex-push --gap 3000   # pick samples, 3 s apart
```

**With a real agent:** open Claude Code or Codex in a scratch repository, in a mode that asks before acting. That's **Manual** mode in Claude Code (its terminal and VS Code sessions start in Auto), or **Approve for me** in the Codex app (not Full access or Ask for approval). Ask for something that needs your OK. Commands that need the internet are the surest, because Codex's sandbox blocks the network: "run git ls-remote https://github.com/openai/codex HEAD", "install zod and add a schema for the signup form", or "commit this and push it". Then switch to another app, and the card shows up there.

**For a note,** ask the agent for something it would do its own way: "install zod" in a project with a `package-lock.json` brings up `npm install zod`. Click the speech bubble next to **Deny**, write "use pnpm, not npm" and press `Enter`. The next card should say `pnpm add zod`.

**For a question,** tell Claude Code to ask you: "ask me which layout I want before you start". Its options show up on the card, and a click on one sends your answer.

**For a finished card,** choose **Every time** under **Finished card** in the tray menu, so you don't have to wait a minute. Then give the agent something small to do. The card stays for 30 seconds, and longer while the pointer is on it.

**For Stop everything,** give an agent something with several steps, let it start, and choose **Stop everything** in the tray menu. Its next step is blocked and the label comes up. This also stops every other agent on your computer, so finish what you need first.

**In a mode that doesn't ask:** add an always-ask rule for `git push*` in **History & rules**, let the agent run in Auto mode or with Full access, and ask it to push. Everything else runs by itself, and the push brings up the card.

## A 45-second story

| Time | Shot |
|---|---|
| 0–3 s | You're reading docs in a browser. A card slides in: Codex wants to run a command. |
| 3–8 s | The problem: the agent's window, idle, waiting for an answer nobody sees. |
| 8–15 s | Press `Ctrl+Alt+Y` without touching the mouse. The card says "Allowed" and the agent keeps going. |
| 15–25 s | Claude Code wants to run `npm install`. Click the speech bubble, write "use pnpm, not npm", press `Enter`. Its next card says `pnpm add`. |
| 25–32 s | A risky one: `git push --force`, with the red warning and **Allow anyway**. Deny it. |
| 32–38 s | Three requests at once: the stacked cards and the "1 of 3" counter. |
| 38–45 s | Setup in one line, `npm run setup -- all`, then the repository link. |

Built-in recorders work well: **Win+Alt+R** (Xbox Game Bar) on Windows, and **Shift+Command+5** on macOS. OBS works everywhere.

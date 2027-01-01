<div align="center">

<img src="images/guide/icon.png" width="72" alt="">

# Set up Nod, step by step

</div>

Claude Code asks before it does things. But it asks in its own window, and you don't see it. Nod shows you the question on top of any window, and you answer with one click or a shortcut.

Setting it up takes five steps, and there's a picture for each one. If something doesn't work, go to [No card? Five things to check](#no-card-five-things-to-check).

- [Before you start](#before-you-start)
- [1. Paste 4 lines](#1-paste-4-lines)
- [2. Connect Claude Code](#2-connect-claude-code)
- [3. Restart Claude Code](#3-restart-claude-code)
- [4. Try the demo](#4-try-the-demo)
- [5. Answer from any window](#5-answer-from-any-window)
- [Three good rules for the start](#three-good-rules-for-the-start)
- [Start Nod with your computer](#start-nod-with-your-computer)
- [No card? Five things to check](#no-card-five-things-to-check)
- [Update or remove Nod](#update-or-remove-nod)

## Before you start

You need a computer with Windows, macOS or Linux, and a terminal. That's the window where you type commands:

- **Windows:** press the Windows key, type `cmd`, press Enter.
- **Mac:** press `Cmd + Space`, type `Terminal`, press Enter.

Then check that you have these three. Type the command and press Enter. If you see a version number, you have it.

| You need | Check it with | Get it here |
|---|---|---|
| Node.js, 22.12 or newer | `node -v` | [nodejs.org](https://nodejs.org) |
| Git | `git --version` | [git-scm.com](https://git-scm.com) |
| Claude Code, 2.1 or newer (or a recent Codex) | `claude --version` | [code.claude.com](https://code.claude.com/docs) |

> [!TIP]
> **No Git?** It works without it. Open the [project page](https://github.com/Abdullah-uz007/nod), click **Code**, then **Download ZIP**, and unpack it. Open a terminal in that folder (on Windows, click into the folder's address bar, type `cmd` and press Enter) and go on with `npm install`.

## 1. Paste 4 lines

Paste the first line, press Enter and wait until it's done. Then do the same with the next one.

```sh
git clone https://github.com/Abdullah-uz007/nod.git
cd nod
npm install
npm start
```

<img src="images/guide/start.png" width="720" alt="A terminal with the four lines. After npm install it says: added 13 packages. After npm start it says: Downloading Electron binary.">

**The first start takes about a minute.** Nod downloads about 160 MB, only this once, and all you see is `Downloading Electron binary...`. Then Nod's window opens by itself.

**Leave the terminal open.** On a Mac, Nod can close with it.

**To start Nod again later,** open a terminal and type:

```sh
cd nod
npm start
```

<details>
<summary><b>Windows says that running scripts is disabled</b></summary>
<br>
That comes from PowerShell. Close it, open the Command Prompt instead (Windows key, type <code>cmd</code>, press Enter), and paste the lines there.
</details>

## 2. Connect Claude Code

In Nod's window, click these three buttons, and you're connected: **Connect** next to Claude Code, then **Connect** again, then **OK**.

<img src="images/guide/connect.png" width="720" alt="Three windows. Button 1 is Connect next to Claude Code in the window Welcome to Nod, button 2 is Connect, button 3 is OK.">

Nod adds its own entries to Claude Code's settings file and makes a backup first. Everything else in there stays as it is.

Nod's window now says **Connected** next to Claude Code. You can close it. Nod keeps running next to the clock.

**Closed it too early?** Click Nod's icon next to the clock, then **Connect Claude Code**.

<details>
<summary><b>I use Codex</b></summary>
<br>

1. Click **Connect** next to Codex instead, or as well.
2. Codex doesn't run anything new until you've approved it. In the Codex app, open **Settings → Hooks** and approve Nod's hooks. In the terminal version, type `/hooks`.
3. In the Codex app, choose **Approve for me** in the chat's permissions. With **Full access** Codex never asks, and with **Ask for approval** it blocks commands instead of asking.

</details>

## 3. Restart Claude Code

Chats that were already open don't know Nod yet.

1. Type `/exit`. That closes the old chat.
2. Type `claude`. The new chat knows Nod.
3. Look at the bottom left. It should say **manual mode**.

<img src="images/guide/restart.png" width="720" alt="Two terminals. In the old chat, 1 marks /exit. In the new chat, 2 marks claude and 3 marks the words manual mode on at the bottom.">

In VS Code or the Claude app, just start a new chat.

### It says auto mode?

In auto mode Claude decides most things by itself and hardly ever asks. Then hardly any cards come up. You can do two things:

- **See everything:** press `Shift + Tab` until it says **manual mode**.
- **See only what's important:** stay in auto mode, and tell Nod what it should always ask you about. That's what [the rules](#three-good-rules-for-the-start) are for. They work in every mode.

<img src="images/guide/modes.png" width="720" alt="The line at the bottom of Claude Code, once with auto mode on and once with manual mode on. The keys are Shift and Tab.">

## 4. Try the demo

1. Click Nod's icon next to the clock.
2. Click **Show a demo**.
3. Try a button on the sample card. No command will run.

<img src="images/guide/demo.png" width="720" alt="Number 1 is Nod's icon next to the clock, number 2 is Show a demo in its menu, number 3 is the test card.">

**No icon?** On Windows, look behind the little arrow next to the clock. On a Mac it's at the top of the screen. On Linux with GNOME you need the AppIndicator extension.

## 5. Answer from any window

Give Claude a task and switch windows. When a card appears, check the project and the exact command.

<img src="images/guide/cards.png" width="720" alt="Two cards. The left one asks to run npm test. The right one asks to run git push --force, has a red warning, and its button says Allow anyway.">

| | Windows and Linux | Mac |
|---|---|---|
| **Yes** | `Ctrl + Alt + Y` | `Cmd + Option + Y` |
| **No** | `Ctrl + Alt + N` | `Cmd + Option + N` |

Choose **Allow once** for this request or **Deny** to refuse it. If you see **Allow anyway**, read the warning first. A force push can overwrite shared work.

To suggest a different approach, click **Note**, write your suggestion and choose **Deny with note**.

<img src="images/guide/note.png" width="480" alt="A card with a text field that says: Use pnpm, not npm. The button says Deny with note.">

**Always allow** saves a rule for future requests. Check what it covers first.

**Away from your desk?** After 10 minutes, unanswered requests go back to Claude. A timeout never approves a request.

<details>
<summary><b>Ctrl + Alt + Y types a letter instead</b></summary>
<br>

On many European keyboards, `Ctrl + Alt` is the same as `AltGr`. Click Nod's icon, then **Settings → General → Show settings file**, and open `config.json`. Change `allowKey` and `denyKey`, for example to `CommandOrControl+Shift+F9` and `CommandOrControl+Shift+F10`. Choose **Quit Nod**, then start Nod again.

</details>

## Three good rules for the start

Click Nod's icon, then **History & rules…**, then **Rules**. Choose the type, the kind and the pattern, and click **Add rule**.

| Type | Kind | Pattern | What it does |
|---|---|---|---|
| Always ask | Commands | `git push*` | Every push comes to you first |
| Never allow | File changes | `.env*` | Claude can't change the files with your keys and passwords |
| Never allow | Commands | `npm publish*` | Nothing gets published by accident |

<img src="images/guide/rules.png" width="640" alt="The Rules page: a form with Never allow, Always ask and Always allow, and below it the list of rules.">

The `*` stands for any text. The rules hold in every mode, also in auto mode, and "never" and "always ask" even hold when Nod is closed.

> [!IMPORTANT]
> Rules are a guard, not a wall. They check what Claude says it's going to do. What a script does once it's running, they can't see.

## Start Nod with your computer

So you don't have to type `npm start` every time, build the installer once:

```sh
cd nod
npm run dist
```

Choose **Quit Nod** from the tray, open the installer in `dist` and start Nod. On Windows and Mac, choose **Settings → General → Open at login**.

The installer isn't signed, so your computer asks once whether you trust it:

- **Windows:** **More info**, then **Run anyway**.
- **Mac:** **System Settings → Privacy & Security**, then **Open Anyway**.
- **Linux:** make the AppImage executable first, with `chmod +x`.

## No card? Five things to check

Choose **Show a demo**. If cards appear, check steps 2 to 4. If the menu item is grey, check step 5 and the status at the top of the menu.

1. **Is Nod running?** No icon next to the clock, also not behind the little arrow? Open a terminal and type `cd nod`, then `npm start`.
2. **Is it connected?** Click the icon. It has to say **Claude Code: connected**. If it says **Connect** or **reconnect**, click that.
3. **Did you restart Claude Code after that?** Type `/exit`, then `claude`. Old chats don't know Nod.
4. **Does it say manual mode?** In auto mode Claude hardly ever asks. Press `Shift + Tab` until it says **manual mode**.
5. **Are cards paused or agents stopped?** Check the tray menu. Choose **Resume cards** to see prompts again. Only choose **Let agents work again** when you want to lift the stop.

With Codex, there's one more: approve Nod's hooks once in Codex, and choose **Approve for me** (see [step 2](#2-connect-claude-code)).

### Pause cards, stop agents or quit?

**Pause cards** hides the cards. Agents can keep working and ask you directly. Choose **Resume cards** to see new requests.

**Stop everything** blocks new actions from connected agents, even after you quit Nod. It cannot cancel a command already running. When ready, choose **Let agents work again** and tell each agent to continue.

**Quit Nod** closes the app and returns pending requests without approving them. Your blocking rules still apply.

**Still nothing?** Write me on Instagram, [@abdullah.builds.in.ai](https://www.instagram.com/abdullah.builds.in.ai/), and send a screenshot along.

## Update or remove Nod

**Update**. Choose **Quit Nod** from the tray. Then run these commands.

```sh
cd nod
git pull
npm install
npm start
```

If the menu says **reconnect** next to Claude Code or Codex, click it.

**Remove:**

1. Click Nod's icon and untick Claude Code and Codex. Do this first. Otherwise Claude Code still looks for Nod's files and blocks everything.
2. Choose **Quit Nod** and close all open chats.
3. Delete the folder `nod`, and the folder `.nod` in your user folder. Your rules and the history are in there.

---

Everything else, like stopping all agents at once, the history and how Nod works inside, is on the [project page](../README.md).

# Security policy

Nod answers permission prompts for AI coding agents, so security bugs here can matter a lot.

## Reporting a vulnerability

Please report it privately on GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Don't open a public issue.

It helps to include:

- what an attacker could do, and what they'd need first
- steps to reproduce
- your operating system, and your Nod, Claude Code, and Codex versions

Nod is a personal project, so replies are best effort, but security reports come before anything else.

## In scope

- Anything that lets someone or something other than the person at the keyboard approve a request or answer a question: a web page, another user account on the machine, or a crafted agent payload.
- Getting around the token, `Origin`, or `Host` checks.
- Script or HTML injection in the card through text an agent sends.
- Ways to make Nod hang an agent, or approve when it should fall back to the agent's own prompt.
- Ways around the rules: an allow rule that approves a request Nod flags, a chained command, or a request it only partly matches; or a request that slips past a never-allow or always-ask rule, or runs while everything is stopped. The README lists [what rules can't see](README.md#what-rules-cant-see) by design.
- Secrets that reach the history file unmasked, or history edits that the tamper check misses.
- **Open chat** on a finished card opening anything other than that chat.
- Setup damaging or losing an agent's settings.

## Out of scope

- Malware already running as your user account. It can change agent settings directly, with or without Nod.
- Approving something risky after reading the card. That's the person's call, though better warnings are welcome as regular issues.

## Supported versions

Security fixes go into the latest release.

## How Nod is hardened

See the security model in [docs/DESIGN.md](docs/DESIGN.md#security-model).

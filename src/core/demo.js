'use strict';

// Realistic sample requests, shaped exactly like real hook payloads. Used by "Show a demo"
// in the tray, `npm run demo`, the screenshot script and the tests. They go through the real
// server and pipeline, so a demo looks and behaves exactly like the real thing.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** How the ids of made-up chats start, so that nothing tries to open one. */
const DEMO_CHAT = '00000000-de30-4000-8000-';

function project(platform = process.platform) {
  return platform === 'win32' ? 'C:\\Users\\dev\\code\\acme-web' : '/Users/dev/code/acme-web';
}

function join(base, rel, platform = process.platform) {
  return platform === 'win32' ? `${base}\\${rel.replace(/\//g, '\\')}` : `${base}/${rel}`;
}

function demoPayloads(platform = process.platform) {
  const cwd = project(platform);
  const common = {
    session_id: '7f3c2a91-4be0-4d2e-9c11-5a8e0b6f2d10',
    transcript_path: join(cwd, '.claude/transcript.jsonl', platform),
    cwd,
    permission_mode: 'default',
    hook_event_name: 'PermissionRequest',
  };
  const codexCommon = {
    session_id: '019a4c7e-2f1b-7d30-b8e4-6c0d9a215f77',
    turn_id: 'turn_4',
    transcript_path: null,
    cwd,
    hook_event_name: 'PermissionRequest',
    model: 'gpt-5.5-codex',
    permission_mode: 'default',
  };

  return [
    {
      name: 'claude-bash',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'Bash',
        tool_input: {
          command: 'npm install zod @tanstack/react-query',
          description: 'Install schema validation and data fetching libraries',
        },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: 'npm install:*' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
      },
    },
    {
      name: 'claude-question',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'AskUserQuestion',
        tool_input: {
          questions: [
            {
              question: 'How should people sign in to the admin area?',
              header: 'Sign-in',
              multiSelect: false,
              options: [
                { label: 'GitHub (Recommended)', description: 'Your team already has accounts, so there is nothing new to remember' },
                { label: 'Email link', description: 'No passwords, and it works for people outside the team' },
                { label: 'Passkeys', description: 'The safest option, but everyone has to set one up first' },
              ],
            },
          ],
        },
      },
    },
    {
      name: 'claude-questions',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'AskUserQuestion',
        tool_input: {
          questions: [
            {
              question: 'Which layout should the new checkout have?',
              header: 'Layout',
              multiSelect: false,
              options: [
                { label: 'One page (Recommended)', description: 'Everything at a glance, and the least to build' },
                { label: 'Three steps', description: 'Address, payment and review on their own pages' },
                { label: 'Pop-up', description: 'Opens over the cart, so nobody leaves the page' },
              ],
            },
            {
              question: 'Which ways to pay should it offer?',
              header: 'Payment',
              multiSelect: true,
              options: [
                { label: 'Cards', description: 'Already set up in your Stripe account' },
                { label: 'Apple Pay', description: 'One tap on iPhones and Macs' },
                { label: 'PayPal', description: 'Needs a business account' },
              ],
            },
            {
              question: 'Who should see it first?',
              header: 'Rollout',
              multiSelect: false,
              options: [
                { label: 'Only the team', description: 'Behind a flag until you turn it on' },
                { label: '10% of visitors', description: 'Compare it with the old checkout for a week' },
                { label: 'Everyone', description: 'Replace the old checkout right away' },
              ],
            },
          ],
        },
      },
    },
    {
      name: 'claude-edit',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'Edit',
        tool_input: {
          file_path: join(cwd, 'src/auth/session.ts', platform),
          old_string: [
            'export async function getSession(req: Request) {',
            '  const token = req.headers.get("authorization");',
            '  if (!token) return null;',
            '  return verify(token);',
            '}',
          ].join('\n'),
          new_string: [
            'export async function getSession(req: Request) {',
            '  const header = req.headers.get("authorization") ?? "";',
            '  const token = header.replace(/^Bearer\\s+/i, "");',
            '  if (!token) return null;',
            '  return verify(token, { clockTolerance: 30 });',
            '}',
          ].join('\n'),
          replace_all: false,
        },
        permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      },
    },
    {
      name: 'codex-push',
      agent: 'codex',
      payload: {
        ...codexCommon,
        tool_name: 'Bash',
        tool_input: {
          command: 'git push --force origin main',
          description: 'Push the rebased branch to GitHub',
        },
      },
    },
    {
      name: 'codex-patch',
      agent: 'codex',
      payload: {
        ...codexCommon,
        tool_name: 'apply_patch',
        tool_input: {
          command: [
            '*** Begin Patch',
            '*** Update File: src/components/Checkout.tsx',
            '@@ export function Checkout({ cart }: Props) {',
            '-  const total = cart.items.reduce((sum, i) => sum + i.price, 0);',
            '+  const total = cart.items.reduce((sum, i) => sum + i.price * i.quantity, 0);',
            '+  const shipping = total > 50 ? 0 : 4.99;',
            '   return (',
            '     <Summary',
            '-      total={total}',
            '+      total={total + shipping}',
            '+      shipping={shipping}',
            '     />',
            '*** Add File: src/components/Checkout.test.tsx',
            '+import { render } from "@testing-library/react";',
            '+import { Checkout } from "./Checkout";',
            '*** End Patch',
          ].join('\n'),
        },
      },
    },
    {
      name: 'claude-web',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'WebFetch',
        tool_input: {
          url: 'https://docs.stripe.com/api/payment_intents/create',
          prompt: 'Find the required parameters for creating a PaymentIntent',
        },
        permission_suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'WebFetch', ruleContent: 'domain:docs.stripe.com' }],
            behavior: 'allow',
            destination: 'localSettings',
          },
        ],
      },
    },
    {
      name: 'claude-mcp',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'mcp__github__create_pull_request',
        tool_input: {
          owner: 'acme',
          repo: 'acme-web',
          title: 'Fix checkout total with quantities',
          head: 'fix/checkout-total',
          base: 'main',
          draft: true,
        },
      },
    },
    {
      name: 'claude-write',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'Write',
        tool_input: {
          file_path: join(cwd, '.github/workflows/deploy.yml', platform),
          content: [
            'name: Deploy',
            'on:',
            '  push:',
            '    branches: [main]',
            'jobs:',
            '  deploy:',
            '    runs-on: ubuntu-latest',
            '    steps:',
            '      - uses: actions/checkout@v5',
            '      - run: npm ci && npm run build',
            '      - run: npx vercel deploy --prod --token=${{ secrets.VERCEL_TOKEN }}',
          ].join('\n'),
        },
      },
    },
    {
      name: 'claude-powershell',
      agent: 'claude',
      payload: {
        ...common,
        tool_name: 'PowerShell',
        tool_input: {
          command: 'Remove-Item -Recurse -Force .\\node_modules, .\\.next',
          description: 'Clear installed packages and the build cache',
        },
      },
    },
  ];
}

/**
 * A chat that has just finished. How long it took and what it changed is in its transcript, so
 * this writes a small one to `dir`.
 */
function demoFinish({ dir, platform = process.platform, minutes = 12, now = Date.now(), ...more }) {
  const cwd = project(platform);
  const transcript = path.join(dir, 'nod-demo.jsonl');
  const sessionId = DEMO_CHAT + crypto.randomBytes(6).toString('hex');
  const at = (part) => new Date(now - minutes * 60000 * (1 - part)).toISOString();
  const chat = { sessionId, entrypoint: 'claude-desktop', cwd };
  const edit = (file, type, part) => {
    const id = `toolu_${part}`;
    const call = { type: 'tool_use', id, name: 'Write', input: { file_path: join(cwd, file, platform) } };
    return [
      { ...chat, type: 'assistant', timestamp: at(part), message: { role: 'assistant', content: [call] } },
      {
        ...chat,
        type: 'user',
        timestamp: at(part),
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Done' }] },
        toolUseResult: { type },
      },
    ];
  };
  const entries = [
    { type: 'custom-title', customTitle: 'New checkout page', sessionId },
    {
      ...chat,
      type: 'user',
      timestamp: at(0),
      origin: { kind: 'human' },
      message: { role: 'user', content: 'Put the checkout on one page, and add Apple Pay.' },
    },
    edit('src/checkout/address.tsx', 'update', 0.1),
    edit('src/checkout/review.tsx', 'update', 0.2),
    edit('src/lib/stripe.ts', 'update', 0.3),
    edit('tests/checkout.test.ts', 'create', 0.4),
    edit('src/checkout/payment.tsx', 'update', 0.5),
    edit('src/checkout/page.tsx', 'update', 0.6),
    edit('tests/checkout.test.ts', 'update', 0.7),
    edit('src/checkout/page.tsx', 'update', 0.8),
  ];
  fs.writeFileSync(transcript, entries.flat().map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  return {
    name: 'claude-finished',
    agent: 'claude',
    route: 'finished',
    payload: {
      session_id: sessionId,
      transcript_path: transcript,
      cwd,
      permission_mode: 'default',
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message:
        'The checkout now fits on **one page**, and all 48 tests pass. Cards and Apple Pay work. PayPal still needs your business account.\n\n## What changed\n\n- …',
      background_tasks: [],
      ...more,
    },
  };
}

const isDemo = (link) => link.includes(DEMO_CHAT);

module.exports = { demoPayloads, demoFinish, isDemo, project };

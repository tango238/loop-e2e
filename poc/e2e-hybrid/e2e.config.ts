import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';
import { claudeCode } from '@e2e-dev/acp';

// Model: the existing Claude Code login (no API key / no extra paid service), via ACP.
export default {
  projectId: 'loop-e2e-hybrid-poc',
  targets: [{ engine: web(), app: { url: process.env.APP_URL ?? 'http://localhost:3000' } }],
  agents: { default: { executor: claudeCode({ model: 'sonnet' }) } },
  tests: ['tests/**/*.e2e.ts'],
  cache: { mode: 'read-write', dir: '.e2e/cache' },
  workers: 1,
  retries: 0,
} satisfies E2EConfig;

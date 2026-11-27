import { spawnSync } from 'node:child_process';

const env = {
  ...process.env,
  FDLIB_CONFIG: process.env.FDLIB_CONFIG || 'test/fixtures/config.json',
};

const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});

process.exit(result.status ?? 1);

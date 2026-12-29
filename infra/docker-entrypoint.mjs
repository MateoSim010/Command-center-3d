// Entry point of the self-hosting image (Phase 6 · M39, TDR 0045).
//   serve                    start the Command Center (the default)
//   migrate                  apply pending database migrations (make a backup first)
//   backup create|verify|restore <file>
import { spawn } from 'node:child_process';

const [command = 'serve', ...rest] = process.argv.slice(2);
// Each runs from its own package, where tsx is installed.
const node = ([cwd, script], args = []) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
      cwd,
      stdio: 'inherit',
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
    child.on('exit', (code) => resolve(code ?? 1));
  });

const scripts = {
  serve: ['apps/server', 'src/index.ts'],
  migrate: ['packages/db', 'src/migrate.ts'],
  backup: ['apps/server', 'src/backup-cli.ts'],
};
if (!(command in scripts)) {
  console.error(`Unknown command "${command}". Use: serve | migrate | backup …`);
  process.exit(1);
}
process.exit(await node(scripts[command], rest));

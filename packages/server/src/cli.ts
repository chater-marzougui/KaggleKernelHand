import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { BrowserLink } from './browserLink';
import { runKaggleCli } from './cliRunner';
import { createSecret, loadSecret } from './config';
import { diagnose } from './doctor';
import { Official } from './official';
import { VERSION, createServer } from './tools';

const HELP = `KaggleKernelHand ${VERSION}
Lets an AI agent work in your Kaggle notebooks. Unofficial.

In the KaggleKernelHand folder:

  npm run pair               Show the key that pairs the Chrome extension.
  npm run pair -- --new      Replace the key.
  npm run doctor             Check the setup and say what to fix.

Without a command, this starts the MCP server. Your agent does that.`;

async function doctor(): Promise<void> {
  const secret = loadSecret();
  console.log('Checking the setup. This takes up to 35 seconds.\n');
  const findings = await diagnose({
    nodeVersion: process.versions.node,
    paired: secret !== null,
    quota: () => new Official().call('get_accelerator_quota'),
    cliVersion: () =>
      runKaggleCli(['--version']).then(
        (v) => v.split('\n').at(-1)!.trim(),
        () => null,
      ),
    chrome: async () => {
      const link = new BrowserLink(secret!);
      try {
        await link.start();
        return await link.waitForExtension(33_000);
      } finally {
        await link.close();
      }
    },
  });
  for (const f of findings) {
    console.log(`${f.ok ? 'ok     ' : 'PROBLEM'}  ${f.name}: ${f.detail}`);
    if (f.fix) console.log(`         ${f.fix}`);
  }
  const problems = findings.filter((f) => !f.ok).length;
  console.log(problems ? `\n${problems} to fix.` : '\nEverything is ready.');
  process.exitCode = problems ? 1 : 0;
}

async function main(): Promise<void> {
  const [command, option] = process.argv.slice(2);

  if (command === 'pair') {
    const secret = (option === '--new' ? null : loadSecret()) ?? createSecret();
    console.log(
      `Paste this key into the KaggleKernelHand extension in Chrome:\n\n${secret}\n\nKeep it private: it lets programs on this computer use your notebooks.` +
        (option === '--new' ? '\nRestart your agent so it uses the new key.' : ''),
    );
    return;
  }
  if (command === 'doctor') return doctor();
  if (command === '--version' || command === '-v') return console.log(VERSION);
  if (command === '--help' || command === '-h' || command === 'help') return console.log(HELP);
  if (command) {
    console.error(`Unknown command "${command}".\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }

  // Standard output carries the MCP protocol, so messages go to stderr.
  const link = new BrowserLink(loadSecret() ?? createSecret());
  const port = await link.start();
  console.error(`KaggleKernelHand is waiting for Chrome on port ${port}.`);
  const stop = () => void link.close().finally(() => process.exit(0));
  process.stdin.on('end', stop);
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await createServer(link).connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

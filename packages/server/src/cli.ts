import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { BrowserLink } from './browserLink';
import { createSecret, loadSecret } from './config';
import { createServer } from './tools';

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
  if (command) {
    console.error('Usage: kagglekernelhand [pair [--new]]');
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

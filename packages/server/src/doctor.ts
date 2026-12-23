export interface Setup {
  nodeVersion: string;
  paired: boolean;
  quota(): Promise<unknown>;
  cliVersion(): Promise<string | null>;
  chrome(): Promise<boolean>;
}

export interface Finding {
  name: string;
  ok: boolean;
  detail: string;
  fix?: string;
}

/** Checks each part of the setup, and says how to fix what is missing. */
export async function diagnose(setup: Setup): Promise<Finding[]> {
  const result = (name: string, ok: boolean, detail: string, fix: string): Finding =>
    ok ? { name, ok, detail } : { name, ok, detail, fix };
  const [token, cli, chrome] = await Promise.all([
    setup.quota().then(
      () => null,
      (e: Error) => e.message,
    ),
    setup.cliVersion(),
    setup.paired ? setup.chrome() : Promise.resolve(true),
  ]);
  return [
    result(
      'Node',
      Number(setup.nodeVersion.split('.')[0]) >= 22,
      `version ${setup.nodeVersion}`,
      'Install version 22 or newer from https://nodejs.org',
    ),
    result(
      'Pairing key',
      setup.paired,
      setup.paired ? 'created' : 'not created yet',
      'Run `kagglekernelhand pair` and paste the key into the extension.',
    ),
    result(
      'Chrome extension',
      chrome,
      !setup.paired ? 'checked after pairing' : chrome ? 'connected' : 'did not connect',
      'Open Chrome and click the extension. It must show as paired, not stopped, and use the key from `kagglekernelhand pair`.',
    ),
    result(
      'Kaggle API token',
      token === null,
      token ?? 'accepted by Kaggle',
      'Create one at https://www.kaggle.com/settings/api and save it in ~/.kaggle/access_token',
    ),
    result(
      'Kaggle CLI',
      cli !== null,
      cli ?? 'not installed',
      'Run `pip install kaggle`. It is needed only to upload datasets and submit to competitions.',
    ),
  ];
}

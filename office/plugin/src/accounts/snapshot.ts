import type { Command, Result } from './commands';
import { mapTerminalAccounts, parseAccounts, parseTerminals } from './index';

export interface AccountSources {
  run: (command: Command) => Promise<Result<string>>;
  readPaneAccounts: () => Promise<string>;
  now: () => number;
}

/** All I/O is injected. Partial failures preserve usable results and expose only safe error codes. */
export async function readAccountSnapshot(
  sources: AccountSources,
  nicknames: Readonly<Record<string, string>> = {},
) {
  const errors: { source: Command | 'paneAccounts'; error: string }[] = [];
  const commandText = async (source: Command) => {
    try {
      const result = await sources.run(source);
      if (result.ok) return result.value;
      errors.push({ source, error: result.error });
    } catch {
      errors.push({ source, error: 'exec-failed' });
    }
    return '';
  };
  const paneText = async () => {
    try {
      return await sources.readPaneAccounts();
    } catch {
      errors.push({ source: 'paneAccounts', error: 'read-failed' });
      return '';
    }
  };
  const [accountText, terminalText, panes] = await Promise.all([
    commandText('accounts'),
    commandText('terminals'),
    paneText(),
  ]);
  const accounts = parseAccounts(accountText, nicknames);
  return {
    accounts,
    terminalAccounts: mapTerminalAccounts(parseTerminals(terminalText), panes, accounts),
    errors,
  };
}

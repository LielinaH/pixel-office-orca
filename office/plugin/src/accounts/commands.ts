import { execFile as nodeExecFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Windows: Orca keeps APPDATA out of a plugin worker's environment, and the orca CLI needs it to find the running
// Orca. PATH may also lack Orca's bin folder. Approach from Pixel Base (MIT), src/worker.ts.
export function workerAppData(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.APPDATA) return env.APPDATA;
  if (process.platform !== 'win32') return undefined;
  if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, '..', 'Roaming');
  if (env.USERPROFILE) return join(env.USERPROFILE, 'AppData', 'Roaming');
  return undefined;
}

export function orcaCliPath(env: NodeJS.ProcessEnv = process.env): string {
  const win = process.platform === 'win32';
  const exe = win ? 'orca.exe' : 'orca';
  const here = dirname(process.execPath);
  const guesses = [join(here, 'resources', 'bin', exe), join(here, '..', 'Resources', 'bin', exe)];
  if (win && env.LOCALAPPDATA) {
    guesses.push(join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', exe));
  }
  return guesses.find((candidate) => existsSync(candidate)) ?? exe;
}

function cliEnv(): NodeJS.ProcessEnv {
  const appData = workerAppData();
  return appData ? { ...process.env, APPDATA: appData } : { ...process.env };
}

export const COMMAND_TIMEOUT_MS = 8_000;
export const COMMAND_MAX_BYTES = 1024 * 1024;
const commands = {
  accounts: ['account', 'list', '--json'],
  terminals: ['terminal', 'list', '--json'],
} as const;
export type Command = keyof typeof commands;
export type CommandError = 'timeout' | 'output-limit' | 'exec-failed';
export type Result<T> = { ok: true; value: T } | { ok: false; error: CommandError };
export type ExecFile = (
  file: string,
  args: string[],
  options: {
    shell: false;
    timeout: number;
    killSignal: 'SIGKILL';
    maxBuffer: number;
    encoding: 'utf8';
    windowsHide: true;
    env: NodeJS.ProcessEnv;
  },
  callback: (
    error: (Error & { code?: string | number; killed?: boolean }) | null,
    stdout: string,
    stderr: string,
  ) => void,
) => unknown;

/** The worker may supply execFile; the command and arguments cannot be supplied by panel messages. */
export function createCommandRunner(execFile: ExecFile = nodeExecFile) {
  return (command: Command): Promise<Result<string>> =>
    new Promise((resolve) => {
      const fail = (error: unknown): Result<string> => {
        const detail = error as { code?: unknown; killed?: unknown } | null;
        return {
          ok: false,
          error:
            detail?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
              ? 'output-limit'
              : detail?.code === 'ETIMEDOUT' || detail?.killed === true
                ? 'timeout'
                : 'exec-failed',
        };
      };
      try {
        execFile(
          orcaCliPath(),
          [...commands[command]],
          {
            shell: false,
            timeout: COMMAND_TIMEOUT_MS,
            killSignal: 'SIGKILL',
            maxBuffer: COMMAND_MAX_BYTES,
            encoding: 'utf8',
            windowsHide: true,
            env: cliEnv(),
          },
          (error, stdout, stderr) => {
            if (error) resolve(fail(error));
            else if (
              Buffer.byteLength(stdout) > COMMAND_MAX_BYTES ||
              Buffer.byteLength(stderr) > COMMAND_MAX_BYTES
            ) {
              resolve({ ok: false, error: 'output-limit' });
            } else resolve({ ok: true, value: stdout });
          },
        );
      } catch (error) {
        resolve(fail(error));
      }
    });
}

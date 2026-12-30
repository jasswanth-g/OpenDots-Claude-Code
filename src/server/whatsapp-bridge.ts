import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import type { BridgeInfo } from '../shared/whatsapp-types.js';

// Builds and runs the WhatsApp bridge (whatsapp-bridge/ in this repo) so the
// owner can start and stop it from the WhatsApp screen. Only the process this
// class started is ever stopped: a bridge someone launched by hand is left
// alone and shown as running outside OpenDots.

const LOG_LINES = 20;
const BUILD_TIMEOUT_MS = 5 * 60_000;

export const whatsappStoreDir = (env: NodeJS.ProcessEnv, database: string) =>
  resolve(
    env.WHATSAPP_STORE_DIR ||
      join(
        database === ':memory:' ? 'data' : dirname(database),
        'whatsapp',
        'store',
      ),
  );

// Go is not always on the PATH of a background job, so look in the usual homes.
const findGo = (env: NodeJS.ProcessEnv) => {
  const dirs = [
    ...(env.PATH ?? '').split(delimiter),
    '/usr/local/go/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  const explicit = env.WHATSAPP_GO_PATH;
  if (explicit) return explicit;
  return dirs.map((dir) => join(dir, 'go')).find((file) => existsSync(file));
};

export class WhatsAppBridge {
  private child?: ChildProcess;
  private phase: BridgeInfo['phase'] = 'stopped';
  private error?: string;
  private log: string[] = [];

  constructor(
    private options: {
      sourceDir: string;
      dataDir: string;
      storeDir: string;
      env?: NodeJS.ProcessEnv;
    },
  ) {}

  info(): BridgeInfo {
    return {
      phase: this.phase,
      error: this.error,
      log: this.log.slice(-8),
    };
  }

  private remember(chunk: Buffer) {
    // Output can include the pairing QR drawn as text; keep only plain lines.
    for (const line of chunk.toString().split('\n')) {
      const text = line.trim();
      if (text && /^[\x20-\x7e]+$/.test(text) && !/[█▀▄]/.test(text))
        this.log.push(text.slice(0, 200));
    }
    this.log = this.log.slice(-LOG_LINES);
  }

  async start() {
    if (this.phase === 'building' || this.child) return;
    const env = this.options.env ?? process.env;
    this.error = undefined;
    this.log = [];
    const go = findGo(env);
    if (!go) {
      this.phase = 'failed';
      this.error =
        'Go is not installed, so the bridge cannot be built. Install it from go.dev/dl, then press Start again.';
      return;
    }
    const binary = join(this.options.dataDir, 'whatsapp-bridge');
    mkdirSync(this.options.dataDir, { recursive: true });
    mkdirSync(this.options.storeDir, { recursive: true });
    this.phase = 'building';
    try {
      await new Promise<void>((done, fail) =>
        execFile(
          go,
          ['build', '-o', binary, '.'],
          { cwd: this.options.sourceDir, timeout: BUILD_TIMEOUT_MS, env },
          (error, _out, stderr) => {
            if (!error) return done();
            this.remember(Buffer.from(stderr));
            fail(error);
          },
        ),
      );
    } catch {
      this.phase = 'failed';
      this.error = 'Building the bridge failed. See the last lines below.';
      return;
    }
    const child = spawn(binary, [], {
      cwd: this.options.dataDir,
      env: { ...env, WHATSAPP_STORE_DIR: this.options.storeDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    this.phase = 'running';
    child.stdout.on('data', (chunk: Buffer) => this.remember(chunk));
    child.stderr.on('data', (chunk: Buffer) => this.remember(chunk));
    child.on('error', (cause) => {
      this.child = undefined;
      this.phase = 'failed';
      this.error = `Could not start the bridge: ${cause.message}`;
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = undefined;
      if (this.phase === 'stopping' || signal === 'SIGTERM') {
        this.phase = 'stopped';
      } else {
        this.phase = 'failed';
        this.error = `The bridge stopped (exit ${code ?? signal}). See the last lines below.`;
      }
    });
  }

  stop() {
    if (!this.child) return;
    this.phase = 'stopping';
    this.child.kill('SIGTERM');
  }
}

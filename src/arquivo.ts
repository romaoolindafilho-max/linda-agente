import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

// Credenciais ficam em arquivos só do dono do processo (0600), trocados por inteiro: nunca pela metade.
export class Vault {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }
  private path(name: string) { return join(this.dir, `${name}.json`); }
  read<T>(name: string): T | null {
    try { return JSON.parse(readFileSync(this.path(name), 'utf8')) as T; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error(`O arquivo ${name}.json não pôde ser lido.`);
    }
  }
  write(name: string, value: unknown) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temp = join(this.dir, `.${name}.${randomBytes(6).toString('hex')}`);
    try { writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); chmodSync(temp, 0o600); renameSync(temp, this.path(name)); } catch (error) { rmSync(temp, { force: true }); throw error; }
  }
  remove(name: string) { rmSync(this.path(name), { force: true }); }
  // Trava entre processos (o servidor e um comando rodando juntos). Uma trava esquecida vale por um minuto.
  async exclusive<T>(name: string, work: () => Promise<T>): Promise<T> {
    const lock = join(this.dir, `.${name}.trava`), start = Date.now();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    for (;;) {
      try { mkdirSync(lock); break; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        try { if (Date.now() - statSync(lock).mtimeMs > 60_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
        if (Date.now() - start > 45_000) throw new Error('Outra renovação está em andamento.');
        await sleep(200);
      }
    }
    try { return await work(); } finally { rmSync(lock, { recursive: true, force: true }); }
  }
}

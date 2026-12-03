// CLI das contas do painel administrativo. Uso (na raiz do monorepo):
//   bun run platform-admin create --name "Nome" --email a@b.c      # pede a senha sem eco
//   bun run platform-admin list
//   bun run platform-admin set-password --email a@b.c
//   bun run platform-admin deactivate|reactivate --email a@b.c
// A senha nunca vem de argumento nem de variável de ambiente, e não tem valor padrão.
import readline from 'node:readline';
import { closeDatabase } from '@clinicare/db';
import { createPlatformAdmin, listPlatformAdmins, setPlatformAdminActive, setPlatformAdminPassword } from './accounts';

const HELP = `Comandos:
  create --name "Nome" --email a@b.c
  list
  set-password --email a@b.c
  deactivate --email a@b.c
  reactivate --email a@b.c
A senha é pedida no terminal sem eco (ou lida de stdin: duas linhas iguais); não é aceita como argumento.`;

export function parseOptions(args: string[]) {
  const options: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith('--')) throw new Error(`Argumento inesperado: ${arg}`);
    const value = args[index + 1];
    if (arg === '--password') throw new Error('A senha não é aceita como argumento: ela é pedida no terminal ou lida de stdin.');
    if (value === undefined || value.startsWith('--')) throw new Error(`Informe um valor para ${arg}.`);
    options[arg.slice(2)] = value;
    index += 1;
  }
  return options;
}

async function promptPassword() {
  if (process.stdin.isTTY !== true) {
    const [first = '', second = ''] = (await Bun.stdin.text()).split(/\r?\n/);
    if (!first) throw new Error('Senha é obrigatória.');
    if (first !== second) throw new Error('As senhas não conferem.');
    return first;
  }
  const ask = (label: string) => new Promise<string>((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (text: string) => void };
    process.stdout.write(label);
    output._writeToOutput = () => {};
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
  const first = await ask('Senha: ');
  if (first !== await ask('Confirme a senha: ')) throw new Error('As senhas não conferem.');
  return first;
}

const required = (options: Record<string, string>, name: string) => {
  const value = options[name];
  if (!value) throw new Error(`Informe --${name}.`);
  return value;
};

export async function runManage(argv: string[]) {
  const [action, ...rest] = argv;
  const options = parseOptions(rest);
  if (action === 'create') {
    const name = required(options, 'name'), email = required(options, 'email');
    return createPlatformAdmin({ name, email, password: await promptPassword() });
  }
  if (action === 'list') {
    const rows = await listPlatformAdmins();
    for (const row of rows) console.log(`${row.active ? 'ativo  ' : 'inativo'} ${row.email}  ${row.name}`);
    return { count: rows.length };
  }
  if (action === 'set-password') {
    const email = required(options, 'email');
    return setPlatformAdminPassword(email, await promptPassword());
  }
  if (action === 'deactivate' || action === 'reactivate') return setPlatformAdminActive(required(options, 'email'), action === 'reactivate');
  throw new Error(`Comando inválido: ${action ?? '(vazio)'}.\n${HELP}`);
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await runManage(Bun.argv.slice(2))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}

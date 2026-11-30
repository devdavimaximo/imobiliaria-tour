#!/usr/bin/env node
/**
 * npm run lote -- --nome=m10 [--esperar=<pid>]
 *
 * Lote noturno de panoramas: uma sequência de `npm run panos` e `npm run tiles`, com os frames-capa primeiro.
 * Retomada: cada passo pula o que já existe (panos: arquivo final; tiles: tiles.json mais novo que a fonte), então se o
 * lote parar no meio basta rodar O MESMO comando de novo. Cada passo do panos já tenta de novo até 3× se o Blender cair.
 * --esperar=<pid>: espera outro processo (ex.: o lote anterior) terminar antes de começar, para não dividir a CPU.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? 'true'];
}));

const panos = (...a) => ['tools/blender/panos.mjs', '--modo=final', ...a];
const tiles = (...a) => ['tools/panos/tiles.mjs', ...a];
const LOTES = {
  // M-10: noite do 3Q (living e sacada × 3 faixas) + 2Q completo (dia). F6 e F7 primeiro, já em tiles.
  m10: [
    panos('--tipologia=3q', '--hora=noite', '--faixa=media', '--no=living'), // F6
    panos('--tipologia=2q', '--faixa=media', '--no=suite'), // F7
    tiles('--set=3q', '--only=living'),
    tiles('--set=2q'),
    panos('--tipologia=3q', '--hora=noite', '--all'),
    panos('--tipologia=2q', '--all'),
    tiles('--set=3q'),
    tiles('--set=2q'),
  ],
  // M-11: áreas comuns. F8 (rooftop no fim de tarde) primeiro, já em tiles; depois hall, academia, salão e o rooftop à noite.
  m11: [
    panos('--tipologia=comum', '--pavimento=rooftop', '--hora=dia'), // F8
    tiles('--set=comum'),
    panos('--tipologia=comum', '--all'),
    tiles('--set=comum'),
    ['tools/panos/capas.mjs'], // cards de diferenciais/lazer saem dos tiles: refazer com o render final
  ],
  // Tudo o que ainda está em prévia, num lote só: áreas comuns (térreo e rooftop), 2Q inteiro e as noites do 3Q.
  // Cada conjunto vira tiles assim que termina (o tour troca a prévia pelo final sozinho); as capas saem no fim.
  final: [
    panos('--tipologia=comum', '--pavimento=terreo', '--hora=dia'),
    tiles('--set=comum'),
    panos('--tipologia=comum', '--all'),
    tiles('--set=comum'),
    panos('--tipologia=2q', '--all'),
    tiles('--set=2q'),
    panos('--tipologia=3q', '--hora=noite', '--all'),
    tiles('--set=3q'),
    ['tools/panos/capas.mjs'],
  ],
};

const passos = LOTES[args.nome];
if (!passos) throw new Error(`lote desconhecido: ${args.nome} (há: ${Object.keys(LOTES).join(', ')})`);

const vivo = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
if (args.esperar) {
  const pid = Number(args.esperar);
  if (vivo(pid)) console.log(`[lote] esperando o processo ${pid} terminar…`);
  while (vivo(pid)) await new Promise((r) => setTimeout(r, 60_000));
}

const run = (argv) => new Promise((res, rej) => {
  const p = spawn(process.execPath, argv, { cwd: ROOT, stdio: 'inherit' });
  p.on('error', rej);
  p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${argv.join(' ')} saiu com código ${c}`))));
});
const t0 = Date.now();
for (const [i, a] of passos.entries()) {
  console.log(`[lote] ${args.nome} ${i + 1}/${passos.length}: ${a.join(' ')} · ${new Date().toLocaleString('pt-BR')}`);
  await run(a);
}
console.log(`[lote] ${args.nome} pronto em ${((Date.now() - t0) / 3_600_000).toFixed(1)} h`);

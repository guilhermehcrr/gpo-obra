/**
 * Carga inicial dos cadastros.
 *
 *   npm run seed
 *
 * Lê os arquivos de data/ e grava no banco configurado. Roda quantas vezes for
 * preciso: cada chave é substituída, nada é duplicado. Use --forcar para
 * sobrescrever cadastros que já tenham sido editados dentro do sistema.
 *
 *   npm run seed -- --so=elektro,concessionarias --incluir
 *
 * --so=a,b      mexe só nesses cadastros.
 * --incluir     num cadastro que já existe, acrescenta os registros do arquivo
 *               que ainda não estão no banco (pelo nome, município, tipo ou
 *               código) e mantém tudo o que já foi editado.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { banco } = require("./store");

const RAIZ = path.join(__dirname, "..");

(function carregarEnv() {
  const arq = path.join(RAIZ, ".env");
  if (!fs.existsSync(arq)) return;
  for (const linha of fs.readFileSync(arq, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

const forcar = process.argv.includes("--forcar");
const incluir = process.argv.includes("--incluir");
const argSo = process.argv.find((a) => a.startsWith("--so="));
const so = argSo ? argSo.slice(5).split(",").map((x) => x.trim()).filter(Boolean) : null;
const CHAVES = ["nome", "municipio", "tipo", "codigo", "modelo", "descricao"];
// Município repete nome entre estados (Planalto no RS e em SP): a UF entra na chave.
const chaveDe = (x) => {
  if (x && x.municipio && x.uf) return "municipio:" + x.municipio + "/" + x.uf;
  for (const k of CHAVES) if (x && x[k] !== undefined && x[k] !== null && x[k] !== "") return k + ":" + String(x[k]);
  return null;
};

(async function () {
  const bd = banco();
  const dir = path.join(RAIZ, "data");
  const existentes = await bd.lerCatalogos();
  let gravados = 0, pulados = 0, total = 0;

  for (const arq of fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
    const chave = path.basename(arq, ".json");
    if (so && !so.includes(chave)) continue;
    const corpo = JSON.parse(fs.readFileSync(path.join(dir, arq), "utf8"));
    const qtd = Array.isArray(corpo.items) ? corpo.items.length
      : Object.values(corpo).filter(Array.isArray).reduce((n, a) => n + a.length, 0);
    total += qtd;

    if (existentes[chave] && !forcar && incluir && Array.isArray(corpo.items) && Array.isArray(existentes[chave].items)) {
      const atual = existentes[chave];
      const tem = new Set(atual.items.map(chaveDe).filter(Boolean));
      const novos = corpo.items.filter((x) => { const k = chaveDe(x); return k && !tem.has(k); });
      if (!novos.length) { console.log(`  · ${chave.padEnd(24)} já tem todos os registros do arquivo`); pulados++; continue; }
      atual.items = atual.items.concat(novos);
      await bd.gravarCatalogo(chave, atual);
      console.log(`  + ${chave.padEnd(24)} ${String(novos.length).padStart(5)} registro(s) incluído(s), os demais mantidos`);
      gravados++;
      continue;
    }
    if (existentes[chave] && !forcar) {
      console.log(`  · ${chave.padEnd(24)} já existe, mantido (${qtd} registros no arquivo)`);
      pulados++;
      continue;
    }
    await bd.gravarCatalogo(chave, corpo);
    console.log(`  ✓ ${chave.padEnd(24)} ${String(qtd).padStart(5)} registros`);
    gravados++;
  }

  console.log(`\n[gpo] ${gravados} cadastro(s) gravado(s), ${pulados} mantido(s). ${total} registros no total.`);
  if (pulados && !forcar) console.log("[gpo] Use 'npm run seed -- --forcar' para sobrescrever os mantidos.");
})().catch((e) => {
  console.error("[gpo] falha na carga:", e.message);
  process.exit(1);
});
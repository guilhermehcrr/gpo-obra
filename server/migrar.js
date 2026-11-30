/**
 * Aplica no banco as mudanças de dados ainda não aplicadas (server/migracoes.js).
 *
 *   npm run migrar              aplica e grava
 *   npm run migrar -- --ver     só mostra o que faria, sem gravar
 *
 * Roda quantas vezes for preciso: cada mudança é feita uma vez só e fica
 * registrada no cadastro "migracoes" e no registro de operações.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { banco } = require("./store");
const { aplicarMigracoes } = require("./migracoes");

const RAIZ = path.join(__dirname, "..");
(function carregarEnv() {
  const arq = path.join(RAIZ, ".env");
  if (!fs.existsSync(arq)) return;
  for (const linha of fs.readFileSync(arq, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
})();

const soVer = process.argv.includes("--ver");

(async function () {
  const bd = banco();
  const cat = await bd.lerCatalogos();
  if (!cat.materiais || !cat.composicao || !cat.lista_modelo) {
    console.log("Cadastros não encontrados no banco. Rode antes: npm run seed");
    process.exit(1);
  }
  const { mudados, feitas } = aplicarMigracoes(cat);
  if (!feitas.length) { console.log("Nada a fazer: todas as mudanças já foram aplicadas."); return; }
  feitas.forEach((f) => {
    console.log("• " + f.titulo);
    (f.detalhe.length ? f.detalhe : [["", "nada a mudar (já estava assim)"]]).forEach(([c, d]) => console.log("    " + (c ? c + ": " : "") + d));
  });
  if (soVer) { console.log("\n(--ver: nada foi gravado)"); return; }
  for (const chave of mudados) await bd.gravarCatalogo(chave, cat[chave]);
  for (const f of feitas) {
    await bd.gravarRegistro({ login: "sistema", quem: "Migração de dados", perfil: "admin", acao: "Migração de dados", alvo: f.id,
      detalhe: f.titulo + (f.detalhe.length ? " · " + f.detalhe.map((x) => x[1]).join("; ") : " · nada a mudar") });
  }
  console.log("\nGravado: " + [...mudados].join(", "));
})().catch((e) => { console.error("Falhou: " + e.message); process.exit(1); });

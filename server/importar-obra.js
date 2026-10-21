/**
 * Importa uma obra de um arquivo JSON para o banco configurado.
 *
 *   npm run importar -- data/obras/teste-guilherme-ana-bella.json
 *
 * Usa o mesmo banco do seed (GPO_DB). Se já existir uma obra com o mesmo
 * _id, ela é substituída pelo conteúdo do arquivo.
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

(async function () {
  const arq = process.argv[2];
  if (!arq) throw new Error("informe o arquivo da obra, por exemplo: npm run importar -- data/obras/teste-guilherme-ana-bella.json");
  const obra = JSON.parse(fs.readFileSync(path.resolve(arq), "utf8"));
  if (!obra._id || !obra.empreendimento) throw new Error("o arquivo precisa ter _id e empreendimento");
  const agora = new Date().toISOString();
  obra.criadoEm = obra.criadoEm || agora;
  obra.criadoPor = obra.criadoPor || "Importação";
  obra.atualizadoEm = agora;
  obra.atualizadoPor = "Importação";
  const bd = banco();
  const existia = (await bd.lerObras()).some((o) => o._id === obra._id);
  await bd.gravarObra(obra);
  console.log(`[gpo] obra "${obra.empreendimento}" ${existia ? "substituída" : "criada"}: ` +
    `${(obra.pontos || []).length} pontos, ${(obra.trechos || []).length} trechos, ${(obra.trafos || []).length} transformadores.`);
})().catch((e) => {
  console.error("[gpo] falha na importação:", e.message);
  process.exit(1);
});

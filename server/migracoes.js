/**
 * Mudanças de dados pedidas pelo João (respostas às dúvidas das homologações
 * 01 e 02 e as listas da Elektro da parte 03). Cada migração recebe os
 * cadastros, muda só o que ainda está como no original e devolve quais
 * cadastros mudou. O registro de quais já rodaram
 * fica no cadastro "migracoes", então rodar de novo não refaz nada, nem volta
 * o que o João tiver alterado depois.
 */
"use strict";

const ESTRIBO = "Estribo para Jampe";
const CONCRETAGEM = ["Areia grossa", "Cimento saco 50kg", "Pedra brita nº 1"];
const igual = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
const itens = (cat, k) => (cat[k] && Array.isArray(cat[k].items) ? cat[k].items : null);
// Cadastro como está em data/ (a carga desta versão).
const dados = (k) => JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "data", k + ".json"), "utf8"));

const MIGRACOES = [
  {
    id: "2026-11-estrutura-ia-90",
    titulo: "Estrutura secundária IA para D1D1 até 90° (regra de norma)",
    aplicar(cat) {
      const t = cat.estruturas_sec;
      if (!t || !Array.isArray(t.estruturas)) return [];
      let n = 0;
      t.estruturas.forEach((e) => {
        if (!e.alteracao && e.t1 === "D1" && e.t2 === "D1" && !e.t3 && String(e.deflexao) === "90" && e.estrutura === "IF.IF.1") {
          e.estrutura = "IA"; n++;
        }
      });
      return n ? [["estruturas_sec", n + " linha(s) D1D1 até 90°: IF.IF.1 → IA"]] : [];
    },
  },
  {
    id: "2026-11-estribo-jampe",
    titulo: "Estribo para Jampe nas composições de chave e na lista (Aterramento temporário)",
    aplicar(cat) {
      const mud = [];
      const mats = itens(cat, "materiais");
      if (mats && !mats.some((m) => igual(m.descricao, ESTRIBO))) {
        mats.push({ codigo: "", descricao: ESTRIBO, grupo: "DIVERSOS", unidade: "pç", fabricante: "", fornecedor: "", ged: "", precoUnitario: null });
        mud.push(["materiais", "incluído " + ESTRIBO]);
      }
      const lm = itens(cat, "lista_modelo");
      if (lm && !lm.some((x) => igual(x.material, ESTRIBO))) {
        const ordem = lm.reduce((m, x) => Math.max(m, Number(x.ordem) || 0), 0) + 1;
        lm.push({ ordem, material: ESTRIBO, secao: "Aterramento temporário", composicao: true, arred: true, extras: [] });
        mud.push(["lista_modelo", ESTRIBO + " na seção Aterramento temporário"]);
      }
      const comp = itens(cat, "composicao");
      if (comp) {
        let n = 0;
        comp.forEach((c) => {
          const ms = c.materiais || [];
          // Um estribo por chave (3 numa chave trifásica, 6 em duas), em todos os modelos de chave.
          const chaves = ms.filter((m) => /^Chave (fus[ií]vel|seccionadora)/i.test(m.material)).reduce((s, m) => s + (Number(m.qtd) || 0), 0);
          if (!chaves || ms.some((m) => igual(m.material, ESTRIBO))) return;
          ms.push({ material: ESTRIBO, qtd: chaves }); c.materiais = ms; n++;
        });
        if (n) mud.push(["composicao", ESTRIBO + " em " + n + " composições de chave"]);
      }
      return mud;
    },
  },
  {
    id: "2026-11-concretagem",
    titulo: "Areia, cimento e pedra na seção Concretagem de postes",
    aplicar(cat) {
      const lm = itens(cat, "lista_modelo");
      if (!lm) return [];
      let n = 0;
      lm.forEach((x) => { if (CONCRETAGEM.some((m) => igual(m, x.material)) && x.secao === "Rede de distribuição") { x.secao = "Concretagem de postes"; n++; } });
      return n ? [["lista_modelo", n + " materiais de concretagem na seção Concretagem de postes"]] : [];
    },
  },
  {
    id: "2026-12-elektro-listas",
    titulo: "Listas da Elektro: materiais, estruturas, equivalência e código Elektro nos materiais",
    aplicar(cat) {
      const mud = [];
      for (const k of ["elektro_materiais", "elektro_estruturas", "elektro_equivalencias"]) {
        if (itens(cat, k)) continue;
        cat[k] = dados(k);
        mud.push([k, cat[k].items.length + " registros" + (k === "elektro_equivalencias" ? " (sugestão para o João conferir)" : " (listas do Proredis enviadas pelo João)")]);
      }
      const mats = itens(cat, "materiais");
      if (mats) {
        const cod = {};
        dados("materiais").items.forEach((m) => { if (m.codigoElektro) cod[m.descricao] = m.codigoElektro; });
        let n = 0;
        mats.forEach((m) => { if (!m.codigoElektro && cod[m.descricao]) { m.codigoElektro = cod[m.descricao]; n++; } });
        if (n) mud.push(["materiais", "código Elektro em " + n + " materiais"]);
      }
      return mud;
    },
  },
];

/* Aplica as migrações que ainda não rodaram. Devolve {mudados: Set, feitas: [...]} */
function aplicarMigracoes(cat, quando) {
  const reg = cat.migracoes && Array.isArray(cat.migracoes.items) ? cat.migracoes : { items: [] };
  const feitas = [], mudados = new Set();
  MIGRACOES.forEach((m) => {
    if (reg.items.some((x) => x.id === m.id)) return;
    const r = m.aplicar(cat);
    r.forEach(([chave]) => mudados.add(chave));
    reg.items.push({ id: m.id, titulo: m.titulo, quando: quando || new Date().toISOString(), detalhe: r.map((x) => x[0] + ": " + x[1]).join("; ") || "nada a mudar" });
    feitas.push({ id: m.id, titulo: m.titulo, detalhe: r });
  });
  if (feitas.length) { cat.migracoes = reg; mudados.add("migracoes"); }
  return { mudados, feitas };
}

module.exports = { MIGRACOES, aplicarMigracoes };

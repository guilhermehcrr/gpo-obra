/**
 * Mudanças de dados pedidas pelo João (respostas às dúvidas das homologações
 * 01 e 02 e as listas da Elektro da parte 03). Cada migração muda só o que
 * ainda está como no original e devolve o que mudou. O registro de quais já
 * rodaram fica no cadastro "migracoes", então rodar de novo não refaz nada,
 * nem volta o que o João tiver alterado depois.
 *
 * Tabelas com vigência: nenhuma migração mexe na versão que já vale. Quando
 * uma tabela muda, a migração publica uma versão nova (vigente a partir de
 * hoje), feita sobre a mais recente. Obra concluída antes continua com a
 * versão da época.
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ESTRIBO = "Estribo para Jampe";
// Estrutura de transformador (CE1H.ETRMsp, CE.AF.CETRBsp...): a chave dela protege o trafo.
// O aterramento temporário fica só nas bases fusíveis e chaves facas (homologação, 07/12/2026).
const ESTR_TRAFO = /(^|\.)C?ETR[A-Z]*sp$/;
const CONCRETAGEM = ["Areia grossa", "Cimento saco 50kg", "Pedra brita nº 1"];
const igual = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
// Cadastro como está em data/ (a carga desta versão).
const dados = (k) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", k + ".json"), "utf8"));

/* ---------- versões (mesma regra do sistema: public/assets/app.js) ---------- */
const META_CAT = ["revisao", "versoes", "origem", "aba", "nota", "referencia", "colunas", "regra", "atualizadoEm", "vigenteDesde", "publicadoEm"];
function versaoMaisNova(c) {
  if (!c || !c.versoes || !c.versoes.length) return c;
  const v = c.versoes.reduce((a, x) => (!a || x.vigenteDesde > a.vigenteDesde || (x.vigenteDesde === a.vigenteDesde && (x.publicadoEm || "") > (a.publicadoEm || "")) ? x : a), null);
  return Object.assign({}, c, v.corpo, { revisao: v.revisao || c.revisao, vigenteDesde: v.vigenteDesde });
}
function corpoDados(c) {
  const o = {};
  Object.keys(c || {}).forEach((f) => { if (META_CAT.indexOf(f) < 0) o[f] = c[f]; });
  return JSON.parse(JSON.stringify(o));
}

/* ---------- as mudanças, sobre os dados de uma versão ---------- */
function iaD1D1(t) {
  if (!t || !Array.isArray(t.estruturas)) return [];
  let n = 0;
  t.estruturas.forEach((e) => {
    if (!e.alteracao && e.t1 === "D1" && e.t2 === "D1" && !e.t3 && String(e.deflexao) === "90" && e.estrutura === "IF.IF.1") { e.estrutura = "IA"; n++; }
  });
  return n ? [["estruturas_sec", n + " linha(s) D1D1 até 90°: IF.IF.1 → IA"]] : [];
}
function estribo(mt, lm, cp) {
  const mud = [];
  if (mt && Array.isArray(mt.items) && !mt.items.some((m) => igual(m.descricao, ESTRIBO))) {
    mt.items.push({ codigo: "", descricao: ESTRIBO, grupo: "DIVERSOS", unidade: "pç", fabricante: "", fornecedor: "", ged: "", precoUnitario: null });
    mud.push(["materiais", "incluído " + ESTRIBO]);
  }
  if (lm && Array.isArray(lm.items) && !lm.items.some((x) => igual(x.material, ESTRIBO))) {
    const ordem = lm.items.reduce((m, x) => Math.max(m, Number(x.ordem) || 0), 0) + 1;
    lm.items.push({ ordem, material: ESTRIBO, secao: "Aterramento temporário", composicao: true, arred: true, extras: [] });
    mud.push(["lista_modelo", ESTRIBO + " na seção Aterramento temporário"]);
  }
  if (cp && Array.isArray(cp.items)) {
    let n = 0;
    cp.items.forEach((c) => {
      const ms = c.materiais || [];
      // Um estribo por chave (3 numa chave trifásica, 6 em duas), em todos os modelos de chave.
      const chaves = ms.filter((m) => /^Chave (fus[ií]vel|seccionadora)/i.test(m.material)).reduce((s, m) => s + (Number(m.qtd) || 0), 0);
      if (!chaves || ESTR_TRAFO.test(String(c.estrutura || "")) || ms.some((m) => igual(m.material, ESTRIBO))) return;
      ms.push({ material: ESTRIBO, qtd: chaves }); c.materiais = ms; n++;
    });
    if (n) mud.push(["composicao", ESTRIBO + " em " + n + " composições de chave"]);
  }
  return mud;
}
function estriboSoBasesEChaves(cp) {
  if (!cp || !Array.isArray(cp.items)) return [];
  const tirou = [];
  cp.items.forEach((c) => {
    if (!ESTR_TRAFO.test(String(c.estrutura || "")) || !(c.materiais || []).some((m) => igual(m.material, ESTRIBO))) return;
    c.materiais = c.materiais.filter((m) => !igual(m.material, ESTRIBO)); tirou.push(c.estrutura);
  });
  return tirou.length ? [["composicao", ESTRIBO + " tirado de " + tirou.length + " estruturas de transformador (fica nas bases fusíveis e chaves facas)"]] : [];
}
/* Composição e lista com o mesmo nome do cadastro de materiais (07/12/2026).
   Nome que só difere em maiúscula ou espaço passa a ser o do cadastro; material
   que não existe no cadastro entra com os dados da carga do sistema (data/). */
function nomesMateriais(mt, cp, lm) {
  if (!mt || !Array.isArray(mt.items)) return [];
  const norm = (x) => String(x || "").trim().replace(/\s+/g, " ").toLowerCase();
  const exato = new Set(mt.items.map((m) => m.descricao)), porNorm = {};
  mt.items.forEach((m) => { if (!porNorm[norm(m.descricao)]) porNorm[norm(m.descricao)] = m.descricao; });
  const seed = {}; dados("materiais").items.forEach((m) => { seed[m.descricao] = m; });
  const trocas = {}, incluidos = [];
  const acerta = (nome) => {
    if (!nome || exato.has(nome)) return nome;
    const n = porNorm[norm(nome)];
    if (n) { trocas[nome] = n; return n; }
    if (incluidos.indexOf(nome) < 0) {
      mt.items.push(Object.assign({ codigo: "", descricao: nome, grupo: "DIVERSOS", unidade: "pç", fabricante: "", fornecedor: "", ged: "", precoUnitario: null }, seed[nome] || {}, { descricao: nome }));
      incluidos.push(nome); exato.add(nome); porNorm[norm(nome)] = nome;
    }
    return nome;
  };
  let nc = 0, nl = 0;
  if (cp && Array.isArray(cp.items)) cp.items.forEach((c) => (c.materiais || []).forEach((m) => { const x = acerta(m.material); if (x !== m.material) { m.material = x; nc++; } }));
  if (lm && Array.isArray(lm.items)) lm.items.forEach((it) => { const x = acerta(it.material); if (x !== it.material) { it.material = x; nl++; } });
  const r = [];
  Object.keys(trocas).forEach((d) => r.push(["nomes", "\"" + d + "\" → \"" + trocas[d] + "\" (nome do cadastro)"]));
  if (nc) r.push(["composicao", nc + " nome(s) de material iguais ao do cadastro"]);
  if (nl) r.push(["lista_modelo", nl + " nome(s) de material iguais ao do cadastro"]);
  if (incluidos.length) r.push(["materiais", "incluído(s) no cadastro: " + incluidos.join("; ")]);
  return r;
}
function concretagem(lm) {
  if (!lm || !Array.isArray(lm.items)) return [];
  let n = 0;
  lm.items.forEach((x) => { if (CONCRETAGEM.some((m) => igual(m, x.material)) && x.secao === "Rede de distribuição") { x.secao = "Concretagem de postes"; n++; } });
  return n ? [["lista_modelo", n + " materiais de concretagem na seção Concretagem de postes"]] : [];
}
function codigoElektro(mt) {
  if (!mt || !Array.isArray(mt.items)) return [];
  const cod = {};
  dados("materiais").items.forEach((m) => { if (m.codigoElektro) cod[m.descricao] = m.codigoElektro; });
  let n = 0;
  mt.items.forEach((m) => { if (!m.codigoElektro && cod[m.descricao]) { m.codigoElektro = cod[m.descricao]; n++; } });
  return n ? [["materiais", "código Elektro em " + n + " materiais"]] : [];
}

/* Homologação 11/12: o memorial sai sem o total da demanda (item 4) e entra o modelo
   do Anexo 3 da GED 15132 (memorial descritivo de iluminação pública). */
const LINHAS_DEMANDA = ["Para o cálculo de demanda foi considerado fator de potência igual a 1, logo:",
  "Dem = (num.lotes X dem.diversif. + num.lum X pot.lum) / 1 = {demandaTotal}kVA."];
function memorialSemDemanda(doc) {
  if (!doc || !Array.isArray(doc.items)) return [];
  const m = doc.items.find((x) => x.id === "memorial");
  if (!m || !Array.isArray(m.blocos)) return [];
  let n = 0;
  m.blocos.forEach((b) => {
    if (b.t !== "linhas" || !Array.isArray(b.x)) return;
    const antes = b.x.length;
    b.x = b.x.filter((l) => !LINHAS_DEMANDA.some((d) => String(l).trim() === d));
    n += antes - b.x.length;
  });
  return n ? [["documentos", "memorial, item 4: " + n + " linha(s) do total da demanda retirada(s)"]] : [];
}
function anexo3IP(doc) {
  if (!doc || !Array.isArray(doc.items)) return [];
  if (doc.items.some((x) => x.id === "anexo3_ip")) return [];
  const novo = dados("documentos").items.find((x) => x.id === "anexo3_ip");
  if (!novo) return [];
  const i = doc.items.findIndex((x) => x.id === "anexo3");
  doc.items.splice(i >= 0 ? i + 1 : doc.items.length, 0, JSON.parse(JSON.stringify(novo)));
  return [["documentos", "modelo novo: " + novo.titulo]];
}

const MIGRACOES = [
  {
    id: "2026-11-estrutura-ia-90",
    titulo: "Estrutura secundária IA para D1D1 até 90° (regra de norma)",
    aplicar: (tab) => iaD1D1(tab("estruturas_sec")),
  },
  {
    id: "2026-11-estribo-jampe",
    titulo: "Estribo para Jampe nas composições de chave e na lista (Aterramento temporário)",
    aplicar: (tab) => estribo(tab("materiais"), tab("lista_modelo"), tab("composicao")),
  },
  {
    id: "2026-11-concretagem",
    titulo: "Areia, cimento e pedra na seção Concretagem de postes",
    aplicar: (tab) => concretagem(tab("lista_modelo")),
  },
  {
    id: "2026-12-elektro-listas",
    titulo: "Listas da Elektro: materiais, estruturas, equivalência e código Elektro nos materiais",
    aplicar(tab, criar) {
      const mud = [];
      for (const k of ["elektro_materiais", "elektro_estruturas", "elektro_equivalencias"]) {
        const n = criar(k, () => dados(k));
        if (n) mud.push([k, n + " registros" + (k === "elektro_equivalencias" ? " (sugestão para o João conferir)" : " (listas do Proredis enviadas pelo João)")]);
      }
      return mud.concat(codigoElektro(tab("materiais")));
    },
  },
  {
    /* Base com tabelas já revisadas pelo João (versões com vigência): as
       mudanças acima precisam estar também na versão mais recente. Nada a
       fazer quando ela já as tem. */
    id: "2026-12-revisoes-vigentes",
    titulo: "Mudanças das homologações na revisão mais recente de cada tabela",
    aplicar: (tab) => [].concat(iaD1D1(tab("estruturas_sec")), estribo(tab("materiais"), tab("lista_modelo"), tab("composicao")),
      concretagem(tab("lista_modelo")), codigoElektro(tab("materiais"))),
  },
  {
    id: "2026-12-aterramento-bases-chaves",
    titulo: "Aterramento temporário (Estribo para Jampe) só nas bases fusíveis e chaves facas",
    aplicar: (tab) => estriboSoBasesEChaves(tab("composicao")),
  },
  {
    id: "2026-12-nomes-materiais",
    titulo: "Composição e lista com os nomes do cadastro de materiais",
    aplicar: (tab) => nomesMateriais(tab("materiais"), tab("composicao"), tab("lista_modelo")),
  },
  {
    id: "2026-12-memorial-sem-total-demanda",
    titulo: "Memorial, item 4: sem o total da demanda instalada",
    aplicar: (tab) => memorialSemDemanda(tab("documentos")),
  },
  {
    id: "2026-12-anexo3-ged15132",
    titulo: "Anexo 3 da GED 15132 (memorial de iluminação pública) nos modelos de documentos",
    aplicar: (tab) => anexo3IP(tab("documentos")),
  },
];

/* Aplica as migrações que ainda não rodaram. Devolve {mudados: Set, feitas: [...]} */
function aplicarMigracoes(cat, quando) {
  const agora = quando || new Date().toISOString(), hoje = agora.slice(0, 10);
  const reg = cat.migracoes && Array.isArray(cat.migracoes.items) ? cat.migracoes : { items: [] };
  const feitas = [], mudados = new Set();
  MIGRACOES.forEach((m) => {
    if (reg.items.some((x) => x.id === m.id)) return;
    // Cópia dos dados da versão mais recente de cada tabela que a migração abrir.
    const copias = {};
    const tab = (k) => {
      if (!cat[k]) return null;
      if (!copias[k]) copias[k] = { antes: JSON.stringify(corpoDados(versaoMaisNova(cat[k]))), dados: corpoDados(versaoMaisNova(cat[k])) };
      return copias[k].dados;
    };
    const criar = (k, valor) => {
      if (cat[k] && Array.isArray(cat[k].items)) return 0;
      cat[k] = valor(); mudados.add(k);
      return (cat[k].items || []).length;
    };
    const r = m.aplicar(tab, criar);
    Object.keys(copias).forEach((k) => {
      const c = copias[k];
      if (JSON.stringify(c.dados) === c.antes) return;
      /* Versão nova vigente a partir de hoje. Duas migrações na mesma rodada
         mexendo na mesma tabela ficam na mesma versão. */
      const t = cat[k], v = (t.versoes || []).find((x) => x.publicadoEm === agora && x.publicadoPor === "Migração de dados");
      if (v) v.corpo = c.dados;
      else t.versoes = (t.versoes || []).concat([{ vigenteDesde: hoje, publicadoEm: agora, corpo: c.dados, publicadoPor: "Migração de dados",
        revisao: { versao: "Homologação " + hoje.split("-").reverse().join("/"), data: hoje, atualizadoEm: agora, atualizadoPor: "Migração de dados" } }]);
      mudados.add(k);
    });
    reg.items.push({ id: m.id, titulo: m.titulo, quando: agora, detalhe: r.map((x) => x[0] + ": " + x[1]).join("; ") || "nada a mudar" });
    feitas.push({ id: m.id, titulo: m.titulo, detalhe: r });
  });
  if (feitas.length) { cat.migracoes = reg; mudados.add("migracoes"); }
  return { mudados, feitas };
}

module.exports = { MIGRACOES, aplicarMigracoes, versaoMaisNova, corpoDados };

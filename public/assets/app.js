"use strict";
/* ==========================================================================
   GPO RDAS — sistema de engenharia e gestão de obra
   Projetos de rede de distribuição de energia elétrica
   ========================================================================== */

var S = { sess:null, route:"painel", obraId:null, q:"", cat:{}, obras:[], usuarios:[],
          log:[], ready:false, offline:false, precisaPrimeiro:false, grupos:{},
          rascunho:null, original:"", salvoEm:null, salvando:false, concessionaria:null, rascunhoTab:{}, trocasEstrutura:[] };

var CHAVES_NORMATIVAS = ["normas","padroes","especificacoes","fornecedores_aprovados","ged","ged3738","cintas","cabos",
  "cabos_qt","trafos","luminarias","empreendimentos","estruturas"];

var PERFIS = {
  admin:{nome:"Administrador",desc:"Acesso total, inclusive usuários e registro de operações"},
  engenharia:{nome:"Engenharia",desc:"Edita cadastros e tabelas normativas; consulta obras"},
  projetista:{nome:"Projetista",desc:"Cria e edita obras; consulta cadastros"},
  consulta:{nome:"Consulta",desc:"Somente leitura"}
};
var PERMS = {
  admin:["cad.ler","cad.edit","norm.ler","norm.edit","obra.ler","obra.edit","user.ler","user.edit","log.ler"],
  engenharia:["cad.ler","cad.edit","norm.ler","norm.edit","obra.ler","log.ler"],
  projetista:["cad.ler","norm.ler","obra.ler","obra.edit"],
  consulta:["cad.ler","norm.ler","obra.ler"]
};
function can(p){ return S.sess && (PERMS[S.sess.perfil]||[]).indexOf(p)>=0; }

/* ---------- utilidades ---------- */
function el(h){ var d=document.createElement("div"); d.innerHTML=h.trim(); return d.firstChild; }
function esc(s){ if(s===null||s===undefined) return ""; return String(s).replace(/[&<>"']/g,function(c){
  return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
function num(v,d){ if(v===null||v===undefined||v==="") return "—"; var n=Number(v); if(isNaN(n)) return esc(v);
  return n.toLocaleString("pt-BR",{minimumFractionDigits:d||0,maximumFractionDigits:d===undefined?4:d}); }
function uid(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function fmtDT(s){ if(!s) return "—"; var d=new Date(s); if(isNaN(d)) return esc(s);
  return d.toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",year:"2-digit",hour:"2-digit",minute:"2-digit"}); }
function toast(m){ var t=el('<div class="toast">'+esc(m)+"</div>"); document.body.appendChild(t); setTimeout(function(){t.remove();},2600); }
async function sha(s){ var b=new TextEncoder().encode(s); var h=await crypto.subtle.digest("SHA-256",b);
  return Array.from(new Uint8Array(h)).map(function(x){return x.toString(16).padStart(2,"0");}).join(""); }
/* ==========================================================================
   CATÁLOGOS COM VIGÊNCIA
   Nenhuma alteração de tabela ou cadastro apaga a anterior: vira uma versão
   com data de início. A obra em andamento calcula com o que vale hoje; a
   concluída, com o que valia no momento da conclusão, e por isso não muda
   mais. O corpo gravado continua sendo a base (vale desde sempre), e as
   versões ficam em corpo.versoes = [{vigenteDesde, publicadoEm, revisao,
   corpo:{campos com dado}}].

   - Tabela normativa: a edição vai para um rascunho e só vale depois de
     publicada, a partir da data de vigência escolhida (hoje ou depois).
   - Cadastro comum (materiais, preços, custos...): vale na hora da gravação.
     Só abre versão nova quando alguma obra concluída depende da anterior;
     sem isso, a última versão é sobrescrita e o histórico não cresce à toa.
   Toda leitura passa por cat(k). Gravar sempre por gravarCadastro.
   ========================================================================== */
function hojeISO(){ var d=new Date(); return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0"); }
// Campos de catálogo que descrevem a tabela e não são dado versionado.
var META_CAT=["revisao","versoes","origem","aba","nota","referencia","colunas","regra","atualizadoEm","vigenteDesde","publicadoEm"];

/* ---------- situação da obra ---------- */
function obraConcluida(o){ return !!o&&o.status==="concluida"; }
function podeEditarObra(){ return can("obra.edit")&&!obraConcluida(S.rascunho); }
/* Data e instante que decidem a versão das tabelas. Concluída: os da
   conclusão. Reaberta: os da conclusão anterior, até concluir de novo. */
function refObra(o){
  if(o&&obraConcluida(o)&&o.dataConclusao) return {data:o.dataConclusao,instante:o.concluidaEm||null};
  if(o&&o.baseReaberta) return {data:o.baseReaberta.data,instante:o.baseReaberta.instante||null};
  return {data:hojeISO(),instante:null};
}

/* ---------- versões ---------- */
function vigeEm(v,ref){
  if(v.vigenteDesde<ref.data) return true;
  if(v.vigenteDesde>ref.data) return false;
  return !ref.instante||!v.publicadoEm||v.publicadoEm<=ref.instante;
}
function versaoEm(c,ref){
  if(!c||!c.versoes||!c.versoes.length) return c;
  var v=null;
  c.versoes.forEach(function(x){ if(vigeEm(x,ref)&&(!v||x.vigenteDesde>v.vigenteDesde||(x.vigenteDesde===v.vigenteDesde&&(x.publicadoEm||"")>(v.publicadoEm||"")))) v=x; });
  return v?Object.assign({},c,v.corpo,{revisao:v.revisao||c.revisao,vigenteDesde:v.vigenteDesde}):c;
}
// Versão mais recente publicada, inclusive com data futura: é de onde parte a próxima edição.
function versaoMaisNova(c){
  if(!c||!c.versoes||!c.versoes.length) return c;
  var v=c.versoes.reduce(function(a,x){ return !a||x.vigenteDesde>a.vigenteDesde||(x.vigenteDesde===a.vigenteDesde&&(x.publicadoEm||"")>(a.publicadoEm||""))?x:a; },null);
  return Object.assign({},c,v.corpo,{revisao:v.revisao||c.revisao,vigenteDesde:v.vigenteDesde});
}
function cat(k){ return versaoEm(S.cat[k],refObra(S.rascunho)); }
function items(k){ var c=cat(k); return (c&&c.items)||[]; }
function corpoDados(c){
  var o={}; Object.keys(c||{}).forEach(function(f){ if(META_CAT.indexOf(f)<0) o[f]=c[f]; });
  return JSON.parse(JSON.stringify(o));
}
function ehNormativa(k){ return TABELAS_NORMATIVAS.indexOf(k)>=0; }

/* ---------- rascunho de tabela normativa ---------- */
function rascunhoDe(k){ return S.rascunhoTab[k]||null; }
function abrirRascunho(k){
  if(!S.rascunhoTab[k]) S.rascunhoTab[k]=corpoDados(versaoMaisNova(S.cat[k]));
  return S.rascunhoTab[k];
}
function descartarRascunho(k){
  delete S.rascunhoTab[k];
  if(!rascunhoDe("composicao")) S.trocasEstrutura=[];
}
// O que a tela de uma tabela mostra: o rascunho, se houver; senão a versão mais nova.
function catTela(k){ return rascunhoDe(k)||versaoMaisNova(S.cat[k]); }

/* ---------- troca de nome de estrutura ----------
   O mesmo nome está em várias tabelas: rede compacta e estrutura secundária
   (de onde o esforço mecânico tira o nome), composição (lista de materiais),
   cintas, estruturas por ângulo, afastamento do espaçador e chaves das
   ferragens do secundário. Trocar o nome em uma troca em todas, no rascunho,
   e essas tabelas são publicadas juntas, com a mesma vigência.
   A troca fica anotada na composição. Os nomes que a regra da planilha gera
   sozinha (ITA.ITA no poste de transformador, ECP/EPP, FTP/FTS/FTN, IP...) e
   a estrutura secundária escolhida à mão nas obras passam pelo nome novo a
   partir da vigência; obra concluída antes continua com o nome antigo. */
var ESTRUTURA_EM=[
  {cat:"composicao",campo:"items"},
  {cat:"estruturas_rc",campo:"items",ler:function(x){ return x.estrutura&&x.estrutura.CPFL; },
   gravar:function(x,n){ x.estrutura=Object.assign({},x.estrutura||{},{CPFL:n}); }},
  {cat:"estruturas_sec",campo:"estruturas"},
  {cat:"cintas_estruturas",campo:"items"},
  {cat:"estruturas",campo:"primarias"},
  {cat:"estruturas",campo:"secundarias"},
  {cat:"lista_tabelas",campo:"afastamentos"}
];
function lerNomeEst(e,x){ return String((e.ler?e.ler(x):x.estrutura)||""); }
function gravarNomeEst(e,x,n){ if(e.gravar) e.gravar(x,n); else x.estrutura=n; }
function estruturaEmTab(cfg){ var c=cfg.campo||"items"; return ESTRUTURA_EM.filter(function(e){ return e.cat===cfg.cat&&e.campo===c; })[0]||null; }
/* Nome atual de uma estrutura, seguindo as trocas de nome da revisão em vigor.
   Nome que ainda existe na composição não é trocado: pode ser uma estrutura
   nova que reaproveitou o nome antigo. */
function nomeEstrutura(n){
  if(n===null||n===undefined||n==="") return n;
  var c=cat("composicao")||{}, ren=c.renomeacoes||[], s=String(n);
  if(!ren.length||(c.items||[]).some(function(x){ return x.estrutura===s; })) return s;
  ren.forEach(function(r){ if(r.de===s) s=r.para; });
  return s;
}
function nomesEstruturaConhecidos(){
  var v={};
  ESTRUTURA_EM.forEach(function(e){ var c=catTela(e.cat); ((c&&c[e.campo])||[]).forEach(function(x){ var n=lerNomeEst(e,x); if(n) v[n]=1; }); });
  return Object.keys(v);
}
/* Chave das ferragens do secundário = estrutura + cabo de cada vão (número ou N).
   A estrutura é o nome conhecido mais longo que encaixa: IF não pega IF.IF.0. */
function trocarChaveSec(chave,velho,novo,nomes){
  var k=String(chave||""), m=null;
  nomes.forEach(function(n){ if(k.indexOf(n)===0&&/^(\d+|N)*$/.test(k.slice(n.length))&&(!m||n.length>m.length)) m=n; });
  return m===velho?novo+k.slice(velho.length):k;
}
function ocorrenciasEstrutura(nome,nomes){
  var r=[];
  ESTRUTURA_EM.forEach(function(e){
    var c=catTela(e.cat), n=((c&&c[e.campo])||[]).filter(function(x){ return lerNomeEst(e,x)===nome; }).length;
    if(n) r.push({cat:e.cat,campo:e.campo,n:n});
  });
  var lt=catTela("lista_tabelas"), ns=((lt&&lt.secundario)||[]).filter(function(x){ return trocarChaveSec(x.chave,nome,"\u0000",nomes)!==String(x.chave); }).length;
  if(ns) r.push({cat:"lista_tabelas",campo:"secundario",n:ns});
  return r;
}
var NOME_CAMPO_EST={estruturas_sec:{estruturas:"Estrutura secundária — por deflexão"},estruturas:{primarias:"Estruturas primárias por ângulo",secundarias:"Estruturas secundárias por ângulo"},
  lista_tabelas:{afastamentos:"Afastamento do espaçador",secundario:"Ferragens do secundário (chaves)"}};
function rotuloOcorrencia(o){ return (NOME_CAMPO_EST[o.cat]&&NOME_CAMPO_EST[o.cat][o.campo])||NOME_TABELA[o.cat]||o.cat; }
function aplicarTrocaEstrutura(velho,novo){
  var nomes=nomesEstruturaConhecidos();
  if(nomes.indexOf(velho)<0) nomes.push(velho);
  ESTRUTURA_EM.forEach(function(e){
    var c=catTela(e.cat);
    if(!((c&&c[e.campo])||[]).some(function(x){ return lerNomeEst(e,x)===velho; })) return;
    var r=abrirRascunho(e.cat);
    (r[e.campo]||[]).forEach(function(x){ if(lerNomeEst(e,x)===velho) gravarNomeEst(e,x,novo); });
  });
  var lt=catTela("lista_tabelas");
  if(((lt&&lt.secundario)||[]).some(function(x){ return trocarChaveSec(x.chave,velho,novo,nomes)!==String(x.chave); })){
    var rl=abrirRascunho("lista_tabelas");
    (rl.secundario||[]).forEach(function(x){ x.chave=trocarChaveSec(x.chave,velho,novo,nomes); if(x.estrutura===velho) x.estrutura=novo; });
  }
  var rc=abrirRascunho("composicao");
  rc.renomeacoes=(rc.renomeacoes||[]).concat([{de:velho,para:novo,em:new Date().toISOString(),por:S.sess.nome}]);
  S.trocasEstrutura.push({de:velho,para:novo});
}
// Tabelas que a troca de nome deixou em rascunho: são publicadas (ou descartadas) juntas.
function tabelasDaTroca(){
  if(!S.trocasEstrutura.length) return [];
  var v={composicao:1};
  ESTRUTURA_EM.forEach(function(e){ if(rascunhoDe(e.cat)) v[e.cat]=1; });
  return Object.keys(v).filter(function(k){ return !!rascunhoDe(k); });
}
/* Depois de trocar o nome num registro: pergunta se troca em todas as tabelas. */
function perguntarTrocaEstrutura(velho,novo){
  var nomes=nomesEstruturaConhecidos(), oc=ocorrenciasEstrutura(velho,nomes);
  var jaExiste=ocorrenciasEstrutura(novo,nomes).reduce(function(a,o){ return a+o.n; },0)>1;
  if(!oc.length&&!jaExiste){ aplicarTrocaEstrutura(velho,novo); render(); return; }
  if(jaExiste){
    modal("Troca de nome de estrutura","<p><strong>"+esc(novo)+"</strong> já existe em outras tabelas. Trocar <strong>"+esc(velho)+
      "</strong> por ele em todas juntaria duas estruturas diferentes, então só este registro foi alterado.</p>"+
      '<p class="note">Se a ideia é mesmo juntar, ajuste cada tabela à mão.</p>',function(){},"Entendi");
    return;
  }
  modal("Trocar o nome em todas as tabelas?",
    "<p>Você trocou <strong>"+esc(velho)+"</strong> por <strong>"+esc(novo)+"</strong>. O nome antigo ainda está em:</p><ul>"+
    oc.map(function(o){ return "<li>"+esc(rotuloOcorrencia(o))+" · "+o.n+" registro"+(o.n>1?"s":"")+"</li>"; }).join("")+"</ul>"+
    '<p class="note">Trocando em todas, o esforço mecânico, as cintas e a lista de materiais passam a usar '+esc(novo)+
    ". As tabelas alteradas ficam em rascunho e são publicadas juntas. Obras concluídas antes da vigência não mudam.</p>",
    function(){ aplicarTrocaEstrutura(velho,novo); toast("Nome trocado em todas as tabelas, no rascunho. Publique a revisão para valer."); render(); },
    "Trocar em todas");
}

/* Lista que um cadastro da tela mostra. A maioria fica em "items"; alguns
   catálogos guardam mais de uma lista (postes: capacidades e geometria). */
function listaTab(cfg){ var c=catTela(cfg.cat); return (c&&c[cfg.campo||"items"])||[]; }
/* Tabelas da planilha com linhas repetidas para a mesma chave (cfg.chave): o cálculo usa a
   primeira; a tela mostra só ela e a edição vale para todas as repetidas. */
function linhaIgnorada(cfg,r){ return !!(cfg.ignorar&&cfg.ignorar(r)); }
function irmaosTab(cfg,lista,r){
  if(!cfg.chave||linhaIgnorada(cfg,r)) return [];
  var k=cfg.chave(r), l=[]; lista.forEach(function(x,j){ if(!linhaIgnorada(cfg,x)&&cfg.chave(x)===k) l.push(j); }); return l;
}
function linhaOcultaTab(cfg,lista,r,i){
  if(!cfg.chave) return false;
  if(linhaIgnorada(cfg,r)) return true;
  var k=cfg.chave(r);
  for(var j=0;j<i;j++){ if(!linhaIgnorada(cfg,lista[j])&&cfg.chave(lista[j])===k) return true; }
  return false;
}
function revisaoDe(k){ var c=cat(k); return (c&&c.revisao)||null; }
function rotuloRevisao(k){ var r=revisaoDe(k); return r&&r.versao?r.versao:"não informada"; }

/* Alguma obra concluída depois da última versão deste catálogo? Então ela
   depende dessa versão, e a próxima gravação precisa abrir outra. */
function obraDependeDe(c){
  var ult=c&&c.versoes&&c.versoes.length?versaoMaisNova(c).publicadoEm||"":"";
  return S.obras.some(function(o){ return obraConcluida(o)&&(o.concluidaEm||"")>ult; });
}
/* Grava um cadastro comum com vigência imediata. "mudar" recebe uma cópia
   dos dados da versão mais nova e altera o que precisar. */
async function gravarCadastro(k,mudar){
  var antes=S.cat[k]?JSON.parse(JSON.stringify(S.cat[k])):null;
  var c=S.cat[k]||{items:[]}, dados=corpoDados(versaoMaisNova(c));
  mudar(dados);
  var agora=new Date().toISOString();
  if(obraDependeDe(c)){
    c.versoes=(c.versoes||[]).concat([{vigenteDesde:hojeISO(),publicadoEm:agora,corpo:dados,
      revisao:{versao:"Alteração de "+dataBR(hojeISO()),data:hojeISO(),atualizadoEm:agora,atualizadoPor:S.sess.nome},publicadoPor:S.sess.nome}]);
  } else if(c.versoes&&c.versoes.length){
    var ult=c.versoes.reduce(function(a,x){ return !a||x.vigenteDesde>a.vigenteDesde||(x.vigenteDesde===a.vigenteDesde&&(x.publicadoEm||"")>(a.publicadoEm||""))?x:a; },null);
    ult.corpo=dados;
  } else Object.assign(c,dados);
  S.cat[k]=c;
  try{ await Store.salvarCatalogo(k); }
  catch(e){ if(antes) S.cat[k]=antes; else delete S.cat[k]; throw e; }
}
/* Publica o rascunho de uma tabela normativa como versão nova, vigente a
   partir da data escolhida (nunca antes de hoje). */
async function publicarRascunho(k,revisao,vigenteDesde){
  var r=S.rascunhoTab[k]; if(!r) return;
  var antes=S.cat[k]?JSON.parse(JSON.stringify(S.cat[k])):null;
  var c=S.cat[k]||{};
  c.versoes=(c.versoes||[]).concat([{vigenteDesde:vigenteDesde,publicadoEm:new Date().toISOString(),revisao:revisao,corpo:r,publicadoPor:S.sess.nome}]);
  S.cat[k]=c;
  try{ await Store.salvarCatalogo(k); }
  catch(e){ if(antes) S.cat[k]=antes; else delete S.cat[k]; throw e; }
  delete S.rascunhoTab[k];
}
// Tabelas cuja revisão é carimbada na obra, porque entram no cálculo ou no memorial.
var TABELAS_NORMATIVAS=["composicao","lista_modelo","lista_tabelas","elektro","elektro_materiais","elektro_estruturas","elektro_equivalencias","anexo1","cabos_qt","trafos","luminarias","empreendimentos","estruturas","tracao","postes","estruturas_rc","cintas_estruturas","estruturas_sec","ged","ged3738","normas","padroes","especificacoes","fornecedores_aprovados","cintas","cabos"];
function revisoesAtuais(){
  var o={};
  TABELAS_NORMATIVAS.forEach(function(k){ var r=revisaoDe(k); if(r&&r.versao) o[k]=r.versao; });
  return o;
}

var NOME_TABELA={composicao:"Composição das estruturas",lista_modelo:"Lista de materiais — linhas",lista_tabelas:"Lista de materiais — tabelas de apoio",elektro:"Elektro — DIS-NOR-012",elektro_materiais:"Elektro — materiais",elektro_estruturas:"Elektro — estruturas",elektro_equivalencias:"Elektro — equivalência de estruturas",anexo1:"Anexo 1 — previsão de consumo",
  cabos_qt:"Cabos — queda de tensão",trafos:"Transformadores",luminarias:"Luminárias",
  empreendimentos:"Tipos de empreendimento",estruturas:"Estruturas por ângulo",tracao:"Tração de cabos — GED 3648",postes:"Postes — capacidade e geometria",estruturas_rc:"Estruturas da rede compacta",cintas_estruturas:"Cintas por estrutura",estruturas_sec:"Estrutura secundária",ged:"GED aplicável",ged3738:"GED 3738 — consumo",normas:"Normas técnicas",
  padroes:"Padrões de instalação",especificacoes:"Especificações técnicas",
  fornecedores_aprovados:"Fornecedores aprovados",cintas:"Diâmetro de poste e cintas",cabos:"Dados técnicos de cabos"};
function initials(n){ return (n||"?").split(/\s+/).slice(0,2).map(function(w){return w[0];}).join("").toUpperCase(); }

/* ==========================================================================
   CAMADA DE DADOS
   Duas implementações com a mesma interface. A API do servidor é a de produção;
   a outra atende a prévia publicada, que roda sem servidor próprio.
   ========================================================================== */
var Store = null;

function storeApi(){
  var token = null;
  try { token = sessionStorage.getItem("gpo_token"); } catch(e){}
  async function req(metodo, caminho, corpo){
    var op = { method:metodo, headers:{ "Content-Type":"application/json" } };
    if(token) op.headers.Authorization = "Bearer "+token;
    if(corpo!==undefined) op.body = JSON.stringify(corpo);
    var r = await fetch("/api/"+caminho, op);
    var d = null;
    try { d = await r.json(); } catch(e){}
    if(!r.ok) throw new Error((d&&d.erro)||("Erro "+r.status));
    return d;
  }
  function guardar(t){ token=t; try{ t?sessionStorage.setItem("gpo_token",t):sessionStorage.removeItem("gpo_token"); }catch(e){} }
  return {
    tipo:"api",
    async carregar(){ return await req("GET","estado"); },
    async primeiroAcesso(nome,login,senha){ var d=await req("POST","primeiro-acesso",{nome:nome,login:login,senha:senha}); guardar(d.token); return d.usuario; },
    async login(login,senha){ var d=await req("POST","login",{login:login,senha:senha}); guardar(d.token); return d.usuario; },
    async sair(){ try{ await req("POST","sair"); }catch(e){} guardar(null); },
    async salvarCatalogo(chave){ await req("PUT","catalogo/"+encodeURIComponent(chave), S.cat[chave]); },
    async salvarObra(o){ await req("PUT","obras/"+encodeURIComponent(o._id), o); },
    async excluirObra(id){ await req("DELETE","obras/"+encodeURIComponent(id)); },
    async salvarUsuario(u){ return await req("PUT","usuarios/"+encodeURIComponent(u._id), u); },
    async excluirUsuario(id){ await req("DELETE","usuarios/"+encodeURIComponent(id)); },
    async lerRegistro(){ try{ return await req("GET","registro"); }catch(e){ return []; } },
    async registrar(acao,alvo,detalhe){ try{ await req("POST","registro",{acao:acao,alvo:alvo,detalhe:detalhe}); }catch(e){} }
  };
}

function storePrevia(DB){
  var CAMINHO = { municipios:"catalog/municipios", materiais:"catalog/materiais", concessionarias:"catalog/concessionarias",
    fornecedores:"catalog/fornecedores", fabricantes:"catalog/fabricantes", unidades:"catalog/unidades",
    servicos:"catalog/servicos", normas:"normativas/normas", padroes:"normativas/padroes",
    especificacoes:"normativas/especificacoes", fornecedores_aprovados:"normativas/fornecedores_aprovados",
    anexo1:"normativas/anexo1", ged:"normativas/ged", ged3738:"normativas/ged3738", cintas:"normativas/cintas", cabos:"normativas/cabos",
    cabos_qt:"normativas/cabos_qt", trafos:"normativas/trafos", luminarias:"normativas/luminarias",
    empreendimentos:"normativas/empreendimentos", estruturas:"normativas/estruturas",
    tracao:"normativas/tracao", postes:"normativas/postes", estruturas_rc:"normativas/estruturas_rc",
    cintas_estruturas:"normativas/cintas_estruturas", estruturas_sec:"normativas/estruturas_sec",
    composicao:"normativas/composicao", lista_modelo:"normativas/lista_modelo", lista_tabelas:"normativas/lista_tabelas",
    precos_referencia:"catalog/precos_referencia", custos_padrao:"catalog/custos_padrao", documentos:"catalog/documentos" };
  var usuariosCache = [];
  return {
    tipo:"previa",
    async carregar(){
      var cats={}, obras=[], usuarios=[];
      await Promise.all(Object.keys(CAMINHO).map(async function(k){
        try{ var s=await DB.doc(CAMINHO[k]).get(); if(s.exists) cats[k]=s.data(); }catch(e){}
      }));
      try{ var o=await DB.collection("obras").get();
        obras=o.docs.map(function(d){ var x=Object.assign({},d.data()); x._id=d.id; return x; }); }catch(e){}
      try{ var u=await DB.collection("usuarios").get();
        usuarios=u.docs.map(function(d){ var x=Object.assign({},d.data()); x._id=d.id; return x; }); }catch(e){}
      usuariosCache=usuarios;
      return { catalogos:cats, obras:obras, usuarios:usuarios, totalUsuarios:usuarios.length,
               precisaPrimeiroAcesso:usuarios.length===0, sessao:null };
    },
    async primeiroAcesso(nome,login,senha){
      var u={_id:uid(),login:login,nome:nome,perfil:"admin",ativo:true,
             criadoEm:new Date().toISOString(),hash:await sha(login+":"+senha)};
      var b=Object.assign({},u); delete b._id;
      try{ await DB.doc("usuarios/"+u._id).set(b); }catch(e){}
      usuariosCache.push(u); S.usuarios=usuariosCache;
      return u;
    },
    async login(login,senha){
      var h=await sha(login+":"+senha), achou=null;
      usuariosCache.forEach(function(x){ if(x.login===login&&x.hash===h&&x.ativo!==false) achou=x; });
      if(!achou) throw new Error("Usuário ou senha não conferem.");
      return achou;
    },
    async sair(){},
    async salvarCatalogo(chave){ try{ await DB.doc(CAMINHO[chave]).set(S.cat[chave]); }catch(e){ toast("Falha ao gravar"); } },
    async salvarObra(o){ var b=Object.assign({},o); delete b._id;
      b.atualizadoEm=new Date().toISOString(); b.atualizadoPor=S.sess?S.sess.nome:"";
      try{ await DB.doc("obras/"+o._id).set(b); }catch(e){} },
    async excluirObra(id){ try{ await DB.doc("obras/"+id).delete(); }catch(e){} },
    async salvarUsuario(u){
      var rec=Object.assign({},u);
      if(rec.senha){ rec.hash=await sha(rec.login+":"+rec.senha); }
      delete rec.senha;
      var b=Object.assign({},rec); delete b._id;
      try{ await DB.doc("usuarios/"+rec._id).set(b); }catch(e){}
      var i=-1; usuariosCache.forEach(function(x,j){ if(x._id===rec._id) i=j; });
      if(i<0) usuariosCache.push(rec); else usuariosCache[i]=rec;
      return rec;
    },
    async excluirUsuario(id){ try{ await DB.doc("usuarios/"+id).delete(); }catch(e){}
      usuariosCache=usuariosCache.filter(function(x){return x._id!==id;}); },
    async lerRegistro(){
      try{ var l=await DB.collection("registro").orderBy("quando","desc").limit(200).get();
           return l.docs.map(function(d){ return d.data(); }); }catch(e){ return []; }
    },
    async registrar(acao,alvo,detalhe){
      if(!S.sess) return;
      try{ await DB.collection("registro").add({ quando:new Date().toISOString(), quem:S.sess.nome,
        login:S.sess.login, perfil:S.sess.perfil, acao:acao, alvo:alvo||"", detalhe:detalhe||"" }); }catch(e){}
    }
  };
}

async function criarStore(){
  if(window.claude && window.claude.use){
    try{ var db = await window.claude.use("db"); if(db) return storePrevia(db); }catch(e){}
  }
  return storeApi();
}

/* ---------- formatação ---------- */
var MINUSCULAS=["de","da","do","das","dos","e","em","no","na","nos","nas","a","o","as","os","ao","aos",
  "à","às","para","com","por","sob","sobre","entre","sem","um","uma"];
/* Siglas que ficam sempre em maiúsculas e algarismos romanos (Vista Alegre II).
   Num texto que não está todo em maiúsculas, a palavra digitada toda em
   maiúsculas fica como foi digitada: "RE Construções" não vira "Re" (homologação 11/12). */
var SIGLAS_TITULO=["re","spe","me","epp","eireli","s/a","s.a.","cpfl"];
var ROMANO_TITULO=/^(i{1,3}|iv|vi{0,3}|ix|xi{0,3}|xiv|xv|xx)$/;
/* Obras gravadas antes guardaram "Re Construções" e "Spe ... Ii". Ao carregar, os campos de
   nome passam de novo pela regra, e todos os relatórios já saem com RE, SPE e II, sem
   redigitar (16/12). A obra só grava assim na próxima vez que for salva. */
function nomesComSigla(o){
  if(!o) return o;
  // Só as siglas e os algarismos romanos sobem para maiúsculas; o resto fica como está gravado.
  var sobe=function(v){ return String(v).split(/(\s+)/).map(function(w,i,arr){
    var limpo=w.toLowerCase().replace(/[.,;:]+$/,""), antes=arr.slice(0,i).join("").trim();
    if(SIGLAS_TITULO.indexOf(limpo)>=0||(antes&&ROMANO_TITULO.test(limpo))) return w.toUpperCase();
    return w; }).join(""); };
  FD.forEach(function(s){ s.campos.forEach(function(c){
    if(c.fmt==="titulo"&&typeof o[c.k]==="string"&&o[c.k].trim()) o[c.k]=sobe(o[c.k]); }); });
  return o;
}
function titulo(s){
  if(!s) return s;
  var orig=String(s).trim().split(/\s+/), tudoMaiusc=String(s)===String(s).toUpperCase();
  var partes=String(s).toLowerCase().trim().split(/\s+/);
  return partes.map(function(p,i){
    var o=orig[i]||p, limpo=p.replace(/[.,;:]+$/,"");
    if(SIGLAS_TITULO.indexOf(limpo)>=0) return o.toUpperCase();
    if(i>0&&ROMANO_TITULO.test(limpo)) return o.toUpperCase();
    if(!tudoMaiusc&&/[A-ZÀ-Ý]{2,}/.test(o)&&o===o.toUpperCase()) return o;
    if(i>0&&MINUSCULAS.indexOf(p)>=0) return p;
    return p.replace(/^([a-zà-ÿ])/,function(c){ return c.toUpperCase(); })
            .replace(/([-'\u2019])([a-zà-ÿ])/g,function(_,s2,c){ return s2+c.toUpperCase(); });
  }).join(" ");
}
function mascara(valor,molde){
  var d=digitos(valor), fora=0, out="";
  for(var i=0;i<molde.length&&fora<d.length;i++){
    if(molde[i]==="0"){ out+=d[fora++]; } else { out+=molde[i]; }
  }
  return out;
}
var FORMATO={
  titulo:titulo,
  maiuscula:function(v){ return (v||"").toUpperCase().trim(); },
  minuscula:function(v){ return (v||"").toLowerCase().trim(); },
  cnpj:function(v){ return mascara(v,"00.000.000/0000-00"); },
  cpf:function(v){ return mascara(v,"000.000.000-00"); },
  cep:function(v){ return mascara(v,"00000-000"); },
  telefone:function(v){ var d=digitos(v);
    return d.length>10?mascara(v,"(00) 00000-0000"):mascara(v,"(00) 0000-0000"); },
  ie:function(v,obra){
    var uf=(obra&&(obra.ufEmp||obra.uf||obra.ufCli))||"";
    if(uf==="RS") return mascara(v,"000/0000000");
    return mascara(v,"000.000.000.000");
  }
};
function aplicarFormato(campo,valor,obra){
  if(!campo.fmt||valor===""||valor===null||valor===undefined) return valor;
  var f=FORMATO[campo.fmt];
  return f?f(valor,obra):valor;
}

/* ---------- validadores ---------- */
function digitos(s){ return (s||"").replace(/\D/g,""); }
function okCNPJ(v){ var c=digitos(v); if(c.length!==14||/^(\d)\1+$/.test(c)) return false;
  var t=c.length-2,d=c.substring(t),n=c.substring(0,t),s=0,p=t-7,i;
  for(i=t;i>=1;i--){ s+=n.charAt(t-i)*p--; if(p<2)p=9; }
  var r=s%11<2?0:11-s%11; if(r!=d.charAt(0)) return false;
  t=t+1; n=c.substring(0,t); s=0; p=t-7;
  for(i=t;i>=1;i--){ s+=n.charAt(t-i)*p--; if(p<2)p=9; }
  r=s%11<2?0:11-s%11; return r==d.charAt(1); }
function okCPF(v){ var c=digitos(v); if(c.length!==11||/^(\d)\1+$/.test(c)) return false;
  var s=0,i; for(i=0;i<9;i++) s+=parseInt(c.charAt(i))*(10-i);
  var r=(s*10)%11; if(r===10)r=0; if(r!=c.charAt(9)) return false;
  s=0; for(i=0;i<10;i++) s+=parseInt(c.charAt(i))*(11-i);
  r=(s*10)%11; if(r===10)r=0; return r==c.charAt(10); }
function okCEP(v){ return digitos(v).length===8; }
function okEmail(v){ return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v||""); }

/* ==========================================================================
   MOTOR DE ENGENHARIA
   Cada função reproduz uma regra da planilha de origem. São puras: recebem
   os valores e devolvem o resultado, sem tocar na tela nem no banco.
   ========================================================================== */

/* Arredondamento conforme a folha de dados (ARRED / TRUNCAR / para cima / para baixo). */
function cortar(v,funcao,casas){
  if(v===null||v===undefined||isNaN(v)) return 0;
  var f=Math.pow(10,casas===undefined?2:casas);
  switch(funcao){
    case "TRUNCAR": return Math.trunc(v*f)/f;
    case "ARREDONDAR.PARA.CIMA": return Math.ceil(v*f)/f;
    case "ARREDONDAR.PARA.BAIXO": return Math.floor(v*f)/f;
    default: return Math.round(v*f)/f;   // ARRED
  }
}
function trunc(v,casas){ return cortar(v,"TRUNCAR",casas); }

/* Demanda de um grupo de consumidores ligados ao mesmo transformador.

     kVA do grupo    = A × (Nx × kWh)^B
     kVA por consum. = A × (Nx × kWh)^B / Nx

   A e B são as constantes da concessionária, kWh é o consumo por lote e Nx é
   o número de consumidores do grupo. A diversidade está dentro do expoente B:
   quanto mais consumidores no mesmo transformador, menor a demanda de cada um.
   Por isso a demanda por consumidor não é constante da obra, é do grupo.

   Com tipos diferentes no mesmo transformador, Nx × kWh vira a soma dos kWh
   de todos eles, que é a mesma conta quando o tipo é um só.

   Nx são só os consumidores tipo 1 e tipo 2: a carga especial não entra na
   divisão (resposta do João de 17/10/26). A demanda usa 4 casas decimais,
   arredondadas, sem truncar; as casas da folha valem só para a queda. */
var CASAS_DEMANDA=4;
function arredDemanda(v){ return cortar(v,"ARRED",CASAS_DEMANDA); }
function demandaGrupo(ctx,n1,n2){
  var nx=(Number(n1)||0)+(Number(n2)||0);
  var vazio={nx:nx,kwhTotal:0,total:0,porConsumidor:0};
  if(!ctx||!nx||!ctx.constA||!ctx.constB) return vazio;
  var kwhTotal=(Number(n1)||0)*(ctx.kwh1||0)+(Number(n2)||0)*(ctx.kwh2||0);
  if(!kwhTotal) return vazio;
  var total=ctx.constA*Math.pow(kwhTotal,ctx.constB);
  return {nx:nx, kwhTotal:kwhTotal,
          total:arredDemanda(total),
          porConsumidor:arredDemanda(total/nx)};
}

/* Mesma conta, para quando só se quer o valor por consumidor. */
function demandaConsumidor(ctx,n1,n2){ return demandaGrupo(ctx,n1,n2).porConsumidor; }

/* Fator de potência e carregamento admissível, por tipo de empreendimento. */
function empreendimentoInfo(tipo){
  var l=items("empreendimentos"), r=null;
  l.forEach(function(x){ if(x.tipo&&tipo&&x.tipo.toLowerCase()===String(tipo).toLowerCase()) r=x; });
  return r;
}
function fatorPotencia(tipo){ var e=empreendimentoInfo(tipo); return e?e.fatorPotencia:1; }
/* Fator de potência dos cabos (parâmetros de cálculo da obra): escolhe a coluna
   fp 1 ou fp 0,92 da tabela Cabos, queda de tensão. Em branco, segue o fator do
   tipo de empreendimento, como antes. */
function fpCabosObra(o){
  var v=String((o&&o.fpCabos)||"").trim().replace(",",".");
  if(v==="1"||v==="0.92") return Number(v);
  return fatorPotencia(o&&o.tipoEmpreendimento);
}

/* Consumo da luminária, em kVA. */
function potenciaLuminaria(modelo){
  var r=0; items("luminarias").forEach(function(x){ if(x.modelo===modelo) r=x.consumo; });
  return r||0;
}

/* Coeficiente de queda de tensão do cabo (GED 3667 Tab. 4.1).
   Escolhido pela tensão nominal da rede e pelo fator de potência. */
function coefCabo(bitola,tensaoNominal,fp){
  var c=null; items("cabos_qt").forEach(function(x){ if(x.bitola===String(bitola)) c=x; });
  if(!c) return null;
  var faixa=Number(tensaoNominal)>275?"380":"220";
  var pot=Number(fp)===1?"1":"092";
  var v=c.coef[faixa+"_"+pot];
  return (v===null||v===undefined)?null:v;
}
function amperagemCabo(bitola){
  var r=null; items("cabos_qt").forEach(function(x){ if(x.bitola===String(bitola)) r=x.amperagem; });
  return r;
}

/* Vãos da rede secundária calculada: os que a queda de tensão percorre a partir
   do ponto de cada transformador (mesmo caminho de calcularCircuito). Só eles
   levam cabo secundário na lista, com a bitola do vão ou o cabo padrão da folha
   (homologação, 07/12/2026). Devolve {índice do vão em obra.trechos: trafo}. */
function vaosNaQueda(obra){
  var dentro={}, ts=obra.trechos||[];
  (obra.trafos||[]).forEach(function(tr){
    var raiz=tr&&tr.ponto?String(tr.ponto):null; if(!raiz) return;
    var viz={}, lst=[];
    ts.forEach(function(t,idx){
      if(String(t.trafo||"")!==String(tr.id)||!t.de||!t.para||t.classificacao==="PR"||t.classificacao==="M") return;
      var i=lst.length; lst.push(idx);
      var a=String(t.de), b=String(t.para);
      (viz[a]=viz[a]||[]).push({i:i,outro:b}); (viz[b]=viz[b]||[]).push({i:i,outro:a});
    });
    var no={}, usado={}, fila=[raiz]; no[raiz]=1;
    while(fila.length){
      var atual=fila.shift();
      (viz[atual]||[]).forEach(function(e){
        if(usado[e.i]) return; usado[e.i]=1;
        if(no[e.outro]) return;
        no[e.outro]=1; fila.push(e.outro); dentro[lst[e.i]]=String(tr.id);
      });
    }
  });
  return dentro;
}

/* ==========================================================================
   ELEKTRO (DIS-NOR-012)

   A Elektro muda só a queda de tensão. A demanda por consumidor sai da
   Tabela 17 pela quantidade de unidades do próprio trecho (as do meio mais as
   do fim e depois dele) e pelo tipo de consumidor, vezes o fator de projeção;
   o transformador sai da Tabela 19 e a queda unitária do cabo da Tabela 26.
   Tudo como a planilha QT-TR da Elektro enviada pelo João em 31/10/26.
   ========================================================================== */
function perfilConcessionaria(nome){ var c=concessionariaInfo(nome); return c&&c.perfil==="Elektro"?"Elektro":"CPFL"; }
/* A concessionária da obra manda: é escolhida antes de criar a obra e não
   muda. Obra antiga sem ela usa a do município. */
function perfilObra(obra){
  if(!obra) return "CPFL";
  if(obra.concessionaria) return perfilConcessionaria(obra.concessionaria);
  var mi=municipioInfo(obra.municipio);
  return perfilConcessionaria(mi?mi.concessionaria:null);
}
/* ---------- concessionária escolhida antes das obras ----------
   Fica lembrada por usuário só como conveniência; se o navegador não guardar,
   o sistema pergunta de novo. */
function concessionariasAtivas(){ return items("concessionarias").filter(function(c){ return c.ativo!==false; }); }
function concessionariaAtiva(){ return (S.rascunho&&S.rascunho.concessionaria)||S.concessionaria||null; }
function lembrarConcessionaria(nome){
  S.concessionaria=nome||null;
  try{ var k="gpo_conc_"+((S.sess&&S.sess.login)||""); if(nome) localStorage.setItem(k,nome); else localStorage.removeItem(k); }catch(e){}
}
function recuperarConcessionaria(){
  var nome=null;
  try{ nome=localStorage.getItem("gpo_conc_"+((S.sess&&S.sess.login)||"")); }catch(e){}
  S.concessionaria=concessionariasAtivas().some(function(c){ return c.nome===nome; })?nome:null;
}
// Obras da concessionária escolhida. As antigas sem concessionária aparecem em todas.
function obrasVisiveis(){ return S.obras.filter(function(o){ return !o.concessionaria||o.concessionaria===S.concessionaria; }); }
function ehElektro(obra){ return perfilObra(obra)==="Elektro"; }
function elkTabela(){ return cat("elektro")||{}; }
/* O Excel corta os 15 dígitos significativos antes de arredondar ou truncar. */
function elkLimpo(v){ return Number(Number(v).toPrecision(15)); }
function elkTrunc2(v){ return Math.trunc(elkLimpo(v*100))/100; }
function elkArred2(v){ var x=elkLimpo(v*100); return (x<0?-Math.round(-x):Math.round(x))/100; }
/* Linha da Tabela 17: a da menor quantidade que comporta as unidades, como o
   PROCX aproximado para cima da planilha. */
function elkLinhaDemanda(n){
  if(!(n>0)) return null;
  var l=(elkTabela().demanda||[]).slice().sort(function(a,b){ return Number(a.qtd)-Number(b.qtd); }), r=null;
  l.some(function(x){ if(Number(x.qtd)>=n){ r=x; return true; } return false; });
  return r;
}
function elkDemandaUC(n,tipo){
  var r=elkLinhaDemanda(n); if(!r||!tipo) return null;
  var v=r[tipo]; return (v===null||v===undefined||v==="")?null:Number(v);
}
function elkCoefCabo(bitola){
  var r=null; (elkTabela().cabos||[]).forEach(function(x){ if(String(x.bitola)===String(bitola)&&x.coef!==null&&x.coef!==undefined) r=Number(x.coef); });
  return r;
}
function elkFormacao(bitola){
  var r=null; (elkTabela().cabos||[]).forEach(function(x){ if(String(x.bitola)===String(bitola)) r=x.formacao; });
  return r;
}
/* Tabela 19: o menor transformador cujo limite comporta o carregamento. */
function elkTrafoPara(carreg){
  var l=(elkTabela().trafos||[]).slice().sort(function(a,b){ return Number(a.limite)-Number(b.limite); }), r=null;
  l.some(function(x){ if(Number(x.limite)>=carreg){ r={potencia:Number(x.potencia),limite:Number(x.limite)}; return true; } return false; });
  return r;
}
function elkLimiteDe(potencia){
  var r=null; (elkTabela().trafos||[]).forEach(function(x){ if(Number(x.potencia)===Number(potencia)) r=Number(x.limite); });
  return r;
}

/* Estrutura a partir do ângulo de aplicação entre trechos. */
function estruturaPorAngulo(angulo,nivel){
  var t=cat("estruturas"); if(!t) return null;
  var faixas=(nivel==="secundaria")?t.secundarias:t.primarias;
  var a=Number(angulo), r=null;
  (faixas||[]).forEach(function(f){ if(r===null&&a>=f.de&&a<=f.ate) r=f; });
  return r;
}

/* Contexto de cálculo da obra: tudo que não varia de ponto para ponto. */
function contextoCalculo(obra){
  var mi=municipioInfo(obra.municipio);
  var c=mi?constantesDe(mi):{constA:null,constB:null};
  var fp=fatorPotencia(obra.tipoEmpreendimento);
  var elk=ehElektro(obra);
  return {
    perfil: elk?"Elektro":"CPFL",
    elkTipo: elk?(obra.tipoConsumidorElk||null):null,
    elkFproj: elk&&Number(obra.fatorProjecao)>0?Number(obra.fatorProjecao):null,
    constA:c.constA, constB:c.constB,
    tensaoNominal: mi?mi.tensaoSecFF:null,
    tensaoFN: mi?mi.tensaoSecFN:null,
    tensaoPrim: mi?mi.tensaoPrimNominal:null,
    fatorPotencia: fp,
    fpCabos: fpCabosObra(obra),
    kwh1: consumoAnexo1(obra.atividadeT1,obra.ligacaoT1)||0,
    kwh2: consumoAnexo1(obra.atividadeT2,obra.ligacaoT2)||0,
    potLum1: potenciaLuminaria(obra.luminaria),
    potLum2: potenciaLuminaria(obra.luminaria2),
    // A planilha da Elektro trunca a queda em 2 casas, sem parâmetro.
    funcao: elk?"TRUNCAR":(obra.funcaoArred||"ARRED"),
    casas: elk?2:(obra.casasDecimais===undefined?2:Number(obra.casasDecimais)),
    limiteSec: Number(obra.qtMaxSec)||0,
    limiteIP: Number(obra.qtMaxIP)||0,
    caboSec: obra.caboSecundario||null,
    fatorCarreg: fatorCarregamento(obra),
    lotesTotais: Number(obra.lotesTotais)||0,
    lotesExistentes: Number(obra.lotesExistentes)||0
  };
}

/* Fator de carregamento admissível do transformador: KVAT = fator × KVAN.
   Vem do tipo de empreendimento, e a obra pode sobrescrever. */
function fatorCarregamento(obra){
  if(obra&&obra.fatorCarreg) return Number(obra.fatorCarreg);
  var e=empreendimentoInfo(obra&&obra.tipoEmpreendimento);
  if(e&&e.kvatAdmissivel) return Number(e.kvatAdmissivel);
  var t=cat("trafos");
  if(t&&t.fatores){
    var nucleo=/núcleo/i.test((obra&&obra.tipoEmpreendimento)||"");
    var f=nucleo?t.fatores["Núcleo habitacional"]:t.fatores["Loteamento"];
    if(f) return Number(f);
  }
  return 1.5;
}

/* Consumo estimado do loteamento, em kWh/mês. */
function consumoLoteamento(obra){
  var k1=consumoAnexo1(obra.atividadeT1,obra.ligacaoT1)||0;
  var k2=consumoAnexo1(obra.atividadeT2,obra.ligacaoT2)||0;
  return (Number(obra.qtdT1)||0)*k1 + (Number(obra.qtdT2)||0)*k2;
}

/* Carga de um ponto, em kVA.

   kvas é a demanda por consumidor do transformador que alimenta este ponto.
   Como ela depende de quantos consumidores existem no circuito inteiro, o
   valor chega pronto de calcularCircuito em vez de sair do contexto da obra. */
function cargaDoPonto(p,ctx,kvas){
  if(!p) return 0;
  var d=(kvas===undefined||kvas===null)?0:kvas;
  return ((Number(p.consT1)||0)+(Number(p.consT2)||0))*d
       + (Number(p.lumT1)||0)*ctx.potLum1
       + (Number(p.lumT2)||0)*ctx.potLum2
       + (Number(p.cargaEspecial)||0);
}

/* Consumidores e luminárias de um conjunto de pontos. */
function somarPontos(pontos){
  var t={consT1:0,consT2:0,lumT1:0,lumT2:0,cargaEspecial:0,especiais:0};
  (pontos||[]).forEach(function(p){
    t.consT1+=Number(p.consT1)||0; t.consT2+=Number(p.consT2)||0;
    t.lumT1+=Number(p.lumT1)||0;   t.lumT2+=Number(p.lumT2)||0;
    var ce=Number(p.cargaEspecial)||0;
    t.cargaEspecial+=ce; if(ce>0) t.especiais++;
  });
  return t;
}

/* Ponto de conexão (FT): não tem poste nem cintas, mas fecha trecho na queda. */
function ehConexao(p){ return !!p&&p.tipoPonto==="FT"; }

/* Sequência de nomes automáticos: A … Z, AA, AB … */
function letraSeq(n){ var s=""; n=n+1; while(n>0){ var r=(n-1)%26; s=String.fromCharCode(65+r)+s; n=Math.floor((n-1)/26); } return s; }

/* Percorre a rede de um transformador e monta os trechos da queda de tensão,
   como o formulário da concessionária.

   Um trecho junta vãos seguidos e termina no primeiro ponto que for:
   derivação (mais de uma saída), fim de linha, ponto de conexão FT, quebra
   manual, troca de bitola ou passagem entre rede secundária e iluminação
   pública. Assim o trecho tem um cabo só e um limite só.

     distribuída (C) = carga dos postes do meio do trecho
     acumulada   (D) = carga do ponto final + tudo o que vem depois dele
     total           = (C ÷ 2 + D) × comprimento ÷ 100, truncado em 2 casas

   A carga do poste do transformador não entra em trecho nenhum, só na
   demanda. Regras confirmadas pelo João em 17/10/26.

   Os nomes saem sozinhos: o transformador pelo número dele, os FT como FT1,
   FT2 e os demais finais de trecho com letras em sequência. A letra digitada
   no ponto, quando houver, vale no lugar da automática. */
/* Bitola automática pela queda de tensão (pedido do João, 16/12).
   Vão com bitola "auto" tem o cabo escolhido pelo sistema; vão com bitola escolhida
   fica como está; em branco continua sendo o cabo secundário da folha.
   Por transformador: todo vão automático começa no menor cabo multiplexado que pode
   usar (veja 17/12 abaixo; na Elektro, os da tabela dela). Enquanto alguma ponta passar da queda
   máxima da folha, sobe uma bitola no trecho do caminho até a pior ponta que mais
   pesa na queda; o cabo nunca aumenta indo do transformador para a ponta (os trechos
   automáticos antes dele sobem junto). Depois, cada vão volta uma bitola se a queda
   continua dentro: fica o menor cabo que serve. Se nem com o maior cabo ficar dentro,
   fica o maior e a queda aparece estourada, como em qualquer vão. O roteiro de cálculo da
   queda é o mesmo: muda só o cabo que entra nele.
   17/12 (João): o cabo de 35 mm² fica para a iluminação pública. Nos vãos de rede
   (Secundária e Primária e Secundária) a automática escolhe entre 50, 70 e 120 mm²; nos
   vãos só de iluminação pública (IP) começa no 35. Escolhido na mão, o 35 vale em qualquer vão. */
var CABOS_AUTO_CPFL=["35","50","70","120"], CABO_MIN_REDE=50;
function minCaboAuto(t,cand){
  if(t&&t.classificacao==="IP") return 0;
  for(var i=0;i<cand.length;i++) if((parseFloat(cand[i])||0)>=CABO_MIN_REDE) return i;
  return 0;
}
function candidatosCabo(obra){
  var ctx=contextoCalculo(obra);
  if(ctx.perfil==="Elektro")
    return (elkTabela().cabos||[]).filter(function(x){ return x.coef!==null&&x.coef!==undefined; })
      .sort(function(a,b){ return Number(b.coef)-Number(a.coef); }).map(function(x){ return String(x.bitola); });
  return CABOS_AUTO_CPFL.filter(function(b){ return coefCabo(b,ctx.tensaoNominal,ctx.fpCabos)!==null; });
}
function bitolaAutoCircuito(obra,trafoId,cand){
  var mapa={}, base=calcularCircuito(obra,trafoId,{auto:mapa}), tr=obra.trechos||[], pos={};
  cand.forEach(function(b,i){ pos[b]=i; });
  var ehAuto=function(vi){ return !!tr[vi]&&tr[vi].bitola==="auto"; }, minI=function(vi){ return minCaboAuto(tr[vi],cand); };
  base.trechos.forEach(function(g){ (g.vi||[]).forEach(function(vi){ if(ehAuto(vi)) mapa[vi]=cand[minI(vi)]; }); });
  if(!Object.keys(mapa).length) return mapa;
  // Árvore dos vãos a partir do transformador: pai e filhos de cada vão.
  var pai={}, filhos={};
  Object.keys(base.filhos||{}).forEach(function(k){ (base.filhos[k]||[]).forEach(function(c){
    (base.filhos[c.para]||[]).forEach(function(f){ pai[f._vi]=c._vi; (filhos[c._vi]=filhos[c._vi]||[]).push(f._vi); }); }); });
  var subirPais=function(vi,n){ var p=pai[vi], g=0; while(p!==undefined&&g++<1000){ if(ehAuto(p)&&pos[mapa[p]]<n) mapa[p]=cand[n]; p=pai[p]; } };
  var estado=function(m){ var r=calcularCircuito(obra,trafoId,{auto:m}), n=0, pior=0, fim={};
    r.trechos.forEach(function(g){ fim[g.para]={q:Number(g.quedaAcumulada)||0,lim:g.limite};
      if(g.excedeQueda){ n++; pior=Math.max(pior,g.quedaAcumulada-g.limite); } }); return {r:r,n:n,pior:pior,fim:fim}; };
  // A descida só vale se nenhuma ponta passa do limite por causa dela, nem piora uma que já passava.
  var naoPiora=function(a,b){ return Object.keys(b.fim).every(function(k){ var x=b.fim[k], y=a.fim[k];
    return !(x.lim>0&&x.q>x.lim)||(y&&x.q<=y.q+1e-9); }); };
  // 1) Sobe: pela pior ponta que ainda tem cabo automático para subir no caminho.
  for(var volta=0; volta<300; volta++){
    var e=estado(mapa), r=e.r, porFim={};
    if(!e.n) break;
    r.trechos.forEach(function(g){ porFim[g.para]=g; });
    var viol=r.trechos.filter(function(g){ return g.excedeQueda; }).sort(function(x,y){ return (y.quedaAcumulada-y.limite)-(x.quedaAcumulada-x.limite); });
    var sobe=function(vi){ return ehAuto(vi)&&pos[mapa[vi]]<cand.length-1; }, alvo=null;
    for(var j=0; j<viol.length&&!alvo; j++){
      var g=viol[j], passos=0;
      while(g&&passos++<1000){ if((g.vi||[]).some(sobe)&&(!alvo||(Number(g.queda)||0)>(Number(alvo.queda)||0))) alvo=g; g=g.de===r.raiz?null:porFim[g.de]; }
    }
    if(!alvo) break;
    alvo.vi.forEach(function(vi){ if(sobe(vi)){ mapa[vi]=cand[pos[mapa[vi]]+1]; subirPais(vi,pos[mapa[vi]]); } });
  }
  // 2) Desce: cada vão automático volta uma bitola se nenhuma ponta passa do limite por isso
  //    (nem piora uma que já passava) e se não fica menor que os vãos automáticos depois dele.
  var atual=estado(mapa), mudou=true, giros=0;
  while(mudou&&giros++<50){
    mudou=false;
    Object.keys(mapa).sort(function(x,y){ return Number(y)-Number(x); }).forEach(function(vi){
      var p=pos[mapa[vi]]; if(!(p>minI(vi))) return;
      var maxF=-1; (filhos[vi]||[]).forEach(function(f){ if(ehAuto(f)) maxF=Math.max(maxF,pos[mapa[f]]); });
      if(p-1<maxF) return;
      var m2=Object.assign({},mapa); m2[vi]=cand[p-1];
      var e2=estado(m2);
      if(naoPiora(atual,e2)){ mapa=m2; atual=e2; mudou=true; }
    });
  }
  return mapa;
}
var CACHE_AUTO={obra:null,ass:null,mapa:null,vale:false};
function bitolasAutomaticas(obra){
  if(!obra||!(obra.trechos||[]).some(function(t){ return t.bitola==="auto"; })) return {};
  if(CACHE_AUTO.obra===obra&&CACHE_AUTO.vale) return CACHE_AUTO.mapa;
  var ass=JSON.stringify(obra,function(k,v){ return /^(logoEmp|lumFig)/.test(k)?undefined:v; });
  if(!(CACHE_AUTO.obra===obra&&CACHE_AUTO.ass===ass)){
    var mapa={}, cand=candidatosCabo(obra);
    if(cand.length) (obra.trafos||[]).forEach(function(x){ var m=bitolaAutoCircuito(obra,x.id,cand); Object.keys(m).forEach(function(k){ mapa[k]=m[k]; }); });
    CACHE_AUTO={obra:obra,ass:ass,mapa:mapa};
  }
  // Dentro do mesmo redesenho a obra não muda: guarda até a próxima volta do navegador.
  CACHE_AUTO.vale=true; setTimeout(function(){ CACHE_AUTO.vale=false; },0);
  return CACHE_AUTO.mapa;
}
/* Cabo do vão para a lista, o esforço e os quadros: o escolhido, o automático ou o da folha. */
function bitolaVao(obra,t,i){
  if(!t) return obra.caboSecundario||"";
  if(t.bitola!=="auto") return t.bitola||obra.caboSecundario||"";
  if(t.classificacao!=="S"&&t.classificacao!=="P"&&t.classificacao!=="IP") return obra.caboSecundario||"";
  var m=bitolasAutomaticas(obra), k=i!==undefined&&i!==null?i:(obra.trechos||[]).indexOf(t);
  return m[k]||obra.caboSecundario||"";
}
/* kWh por lote do transformador: o do tipo 2 quando ele só tem consumidor tipo 2, os dois
   quando tem os dois tipos (homologação 11/12; na Queda de tensão, 16/12). html: com etiqueta. */
function kwhDoTrafo(ctx,n1,n2,html){
  n1=Number(n1)||0; n2=Number(n2)||0;
  var et=function(t){ return html?' <span class="pill">tipo '+t+"</span>":" (tipo "+t+")"; };
  if(n1&&n2) return num(ctx.kwh1,0)+et(1)+(html?" · ":" · ")+num(ctx.kwh2,0)+et(2);
  if(n2) return ctx.kwh2?num(ctx.kwh2,0)+et(2):"—";
  return ctx.kwh1?num(ctx.kwh1,0)+(n1?et(1):""):"—";
}
/* Poste em mais de um transformador (homologação 11/12): o poste no limite de dois
   circuitos, como o 74 com 4 consumidores no T5 e 3 no T7. Antes ele entrava inteiro
   nos dois e contava em dobro. Pela norma divide pela metade; a unidade que sobra vai
   para o transformador de menor número (a ordem da grade de transformadores). Na grade
   de Pontos dá para pôr tudo num transformador só (campo "divisao"). */
function trafosPorPonto(obra){
  var mapa={}, tr=(obra.trechos||[]).filter(function(t){ return t.de&&t.para&&t.classificacao!=="PR"&&t.classificacao!=="M"; });
  (obra.trafos||[]).forEach(function(x){
    if(!x.ponto) return;
    var viz={}; tr.forEach(function(t,i){ if(String(t.trafo||"")!==String(x.id)) return; var a=String(t.de), b=String(t.para);
      (viz[a]=viz[a]||[]).push(b); (viz[b]=viz[b]||[]).push(a); });
    var raiz=String(x.ponto), visto={}, fila=[raiz]; visto[raiz]=1;
    while(fila.length){ var u=fila.shift(); (viz[u]||[]).forEach(function(v){ if(!visto[v]){ visto[v]=1; fila.push(v); } }); }
    Object.keys(visto).forEach(function(k){ (mapa[k]=mapa[k]||[]).push(String(x.id)); });
  });
  return mapa;
}
function parteDoPonto(p,trafoId,lista){
  if(!p||!lista||lista.length<2) return p;
  var pos=lista.indexOf(String(trafoId)), n=lista.length; if(pos<0) return p;
  var r=Object.assign({},p), modo=String(p.divisao||"");
  if(modo&&lista.indexOf(modo)>=0){
    if(modo!==String(trafoId)){ r.consT1=0; r.consT2=0; r.lumT1=0; r.lumT2=0; r.cargaEspecial=0; }
    return r;
  }
  // Metade: a sobra de cada quantidade vai girando a partir do transformador de menor número.
  var reparte=function(ks){ var ini=0; ks.forEach(function(k){ var q=Math.max(0,Math.round(Number(p[k])||0)), base=Math.floor(q/n), resto=q%n;
    r[k]=base+(((pos-ini)%n+n)%n<resto?1:0); ini=(ini+resto)%n; }); };
  reparte(["consT1","consT2"]); reparte(["lumT1","lumT2"]);
  r.cargaEspecial=(Number(p.cargaEspecial)||0)/n;
  return r;
}
function calcularCircuito(obra,trafoId,opc){
  var ctx=contextoCalculo(obra);
  var pontos={}, filhos={}, cargas={};
  (obra.pontos||[]).forEach(function(p){ pontos[String(p.id)]=p; });
  // Vão só de primária não leva a rede secundária: fica fora da queda. O mergulho
  // também: é só o ramal subterrâneo primário (homologação, 07/12/2026).
  var trechos=(obra.trechos||[]).filter(function(t){
    return String(t.trafo||"")===String(trafoId) && t.de && t.para && t.classificacao!=="PR" && t.classificacao!=="M"; });

  var trafo=null; (obra.trafos||[]).forEach(function(x){ if(String(x.id)===String(trafoId)) trafo=x; });
  var raiz=trafo&&trafo.ponto?String(trafo.ponto):null;
  var ciclo=false;

  /* Primeiro passo: quais pontos pertencem a este transformador. A demanda por
     consumidor depende de quantos consumidores o circuito inteiro tem, então
     o conjunto precisa estar fechado antes de qualquer carga ser calculada.

     O sentido em que o trecho foi lançado (de/para) não importa: a rede é
     percorrida a partir do ponto do transformador e cada vão é virado para
     sair dele. Um vão que liga dois pontos já alcançados fecha um laço. */
  var viz={}, todos=obra.trechos||[];
  trechos.forEach(function(t,i){
    var a=String(t.de), b=String(t.para), vi=todos.indexOf(t);
    (viz[a]=viz[a]||[]).push({t:t,i:i,vi:vi,outro:b});
    (viz[b]=viz[b]||[]).push({t:t,i:i,vi:vi,outro:a});
  });
  var noCircuito={}, ordem=[], usado={};
  if(raiz){
    var fila=[raiz]; noCircuito[raiz]=1; ordem.push(raiz);
    while(fila.length){
      var atual=fila.shift();
      (viz[atual]||[]).forEach(function(e){
        if(usado[e.i]) return;
        usado[e.i]=1;
        if(noCircuito[e.outro]){ ciclo=true; return; }
        noCircuito[e.outro]=1; ordem.push(e.outro); fila.push(e.outro);
        (filhos[atual]=filhos[atual]||[]).push(Object.assign({},e.t,{de:atual,para:e.outro,_vi:e.vi}));
      });
    }
  }

  // Poste que também está em outro circuito entra só com a parte dele neste.
  var compart=trafosPorPonto(obra);
  ordem.forEach(function(k){ if(pontos[k]&&compart[k]&&compart[k].length>1) pontos[k]=parteDoPonto(pontos[k],trafoId,compart[k]); });
  var listaPontos=ordem.map(function(k){ return pontos[k]; }).filter(function(p){ return !!p; });
  var tot=somarPontos(listaPontos);
  var grupo=demandaGrupo(ctx,tot.consT1,tot.consT2);
  var kvas=grupo.porConsumidor;

  Object.keys(pontos).forEach(function(k){ cargas[k]=cargaDoPonto(pontos[k],ctx,kvas); });

  // Carga total a jusante de um ponto, incluindo a dele próprio.
  function jusante(ponto,pilha){
    var k=String(ponto);
    if(pilha[k]){ ciclo=true; return 0; }
    pilha[k]=1;
    var soma=cargas[k]||0;
    (filhos[k]||[]).forEach(function(t){ soma+=jusante(t.para,pilha); });
    delete pilha[k];
    return soma;
  }
  // Bitola "auto": a que a escolha automática pela queda de tensão deu (16/12).
  var autoMapa=null;
  var bitolaDe=function(t){
    if(t.bitola!=="auto") return t.bitola||ctx.caboSec;
    if(!autoMapa) autoMapa=(opc&&opc.auto)||bitolasAutomaticas(obra);
    return autoMapa[t._vi]||ctx.caboSec; };
  var ehIP=function(t){ return t.classificacao==="IP"; };
  var elk=ctx.perfil==="Elektro";
  /* Elektro: unidades, luminárias (kVA) e carga especial de um conjunto de pontos. */
  function elkSoma(lista){
    var r={uc:0,nLum:0,lum:0,esp:0};
    lista.forEach(function(k){ var p=pontos[k]; if(!p) return;
      r.uc+=(Number(p.consT1)||0)+(Number(p.consT2)||0);
      r.nLum+=(Number(p.lumT1)||0)+(Number(p.lumT2)||0);
      r.lum+=(Number(p.lumT1)||0)*ctx.potLum1+(Number(p.lumT2)||0)*ctx.potLum2;
      r.esp+=Number(p.cargaEspecial)||0; });
    return r;
  }
  function elkAbaixo(k,pilha,lista){
    if(pilha[k]) return lista;
    pilha[k]=1; lista.push(k);
    (filhos[k]||[]).forEach(function(t){ elkAbaixo(String(t.para),pilha,lista); });
    delete pilha[k];
    return lista;
  }
  /* Por que o trecho termina no ponto k, vindo pelo vão "entrada". */
  function motivoFim(k,entrada){
    var p=pontos[k], fs=filhos[k]||[];
    if(!fs.length) return "fim de linha";
    if(fs.length>1) return "derivação";
    if(ehConexao(p)) return "ponto de conexão";
    if(p&&p.quebraTrecho==="sim") return "quebra manual";
    if(String(bitolaDe(entrada)||"")!==String(bitolaDe(fs[0])||"")) return "troca de bitola";
    if(ehIP(entrada)!==ehIP(fs[0])) return "troca entre secundária e iluminação";
    return null;
  }

  var grupos=[];
  function descer(inicio,quedaAcum,pilha){
    if(pilha[inicio]){ ciclo=true; return; }
    pilha[inicio]=1;
    (filhos[inicio]||[]).forEach(function(t0){
      var t=t0, caminho=[inicio], vaos=[], visto={}, motivo=null, k=null;
      visto[inicio]=1;
      while(true){
        vaos.push(t); k=String(t.para);
        if(visto[k]||pilha[k]){ ciclo=true; motivo="laço"; caminho.push(k); break; }
        visto[k]=1; caminho.push(k);
        motivo=motivoFim(k,t);
        if(motivo) break;
        t=filhos[k][0];
      }
      var meio=caminho.slice(1,-1);
      var comp=vaos.reduce(function(s2,v){ return s2+(Number(v.comprimento)||0); },0);
      var bitola=bitolaDe(vaos[0]);
      var limite=ehIP(vaos[0])?ctx.limiteIP:ctx.limiteSec;
      var distrib, acumFim, mom, coef, queda, acum, tensao, corrente, amp, ek=null;
      if(elk){
        /* Elektro: a demanda por unidade é a do trecho, pela quantidade de
           unidades dele (meio + fim e depois), e não a do transformador. */
        var loc=elkSoma(meio), jus=elkSoma(motivo==="laço"?[k]:elkAbaixo(k,{},[]));
        var uct=loc.uc+jus.uc, dTab=elkDemandaUC(uct,ctx.elkTipo);
        var L=(uct>0&&dTab!==null&&ctx.elkFproj)?elkArred2(dTab*ctx.elkFproj):0;
        distrib=loc.uc*L+loc.lum+loc.esp;
        acumFim=elkTrunc2(jus.uc*L+jus.lum+jus.esp);
        mom=elkTrunc2((distrib/2+acumFim)*(comp/100));
        coef=elkCoefCabo(bitola);
        queda=(coef===null)?null:elkTrunc2(mom*coef);
        acum=(queda===null)?quedaAcum:elkTrunc2(quedaAcum+queda);
        tensao=null; corrente=0; amp=null;
        ek={uc1:loc.uc,lum1:loc.nLum,lumKva1:loc.lum,esp1:loc.esp,uc2:jus.uc,lum2:jus.nLum,lumKva2:jus.lum,esp2:jus.esp,
            uct:uct,dTab:dTab,fproj:ctx.elkFproj,L:L,formacao:elkFormacao(bitola)};
      } else {
        distrib=meio.reduce(function(s2,m){ return s2+(cargas[m]||0); },0);
        acumFim=motivo==="laço"?(cargas[k]||0):jusante(k,{});
        mom=trunc(((distrib/2+acumFim)*comp)/100,2);
        coef=coefCabo(bitola,ctx.tensaoNominal,ctx.fpCabos);
        queda=(coef===null)?null:cortar(mom*coef,ctx.funcao,ctx.casas);
        acum=(queda===null)?quedaAcum:cortar(quedaAcum+queda,ctx.funcao,ctx.casas);
        tensao=ctx.tensaoNominal?ctx.tensaoNominal-(ctx.tensaoNominal*acum/100):null;
        corrente=(tensao&&mom)?mom*1000/tensao/Math.sqrt(3):0;
        amp=amperagemCabo(bitola);
      }
      grupos.push({elk:ek,
        de:inicio, para:k, pontos:caminho, meio:meio, vaos:vaos.length, vi:vaos.map(function(v){ return v._vi; }), motivo:motivo,
        comprimento:comp, classificacao:vaos[0].classificacao||"S", bitola:bitola,
        cargaLocal:distrib, cargaJusante:acumFim, momento:mom,
        coef:coef, queda:queda, quedaAnterior:quedaAcum, quedaAcumulada:acum,
        tensao:tensao, corrente:corrente, amperagem:amp, limite:limite,
        excedeQueda:(queda!==null&&limite>0&&acum>limite),
        excedeCorrente:(amp&&corrente>amp),
        semCoeficiente:(coef===null&&!!bitola)
      });
      if(motivo!=="laço") descer(k,acum,pilha);
    });
    delete pilha[inicio];
  }
  if(raiz) descer(raiz,0,{});

  // Nomes: transformador, FT e letras na ordem em que os trechos aparecem.
  var nomes={}, usadas={}, nFT=0, nL=0;
  if(raiz) nomes[raiz]=String(trafo.id||"T");
  grupos.forEach(function(g){ var p=pontos[g.para]; if(p&&p.letra) usadas[String(p.letra).toUpperCase()]=1; });
  grupos.forEach(function(g){
    var k=g.para; if(nomes[k]) return;
    var p=pontos[k];
    if(p&&p.letra){ nomes[k]=String(p.letra).toUpperCase(); return; }
    if(ehConexao(p)){ nFT++; nomes[k]="FT"+nFT; return; }
    var l; do { l=letraSeq(nL++); } while(usadas[l]);
    nomes[k]=l;
  });
  var nome=function(k){ return nomes[k]||String(k); };
  grupos.forEach(function(g){ g.designacao=nome(g.de)+"-"+nome(g.para); });

  // cargas e filhos só saem para o croqui da impressão; não mudam conta nenhuma.
  return {trechos:grupos, ciclo:ciclo, ctx:ctx, raiz:raiz, nomes:nomes, alcancados:ordem,
          totais:tot, grupo:grupo, kvas:kvas, pontos:listaPontos.length,
          cargaTotal:raiz?jusante(raiz,{}):0, cargas:cargas, filhos:filhos};
}

/* Nome do ponto no relatório, como calcularCircuito monta. */
function letraPonto(p,id,ehRaiz){
  if(ehRaiz) return "T";
  if(p&&p.letra) return String(p.letra).toUpperCase();
  return String(id);
}

/* Demanda vista pelo transformador.

     diurna  = (Nx × kVAS) + cargas especiais
     noturna = diurna + luminárias

   A escolha do transformador e o carregamento olham a demanda noturna, que é
   a maior das duas. O fator de potência corrige a parcela dos consumidores. */
function demandaTrafo(obra,trafoId){
  var r=calcularCircuito(obra,trafoId), ctx=r.ctx, tot=r.totais;
  if(ctx.perfil==="Elektro") return demandaTrafoElk(r);
  var fp=ctx.fatorPotencia||1;
  var consumidores=((tot.consT1+tot.consT2)*r.kvas)/fp;
  var iluminacao=tot.lumT1*ctx.potLum1 + tot.lumT2*ctx.potLum2;
  var diurna=arredDemanda(consumidores+tot.cargaEspecial);
  var noturna=arredDemanda(diurna+iluminacao);
  return {totais:tot, grupo:r.grupo, kvas:r.kvas,
          diurna:diurna, noturna:noturna, iluminacao:iluminacao,
          demanda:noturna, ctx:ctx, pontos:r.pontos};
}

/* Elektro: carregamento do transformador pela Tabela 17 com todas as unidades
   dele, mais luminárias e cargas especiais; a potência sai da Tabela 19.
     carregamento = D(Nx, tipo) × fator de projeção × Nx + luminárias + especiais */
function demandaTrafoElk(r){
  var ctx=r.ctx, tot=r.totais;
  var n=tot.consT1+tot.consT2;
  var il=tot.lumT1*ctx.potLum1+tot.lumT2*ctx.potLum2;
  var dTab=n>0?elkDemandaUC(n,ctx.elkTipo):null;
  var pronto=!!(ctx.elkTipo&&ctx.elkFproj);
  var carreg=pronto?(dTab===null?0:dTab*ctx.elkFproj*n)+il+tot.cargaEspecial:0;
  return {perfil:"Elektro", totais:tot, grupo:r.grupo, kvas:null, n:n, dTab:dTab, fproj:ctx.elkFproj,
          iluminacao:il, carregamento:carreg, pronto:pronto, sugerido:pronto&&carreg?elkTrafoPara(carreg):null,
          diurna:null, noturna:carreg, demanda:carreg, ctx:ctx, pontos:r.pontos};
}

/* Menor transformador que comporta a demanda.

   KVAT = fator × KVAN é a potência admissível. O fator vem do tipo de
   empreendimento e pode ser sobrescrito na folha de dados. */
function dimensionarTrafo(demanda,tipoEmpreendimento,fatorObra){
  var t=cat("trafos"); if(!t||!demanda) return null;
  var fator=Number(fatorObra)||fatorCarregamento({tipoEmpreendimento:tipoEmpreendimento});
  var escolhido=null;
  (t.items||[]).forEach(function(x){
    var max=x.nominal*fator;
    if(escolhido===null&&demanda<=max) escolhido={nominal:x.nominal,maximo:max,fator:fator};
  });
  return escolhido;
}

/* Carregamento do transformador em %: demanda sobre a potência admissível. */
function carregamentoTrafo(demanda,nominal,fator){
  var f=Number(fator)||1.5, n=Number(nominal)||0;
  if(!n||!demanda) return null;
  var kvat=n*f;
  return {kvat:kvat, percentual:demanda/kvat*100, fator:f};
}

/* Corrente de linha do transformador, em ampères. */
function correnteTrafo(demanda,tensaoFF){
  var v=Number(tensaoFF)||0;
  if(!v||!demanda) return null;
  return demanda*1000/(Math.sqrt(3)*v);
}

/* Quantidade máxima de consumidores que o transformador comporta.
   Na planilha é "Qtd. Max. Cons. TP1": é o total, não o que ainda sobra.

   Como a demanda do grupo é A × (N × kWh)^B, o limite sai invertendo a conta
   em vez de dividir a sobra pela demanda de um consumidor: aquela divisão só
   valia quando a demanda por consumidor era fixa. */
function maxConsumidoresT1(obra,trafoId,potenciaNominal){
  var d=demandaTrafo(obra,trafoId), ctx=d.ctx;
  var fator=ctx.fatorCarreg;
  var max=potenciaNominal?Number(potenciaNominal)*fator
                         :(function(){ var a=dimensionarTrafo(d.demanda,obra.tipoEmpreendimento,fator);
                                       return a?a.maximo:null; })();
  if(!max||!ctx.constA||!ctx.constB||!ctx.kwh1) return null;
  var fp=ctx.fatorPotencia||1;
  var livre=max - d.totais.cargaEspecial - d.totais.lumT1*ctx.potLum1 - d.totais.lumT2*ctx.potLum2;
  if(livre<=0) return 0;
  var kwhMax=Math.pow(livre*fp/ctx.constA,1/ctx.constB);
  return Math.max(0,Math.floor(kwhMax/ctx.kwh1));
}

/* ==========================================================================
   ESFORÇO MECÂNICO (GED 3648)

   Cada vão que chega ao poste puxa o topo com a tração dos cabos que carrega.
   Essa tração é reduzida a uma força equivalente aplicada a 0,20 m do topo:

     F = tração × altura do cabo ÷ altura livre do poste

   As forças dos vãos são somadas duas a duas, pelo ângulo entre elas:

     R1 = √(F1² + F2² + 2·F1·F2·cos α)              α = ângulo vão 1–vão 2
     R2 = √(R1² + F3² + 2·R1·F3·cos β)              β = ângulo vão 2–vão 3 + ângulo entre R1 e F2
     R3 = √(R2² + F4² + 2·R2·F4·cos γ)              γ = ângulo vão 3–vão 4 + ângulo entre R2 e F3

   A resultante é a última que existir (F1, R1, R2 ou R3) e o poste é o de menor
   capacidade nominal cuja capacidade útil — nominal × tolerância — a comporta.
   Tudo segue a aba ESFORÇO MECÂNICO da planilha de origem, colunas CP a DJ, U e V.
   ========================================================================== */

/* Tração de projeto do cabo, em kgf, pela tabela da GED 3648.
   A planilha procura pela combinação cabo + UF + classe de tensão + vão básico. */
function tracaoCabo(tag,uf,kv,vao){
  if(tag===null||tag===undefined||tag==="") return null;
  var t=String(tag), r=null;
  items("tracao").some(function(x){
    if(String(x.tag)===t&&x.uf===uf&&Number(x.kv)===Number(kv)&&Number(x.vao)===Number(vao)){ r=x.tracao; return true; }
    return false;
  });
  return r;
}

/* Tag do cabo secundário multiplexado na GED 3648 a partir da bitola do trecho.
   16 mm² é 10, 25 é 20, 35 é 30, 50 é 50, 70 é 70, 120 é 120. O último dígito
   das tags (50, 51, 52) não muda a tração, então usamos a terminada em zero. */
function tagSecundario(bitola){
  if(bitola===null||bitola===undefined||bitola==="") return null;
  var alvo="SEC. "+String(bitola).trim()+"mm²", r=null;
  items("tracao").some(function(x){
    if(x.tipo==="1-MULTIPLEXADO"&&x.bitola===alvo&&/0$/.test(String(x.tag))){ r=String(x.tag); return true; }
    return false;
  });
  return r;
}

/* Cabos primários disponíveis na GED 3648 para a UF, a classe de tensão e o vão da obra. */
function cabosPrimariosGed(uf,kv,vao){
  var vistos={}, l=[];
  items("tracao").forEach(function(x){
    if(x.tipo==="1-MULTIPLEXADO") return;
    if(x.uf!==uf||Number(x.kv)!==Number(kv)||Number(x.vao)!==Number(vao)) return;
    if(vistos[x.tag]) return;
    vistos[x.tag]=1; l.push(x);
  });
  return l;
}

/* A folha de dados guarda o cabo primário pelo nome comercial. Quando ele é
   também uma tag da GED 3648 (E35, E70), serve direto; nos demais casos o
   projetista escolhe a tag na aba de esforço mecânico. */
function tagPrimarioDaFolha(cabo){
  if(!cabo) return null;
  var c=String(cabo).trim(), achou=false;
  items("tracao").some(function(x){ if(String(x.tag)===c){ achou=true; return true; } return false; });
  return achou?c:null;
}

/* A planilha testa "cabo de rede compacta" de dois jeitos: para a altura do
   poste olha o cabo junto com a classe de tensão (coluna T); para as regras de
   capacidade olha só o cabo (coluna V). Os dois testes ficam separados aqui. */
function ehCaboCompacto(tag,kv){
  var l=(cat("postes")&&cat("postes").cabosCompactos)||[];
  return l.some(function(x){ return String(x.tag)===String(tag)&&Number(x.kv)===Number(kv); });
}
function ehTagCompacta(tag){
  var l=(cat("postes")&&cat("postes").cabosCompactos)||[];
  return l.some(function(x){ return String(x.tag)===String(tag); });
}

/* Geometria do poste pela altura: engastamento, altura livre e altura dos cabos. */
/* Alturas do cadastro Postes, geometria: todas, ou só as que levam primário. */
function alturasPoste(soPrimario){
  var g=(cat("postes")&&cat("postes").geometria)||[];
  var l=g.filter(function(x){ return !soPrimario||(x.primario!==null&&x.primario!==undefined&&x.primario!==""); }).map(function(x){ return Number(x.altura); });
  if(!l.length) l=soPrimario?[11,12]:[9,10.5,11,12];
  return l.filter(function(a,i){ return a&&l.indexOf(a)===i; }).sort(function(a,b){ return a-b; });
}
function geometriaPoste(altura){
  var g=(cat("postes")&&cat("postes").geometria)||[], r=null;
  g.forEach(function(x){ if(Number(x.altura)===Number(altura)) r=x; });
  return r;
}

/* Capacidades nominais em ordem crescente, com a capacidade útil de cada uma. */
function capacidadesPoste(){
  return (((cat("postes")||{}).capacidades)||[]).map(function(c){
    return {nominal:Number(c.nominal), tolerancia:Number(c.tolerancia), util:Number(c.nominal)*Number(c.tolerancia)};
  }).sort(function(a,b){ return a.nominal-b.nominal; });
}

/* Menor capacidade cuja capacidade útil comporta a resultante.
   Na planilha é o PROCX da resultante na coluna V, devolvendo a coluna W. */
function capacidadeParaResultante(R){
  var r=null;
  capacidadesPoste().some(function(c){ if(R<=c.util+1e-9){ r=c; return true; } return false; });
  return r;
}
function capacidadeNominal(n){
  var r=null; capacidadesPoste().forEach(function(c){ if(c.nominal===Number(n)) r=c; }); return r;
}
function posteExiste(altura,nominal){
  var d=((cat("postes")||{}).disponiveis)||[], ok=false;
  d.forEach(function(x){ if(Number(x.altura)===Number(altura)&&(x.nominais||[]).indexOf(Number(nominal))>=0) ok=true; });
  return ok;
}
function nomePoste(altura,nominal){
  return String(altura).replace(".",",")+"/"+(Number(nominal)/100);
}

/* Contexto do esforço mecânico: o que vale para todos os postes da obra. */
function contextoMecanico(obra){
  var mi=municipioInfo(obra.municipio);
  var par=(cat("postes")&&cat("postes").parametros)||{};
  var uf=mi?mi.uf:null, kv=mi?mi.classe15_25:null, vao=Number(obra.vaoBasico)||null;
  return {
    uf:uf, kv:kv, vao:vao,
    caboPrim: obra.caboPrimarioMec||tagPrimarioDaFolha(obra.caboPrimario),
    alturaSec: Number(obra.alturaPosteSec)||Number(par.alturaSecundario)||9,
    alturaPrim: Number(obra.alturaPostePrim)||Number(par.alturaPrimario)||11,
    angMax9: Number(par.anguloMax9de200)||20
  };
}

/* Vãos que chegam ao poste, na ordem em que entram na conta.

   A planilha preenche os vãos primários primeiro (vão 1 recebe o primário se o
   poste tem ao menos um, vão 2 se tem dois, e assim por diante) e depois os só
   secundários. Mantemos essa ordem para os ângulos baterem com os da planilha.
   O trecho "Primária" da topologia carrega primário e secundário juntos, como o
   "Prim./Sec." da planilha; mergulho não puxa o poste. */
function vaosDoPoste(obra,pontoId,ctx){
  var id=String(pontoId), prim=[], sec=[], merg=[];
  var montar=function(t,i,lado,cl){
    var outro=lado==="de"?String(t.para):String(t.de);
    // "P" é primária e secundária no mesmo vão (Prim./Sec. da planilha); "PR" é
    // só a primária, com o neutro (Prim./Neutro da planilha).
    var temPrim=cl==="P"||cl==="PR";
    var soNeutro=cl==="N"||cl==="PR";
    var bitola=t.classificacao==="M"?(obra.caboSecundario||null):(bitolaVao(obra,t,i)||null);
    var tagSec=soNeutro?null:tagSecundario(bitola);
    // O neutro (A1/0, como se digita na coluna J da planilha) também puxa o poste.
    var v={indice:i, trecho:t, outro:outro, comprimento:Number(t.comprimento)||0, neutro:soNeutro, tagNeu:soNeutro?NEUTRO_TAG:null,
           prim:temPrim?ctx.caboPrim:null, temPrim:temPrim, bitola:bitola, sec:tagSec,
           semTagSec:(!tagSec&&!soNeutro&&!!bitola)};
    if(cl==="M") v.mergulho=true;
    (temPrim?prim:sec).push(v);
  };
  (obra.trechos||[]).forEach(function(t,i){
    if(!t.de||!t.para) return;
    var lado=String(t.de)===id?"de":(String(t.para)===id?"para":null);
    if(!lado) return;
    if(t.classificacao==="M"){ merg.push({t:t,i:i,lado:lado}); return; }
    montar(t,i,lado,t.classificacao);
  });
  /* Poste de mergulho (homologação, 07/12/2026): é fim de linha com primário e
     secundário. Com vão aéreo, o mergulho (enterrado) não puxa o poste; sem
     nenhum vão aéreo, o vão do mergulho conta como primário e secundário. */
  if(!prim.length&&!sec.length&&merg.length) montar(merg[0].t,merg[0].i,merg[0].lado,"P");
  return prim.concat(sec);
}

/* Faixa de deflexão da estrutura primária da rede compacta.

   Reproduz a chave da coluna DU: com um só vão primário é fim de linha; com dois,
   a faixa sai de |ângulo − 180|. Com três ou mais a planilha sempre cai na faixa
   zero, porque a condição dela é verdadeira sempre que há três primários — o
   comportamento foi mantido para o resultado bater com o da planilha. */
function faixaDeflexao(nPrim,anguloVao12){
  if(nPrim===1) return "FL";
  if(nPrim>=3) return "0";
  if(nPrim!==2) return null;
  if(anguloVao12===null||anguloVao12===undefined||anguloVao12==="") return null;
  var d=Math.abs(Number(anguloVao12)-180);
  if(d===0) return "0";
  if(d<=6) return "6";
  if(d<=30) return "30";
  if(d<=60) return "60";
  if(d<=135) return "135";
  return null;
}

/* Linha da tabela de estruturas da rede compacta para o poste: equipamento
   (coluna F do esforço), alteração (coluna G), vãos primários e deflexão. */
function estruturaCompacta(nPrim,faixa,equipamento,variante){
  if(!nPrim||!faixa) return null;
  var eq=equipamento?String(equipamento).replace(".",","):"X", va=variante||"X", r=null;
  items("estruturas_rc").some(function(x){
    if(x.equipamento===eq&&(x.variante||"X")===va&&x.primarios===nPrim&&String(x.faixa)===String(faixa)&&!x.igual){ r=x; return true; }
    return false;
  });
  return r;
}

/* ==========================================================================
   EQUIPAMENTO E ELOS DO POSTE (colunas F e G do esforço mecânico)

   F é o equipamento: a potência do transformador (vem do transformador do
   ponto), chave fusível (NBF, MBF, BBF, SBF…), chave faca (CFH, CFI),
   para-raios (PR), aterramento temporário (AT), calçada estreita (CE),
   transição (TRANS), entrada de cliente (MERG)… G tem dois usos: o número do
   elo fusível (6, 10, 15…) ou LD para lâmina desligadora, nos equipamentos
   com chave; ou a alteração da estrutura (H, HA, C, DOP; nos transformadores
   N, B, S, MA, NA, SA, BA), que escolhe outra linha da tabela.
   ========================================================================== */
function ehPotenciaTrafo(eq){ return /^(CE)?\d+(,\d+)?$/.test(String(eq||"")); }
function potenciaDoEquip(eq){ var m=String(eq||"").match(/^(?:CE)?(\d+(?:,\d+)?)$/); return m?Number(m[1].replace(",",".")):null; }
function equipamentoDoPoste(p,trafo){
  var e=String(p&&p.equipamento?p.equipamento:"").trim();
  if(e) return e;
  return trafo&&trafo.potencia?String(trafo.potencia).replace(".",","):"";
}
function eloDoPoste(p){ return String(p&&p.elo!==undefined&&p.elo!==null?p.elo:"").trim(); }
function eloNumerico(g){ return /^\d+([,.]\d+)?$/.test(String(g||"")); }
/* Na chave da tabela, elo (número) e LD não mudam a estrutura: entram como X. */
function varianteDoElo(g){ if(!g||eloNumerico(g)||g==="LD") return "X"; return g; }
/* Chave fusível e entrada de cliente pedem o elo (fórmula da coluna X). */
function pedeElo(eq){ return /BF$/.test(String(eq||""))||/MERG$/.test(String(eq||"")); }
/* Equipamentos da tabela, com a descrição da primeira linha de cada um. */
function equipamentosDisponiveis(){
  var vistos={}, l=[];
  items("estruturas_rc").forEach(function(x){
    var e=String(x.equipamento||"");
    // Transformador (potência ou CE+potência) só no poste do transformador.
    if(!e||e==="X"||/^\d/.test(e)||/^CE\d/.test(e)||vistos[e]) return;
    vistos[e]=1;
    l.push([e,e+" · "+String(x.descricao||"").replace(/ - (Â|A)NGULO.*$/i,"").replace(/ - /g,", ").toLowerCase()+" ("+(x.estrutura&&x.estrutura.CPFL||"")+")"]);
  });
  return l;
}
/* Alterações e elos aceitos para o equipamento do poste. */
function elosDisponiveis(eq){
  var l=[], vistos={};
  var chave=ehPotenciaTrafo(eq)?String(eq).replace(/^CE/,""):(eq||"X");
  items("estruturas_rc").forEach(function(x){
    var v=String(x.variante||"X");
    if(v==="X"||vistos[v]) return;
    if(String(x.equipamento)!==String(chave)&&!(ehPotenciaTrafo(eq)&&/^\d/.test(String(x.equipamento)))) return;
    vistos[v]=1;
    l.push([v,"Alteração "+v+" · "+(x.estrutura&&x.estrutura.CPFL||"")]);
  });
  if(pedeElo(eq)||/^CF/.test(String(eq||""))||/BF$/.test(String(eq||""))){
    [1,2,3,5,6,8,10,12,15,20,25,40,65].forEach(function(n){ l.push([String(n),"Elo "+n+(n<=5?"H":"K")]); });
    l.push(["LD","Lâmina desligadora"]);
  }
  return l;
}

/* Soma vetorial das forças dos vãos, exatamente como as colunas DC a DJ. */
function resultanteMecanica(F,ang){
  var F1=F[0]||0, F2=F[1]||0, F3=F[2]||0, F4=F[3]||0;
  var temR=ang[1]!==null&&ang[1]!==undefined&&ang[1]!=="";
  var temS=ang[2]!==null&&ang[2]!==undefined&&ang[2]!=="";
  var rad=function(g){ return g*Math.PI/180; };
  var acosG=function(x){ return Math.acos(Math.max(-1,Math.min(1,x)))*180/Math.PI; };
  var alfa=Number(ang[0])||0;
  var R1=F2===0?0:Math.sqrt(F1*F1+F2*F2+2*F1*F2*Math.cos(rad(alfa)));
  var beta=0;
  if(temR&&F1!==0&&F2!==0&&R1>0) beta=Number(ang[1])+acosG((R1*R1+F2*F2-F1*F1)/(2*R1*F2));
  var R2=(F3===0||!temR)?0:Math.sqrt(R1*R1+F3*F3+2*R1*F3*Math.cos(rad(beta)));
  var gama=0;
  if(temS&&F3!==0&&R2>0) gama=Number(ang[2])+acosG((R2*R2+F3*F3-R1*R1)/(2*F3*R2));
  var R3=(F4===0||!temS)?0:Math.sqrt(R2*R2+F4*F4+2*R2*F4*Math.cos(rad(gama)));
  // A resultante é a do último vão existente, como na coluna U.
  var R=null;
  if(F1!==0&&F2===0&&F3===0&&F4===0) R=F1;
  else if(F1!==0&&F2!==0&&F3===0&&F4===0) R=R1;
  else if(F1!==0&&F2!==0&&F3!==0&&F4===0) R=R2;
  else if(F1!==0&&F2!==0&&F3!==0&&F4!==0) R=R3;
  else if(F1===0&&F2===0&&F3===0&&F4===0) R=0;
  return {R:R, R1:R1, R2:R2, R3:R3, alfa:alfa, beta:beta, gama:gama};
}

/* Cálculo completo de um poste. */
function calcularPoste(obra,ponto,ctx){
  var p=ponto, id=String(p.id), alertas=[];
  var vaos=vaosDoPoste(obra,id,ctx);
  if(!vaos.length) return {id:id, ponto:p, vaos:[], vazio:true, alertas:[]};
  if(vaos.length>4) alertas.push("Mais de 4 vãos no poste: a conta considera só os 4 primeiros.");
  vaos=vaos.slice(0,4);
  var nPrim=vaos.filter(function(v){ return v.temPrim; }).length;
  var temSec=vaos.some(function(v){ return !!v.sec; });

  // Ângulos entre vãos. Com dois vãos e nada digitado, vale 180 (alinhados),
  // que é o padrão da planilha. Com três ou quatro, o ângulo precisa ser informado.
  var angs=[p.ang12,p.ang23,p.ang34].map(function(a){ return (a===""||a===undefined||a===null)?null:Number(a); });
  if(vaos.length===2&&angs[0]===null) angs[0]=180;
  var faltaAng=false;
  if(vaos.length>=2&&angs[0]===null){ faltaAng=true; alertas.push("Informe o ângulo entre o vão 1 e o vão 2."); }
  if(vaos.length>=3&&angs[1]===null){ faltaAng=true; alertas.push("Informe o ângulo entre o vão 2 e o vão 3."); }
  if(vaos.length>=4&&angs[2]===null){ faltaAng=true; alertas.push("Informe o ângulo entre o vão 3 e o vão 4."); }

  // Equipamento (coluna F): o transformador do ponto ou o escolhido na grade.
  // Elos e alterações (coluna G): elo da chave ou outra montagem da estrutura.
  var trafo=null;
  (obra.trafos||[]).forEach(function(t){ if(String(t.ponto)===id) trafo=t; });
  var equipamento=equipamentoDoPoste(p,trafo)||null;
  var elo=eloDoPoste(p), variante=varianteDoElo(elo);
  if(trafo&&equipamento&&potenciaDoEquip(equipamento)!==Number(trafo.potencia))
    alertas.push("Poste do transformador "+trafo.id+": o equipamento tem de ser a potência dele ("+num(trafo.potencia)+" kVA) ou CE"+
      String(trafo.potencia).replace(".",",")+" na calçada estreita.");
  if(!trafo&&ehPotenciaTrafo(equipamento))
    alertas.push("O equipamento "+equipamento+" é transformador, mas não há transformador neste ponto na aba de vãos.");
  if(pedeElo(equipamento)&&!elo)
    alertas.push("Informe o elo fusível do equipamento "+equipamento+" na coluna Elos e alterações.");

  // Estrutura primária da rede compacta e o que ela impõe ao poste.
  var compacto=nPrim>0&&!!ctx.caboPrim&&ehTagCompacta(ctx.caboPrim);
  var compactoKv=nPrim>0&&!!ctx.caboPrim&&ehCaboCompacto(ctx.caboPrim,ctx.kv);
  var faixa=null;
  if(nPrim>0){
    var eqs=String(equipamento||"");
    // Um vão primário com chave é interligação (INT); a derivação fim de linha
    // com chave (DFLBF) com dois primários entre 60° e 121° é fim de linha.
    if(nPrim===1&&(/BF$/.test(eqs)||/^CF/.test(eqs))) faixa="INT";
    else if(nPrim===2&&eqs==="DFLBF"&&angs[0]!==null){
      var dfl=Math.abs(Number(angs[0])+(angs[1]===null?0:Number(angs[1]))-180);
      faixa=(dfl<121&&dfl>60)?"FL":faixaDeflexao(nPrim,angs[0]);
    }
    else faixa=faixaDeflexao(nPrim,angs[0]);
  }
  var est=compacto?estruturaCompacta(nPrim,faixa,equipamento,variante):null;
  if(compacto&&!est&&(angs[0]!==null||nPrim===1)){
    if(equipamento||variante!=="X")
      alertas.push("Sem estrutura primária na tabela da rede compacta para "+(equipamento?"o equipamento "+equipamento:"o poste")+
        (variante!=="X"?" com a alteração "+variante:"")+", "+nPrim+" vão"+(nPrim>1?"s":"")+" primário"+(nPrim>1?"s":"")+
        " e deflexão "+(faixa==="FL"?"fim de linha":(faixa==="INT"?"de interligação":(faixa?"até "+faixa+"°":"fora das faixas")))+".");
    else alertas.push("Deflexão fora das faixas da rede compacta: sem estrutura primária na tabela.");
  }

  // Altura do poste: a escolhida no ponto ou a regra da planilha (coluna T).
  var alturaAuto;
  if(nPrim===0) alturaAuto=ctx.alturaSec;
  else if(ctx.alturaPrim>=12) alturaAuto=ctx.alturaPrim;
  else if(!compactoKv) alturaAuto=11;
  else alturaAuto=est?Number(est.altura):11;
  var altura=Number(p.alturaPoste)||alturaAuto;
  var geo=geometriaPoste(altura);
  if(!geo){ alertas.push("Altura de "+String(altura).replace(".",",")+" m sem geometria na tabela de postes."); }
  else if(nPrim>0&&!geo.primario)
    alertas.push("Poste de "+String(altura).replace(".",",")+" m não tem altura de primário na tabela: o primário não entra na força.");

  // Tração de cada cabo.
  var semTracao=[];
  var tr=function(tag){
    var v=tracaoCabo(tag,ctx.uf,ctx.kv,ctx.vao);
    if(v===null&&tag) semTracao.push(tag);
    return v;
  };
  if(nPrim>0&&!ctx.caboPrim) alertas.push("Escolha o cabo primário da GED 3648 nos parâmetros acima.");
  vaos.forEach(function(v){ if(v.semTagSec) alertas.push("A bitola "+v.bitola+" do vão "+v.trecho.de+"–"+v.trecho.para+" não tem tag de cabo multiplexado na GED 3648."); });

  // Estai cruzeta-poste ou poste-poste: soma a tração do cabo do estai à força do vão 1,
  // na altura do estai (coluna CU, termo da chave EE).
  var temEstai=(p.estai==="ECP"||p.estai==="EPP");
  var caboEstai=temEstai?(p.caboEstai||ctx.caboPrim):null;

  // Forças dos vãos, reduzidas ao topo.
  var especifico=p.calcEspecifico==="Sim";
  var F=[0,0,0,0], detalhe=[];
  if(geo){
    var hPrim=geo.primario||0;
    var hSec=geo.secundario-((Number(altura)===9&&temEstai&&caboEstai&&tracaoCabo(caboEstai,ctx.uf,ctx.kv,ctx.vao)!==null)?0.2:0);
    vaos.forEach(function(v,i){
      var tP=v.prim?tr(v.prim):null, tS=v.sec?tr(v.sec):(v.tagNeu?tr(v.tagNeu):null);
      var parcP=(tP===null)?0:hPrim/geo.livre*tP;
      var parcS=(tS===null)?0:hSec/geo.livre*tS;
      var parcE=0, tE=null;
      if(i===0&&temEstai&&caboEstai){ tE=tr(caboEstai); parcE=(tE===null)?0:geo.estai/geo.livre*tE; }
      var soma=parcP+parcS+parcE;
      // Cálculo específico: a tração é proporcional ao vão real sobre o vão básico (colunas J3/N1).
      var fator=(especifico&&ctx.vao)?v.comprimento/ctx.vao:1;
      F[i]=soma*fator;
      detalhe.push({tracaoPrim:tP, tracaoSec:tS, tracaoEstai:tE, parcPrim:parcP, parcSec:parcS, parcEstai:parcE, fator:fator, F:F[i]});
    });
  }
  if(semTracao.length){
    var lista=semTracao.filter(function(x,i){ return semTracao.indexOf(x)===i; }).join(", ");
    alertas.push("Sem tração na GED 3648 para "+lista+" com UF "+(ctx.uf||"—")+", "+(ctx.kv||"—")+
      " kV e vão básico de "+(ctx.vao||"—")+" m.");
  }

  // Sem o ângulo a composição não tem como ser feita: a planilha pede o valor
  // ("◄Insira") e não escolhe poste. Aqui a resultante fica em branco.
  var res=faltaAng?{R:null,R1:null,R2:null,R3:null,alfa:null,beta:null,gama:null}:resultanteMecanica(F,angs);

  // Escolha do poste, na ordem das condições da coluna V.
  var poste=null, regra="";
  var R=res.R;
  var calc=(R===null)?null:capacidadeParaResultante(R);
  if(R!==null&&!calc) alertas.push("Resultante de "+num(R,1)+" kgf acima do maior poste da tabela. Rever a estrutura ou estaiar.");
  var c200=capacidadeNominal(200), c400=capacidadeNominal(400);
  // Como as colunas J, L e N da planilha: o neutro conta como cabo secundário digitado.
  var cabS=function(v){ return v?(v.sec||v.tagNeu||null):null; };
  var sec1=cabS(vaos[0]), sec2=cabS(vaos[1]), sec3=cabS(vaos[2]);
  var doisSec=!!(sec1&&sec2&&!sec3);
  var desvio=angs[0]===null?null:Math.abs(angs[0]-180);
  var semAng23=angs[1]===null;
  var tem120=vaos.some(function(v){ return v.sec&&String(v.sec).slice(0,2)==="12"; });
  var ambos120=doisSec&&/^12[01]$/.test(String(sec1))&&/^12[01]$/.test(String(sec2));
  var minEst=est?Number(est.capacidadeMin):null;
  if(R!==null&&calc&&geo){
    if(doisSec&&altura===9&&desvio!==null&&desvio<=ctx.angMax9&&semAng23&&ambos120&&c200&&R<=c200.util){
      poste=200; regra="9 m com dois vãos de 120 mm² alinhados até "+ctx.angMax9+"°: 9/2.";
    } else if(doisSec&&altura===9&&desvio!==null&&desvio>ctx.angMax9&&semAng23&&c400&&R<=c400.util){
      poste=400; regra="9 m em ângulo acima de "+ctx.angMax9+"°: mínimo 9/4.";
    } else if(altura>=12&&c200&&R<=c200.util){
      // Postes acima de 12 m (13 m) seguem a regra do 12 m (João, respostas das partes 01 e 02).
      poste=400; regra=altura===12?"12 m: mínimo 400 daN.":fmtAltura(altura)+" m, regra do 12 m: mínimo 400 daN.";
    } else if((nPrim===0||!compacto)&&tem120&&calc.nominal===200){
      poste=400; regra="Secundário de 120 mm²: mínimo 400 daN.";
    } else if(nPrim>0&&!compacto){
      poste=calc.nominal; regra="Primário fora da rede compacta: capacidade calculada.";
    } else if(altura===9||nPrim===0){
      poste=calc.nominal; regra="Capacidade calculada pela resultante.";
    } else if(minEst!==null&&minEst>=calc.nominal){
      poste=minEst; regra="Mínimo da estrutura "+est.estrutura.CPFL+": "+minEst+" daN.";
    } else if(minEst!==null){
      poste=calc.nominal; regra="Capacidade calculada, acima do mínimo da estrutura.";
    }
  }
  if(poste&&!posteExiste(altura,poste))
    alertas.push("Não há poste de "+String(altura).replace(".",",")+" m com "+poste+" daN na tabela de postes disponíveis.");

  // Estrutura secundária pela regra da coluna X da planilha, ou a escolhida no poste.
  var sec=estruturaSecundaria(vaos,angs,ctx,trafo);
  var estSec=p.estruturaSecManual?nomeEstrutura(String(p.estruturaSecManual)):sec.estrutura;
  if(!p.estruturaSecManual&&sec.aviso) alertas.push(sec.aviso);

  return {id:id, ponto:p, vaos:vaos, nPrim:nPrim, angulos:angs, altura:altura, alturaAuto:alturaAuto,
          geo:geo, F:F, detalhe:detalhe, res:res, R:R, calc:calc, poste:poste,
          nome:poste?nomePoste(altura,poste):null, regra:regra, faixa:faixa,
          estruturaPrim:est?est.estrutura.CPFL:null, estruturaInfo:est, estruturaSec:estSec, estruturaSecInfo:sec,
          estruturaSecManual:!!p.estruturaSecManual, equipamento:equipamento, elo:elo, variante:variante, trafo:trafo,
          compacto:compacto, especifico:especifico, estai:temEstai?p.estai:null, caboEstai:caboEstai,
          alertas:alertas};
}

/* Todos os postes da obra que têm algum vão. */
function calcularEsforcos(obra){
  var ctx=contextoMecanico(obra);
  return {ctx:ctx, postes:(obra.pontos||[]).filter(function(p){ return !ehConexao(p); })
    .map(function(p){ return calcularPoste(obra,p,ctx); })
    .filter(function(r){ return !r.vazio; })};
}

/* ==========================================================================
   ESTRUTURA SECUNDÁRIA (coluna X da aba ESFORÇO MECÂNICO)

   1. Os cabos secundários dos vãos 1, 2 e 3 viram um código pela tabela MV:MZ.
      I quer dizer bitolas iguais, D diferentes, N vão sem cabo numérico
      (neutro); o dígito é o último da tag do cabo (50 ou 51, por exemplo).
   2. A deflexão é |ângulo 1–2 + ângulo 2–3 − 180|, em faixas: 0, até 45, até 90
      (e até 240, que a planilha também põe em 90). Com um vão só é FL.
   3. Código e faixa dão a estrutura pela tabela NS:NX.
   Com quatro vãos secundários a planilha não escolhe: pede a estrutura digitada.
   ========================================================================== */
/* Final da tag do secundário em cada vão, o dígito que a planilha pede para
   digitar na coluna J: 0 quando o cabo termina no poste (fim de linha, poste de
   transformador, ou o outro lado do poste é só neutro) e 1 quando o cabo passa
   pelo poste, inclusive na redução de bitola e na derivação. */
function finalSecundario(vaos,trafo){
  var fases=vaos.filter(function(v){ return !!v.sec; }).length;
  return (trafo||fases<2)?"0":"1";
}
function tagComSufixo(tag,suf){ return tag?String(tag).slice(0,-1)+suf:""; }
function faixaDeflexaoSec(nVaos,angs){
  if(nVaos===1) return "FL";
  if(angs[0]===null||angs[0]===undefined) return null;
  var d=Math.abs(Number(angs[0])+(angs[1]===null||angs[1]===undefined?0:Number(angs[1]))-180);
  if(d===0) return "0";
  if(d<=45) return "45";
  if(d<=90) return "90";
  if(d<=240) return "90";
  return null;
}
function estruturaSecundaria(vaos,angs,ctx,trafo){
  var tab=cat("estruturas_sec")||{}, conf=tab.configuracoes||[], ests=tab.estruturas||[];
  var temSec=vaos.some(function(v){ return !!v.sec||v.neutro; });
  if(!temSec) return {estrutura:null};
  var suf=finalSecundario(vaos,trafo);
  var cel=vaos.map(function(v){ return v.neutro?"N":(v.sec?tagComSufixo(v.sec,suf):""); });
  var nSec=cel.filter(Boolean).length;
  if(vaos[0]&&vaos[0].temPrim&&!cel[0])
    return {estrutura:null,aviso:"O vão 1 tem primário sem secundário: a planilha pede o cabo secundário desse vão."};
  if(nSec>=4)
    return {estrutura:null,aviso:"Quatro vãos secundários: a planilha pede a estrutura secundária digitada. Escolha na grade de postes."};
  // No poste do transformador os circuitos começam para os dois lados: a planilha põe ITA.ITA.
  if(trafo) return {estrutura:nomeEstrutura("ITA.ITA"),cabos:cel,codigo:"",faixa:"",final:suf,motivo:"Poste do transformador "+trafo.id+": ITA.ITA, como na planilha."};
  var chave=(cel[0]||"")+(cel[1]||"")+(cel[2]||"");
  var codigo=null;
  conf.some(function(c){ if(c.t1+c.t2+c.t3===chave){ codigo=c.codigo; return true; } return false; });
  var faixa=faixaDeflexaoSec(vaos.length,angs);
  if(!codigo) return {estrutura:null,cabos:cel,final:suf,aviso:"Combinação de cabos secundários "+cel.filter(Boolean).join(" · ")+" fora da tabela da planilha."};
  if(!faixa) return {estrutura:null,cabos:cel,codigo:codigo,final:suf,aviso:vaos.length>1?null:"Sem deflexão para a estrutura secundária."};
  var est=null;
  ests.some(function(e){ if(e.alteracao+e.t1+e.t2+e.t3+e.deflexao===""+codigo+faixa){ est=e.estrutura; return true; } return false; });
  if(!est) return {estrutura:null,cabos:cel,codigo:codigo,faixa:faixa,final:suf,aviso:"Código "+codigo+" com deflexão "+faixa+" fora da tabela de estruturas secundárias."};
  return {estrutura:est,cabos:cel,codigo:codigo,faixa:faixa,final:suf};
}

/* ==========================================================================
   CINTAS E SUPORTE DE TRANSFORMADOR (aba CINTAS E SUPORTE TRAFO)

   Cada poste gera até cinco chaves, todas com o tipo de poste na frente, como
   as colunas DN a DR da planilha: estrutura primária, estai cruzeta-poste,
   estai poste-poste, estrutura secundária e braço de iluminação pública.
   Cada chave aponta para as posições de cinta, medidas do topo. O diâmetro da
   cinta é o do poste naquele ponto: topo + distância × 0,02.
   ========================================================================== */
function estruturasSecundariasDisponiveis(){
  var vistos={}, l=[];
  items("cintas_estruturas").forEach(function(x){ if(x.tipo==="secundária"&&!vistos[x.estrutura]){ vistos[x.estrutura]=1; l.push(x.estrutura); } });
  return l.sort();
}
function linhaCinta(bitola,estrutura){
  estrutura=nomeEstrutura(estrutura);
  var r=null;
  items("cintas_estruturas").some(function(x){ if(x.bitola===String(bitola)&&x.estrutura===String(estrutura)){ r=x; return true; } return false; });
  return r;
}
/* Luminária do poste como a coluna AA monta: a do tipo 2 tem prioridade; com
   mais de uma vira "2x…", e aí a primeira letra não aponta braço nenhum. */
function luminariaDoPoste(obra,p){
  var n2=Number(p.lumT2)||0, n1=Number(p.lumT1)||0;
  if(n2>0) return (n2===1?"":n2+"x")+(obra.luminaria2||"");
  if(n1>0) return (n1===1?"":n1+"x")+(obra.luminaria||"");
  return "";
}
function cintasDoPoste(obra,r){
  var out={id:r.id, poste:r.nome, chaves:[], alertas:[], suportes:{}};
  if(!r.nome) return out;
  var bitola=r.nome;
  var pedidos=[];
  if(r.estruturaPrim) pedidos.push({tipo:"Estrutura primária",estrutura:r.estruturaPrim});
  if(r.estai) pedidos.push({tipo:r.estai==="ECP"?"Estai cruzeta a poste":"Estai poste a poste",estrutura:nomeEstrutura(r.estai)});
  if(r.estruturaSec) pedidos.push({tipo:"Estrutura secundária",estrutura:r.estruturaSec});
  var lum=luminariaDoPoste(obra,r.ponto);
  if(lum){
    var letra=lum.charAt(0);
    if(/[0-9]/.test(letra)) out.alertas.push("Mais de uma luminária no poste ("+lum+"): a planilha não traz cinta de braço para esse caso.");
    else pedidos.push({tipo:"Braço de iluminação pública",estrutura:letra,luminaria:lum});
  }
  var topo=null;
  items("cintas").forEach(function(x){ if(String(x.bitola)===bitola) topo=Number(x.diamTopo); });
  if(topo===null&&pedidos.length) out.alertas.push("Poste "+bitola+" sem diâmetro de topo no cadastro de cintas.");
  pedidos.forEach(function(q){
    var l=linhaCinta(bitola,q.estrutura);
    if(!l){ out.alertas.push("Sem cintas na tabela para "+bitola+" com "+q.estrutura+"."); return; }
    var cintas=(topo===null)?[]:l.posicoes.map(function(pos){
      var dia=topo+pos*conicidadePadrao();
      return {posicao:pos, diametro:dia, cinta:cintaPara(dia)};
    });
    Object.keys(l.suportes||{}).forEach(function(d){ out.suportes[d]=(out.suportes[d]||0)+Number(l.suportes[d]); });
    out.chaves.push({tipo:q.tipo, estrutura:q.estrutura, chave:bitola+q.estrutura, luminaria:q.luminaria||null,
                     cintas:cintas, suportes:l.suportes||{}});
  });
  return out;
}
/* Todas as cintas e suportes da obra, por poste e somados por diâmetro. */
function calcularCintas(obra){
  var mec=calcularEsforcos(obra);
  var postes=mec.postes.map(function(r){ return {esforco:r, cintas:cintasDoPoste(obra,r)}; });
  var porDiametro={}, suportes={};
  postes.forEach(function(x){
    x.cintas.chaves.forEach(function(k){ k.cintas.forEach(function(c){ porDiametro[c.cinta]=(porDiametro[c.cinta]||0)+1; }); });
    Object.keys(x.cintas.suportes).forEach(function(d){ suportes[d]=(suportes[d]||0)+x.cintas.suportes[d]; });
  });
  return {ctx:mec.ctx, postes:postes, porDiametro:porDiametro, suportes:suportes};
}

/* ==========================================================================
   LISTA DE MATERIAIS (aba LISTA DE MATERIAIS da planilha) — quantidades

   1. Cada poste vira uma linha com as estruturas montadas nele, como as
      colunas W a AH do esforço: poste, primária, secundária, engastamento,
      ramal, luminária, aterramento, estai e fly-tap. Contar cada nome dá a
      linha 4 da lista (2x, 3x e 4x na frente contam 2, 3 e 4 vezes).
   2. Quantidade de projeto de cada material = soma de (estruturas na obra ×
      quantidade do material na estrutura), pela tabela de composição, mais
      o que vem das contas próprias: cabos pelos vãos, alças, laços e
      conectores do secundário, terminais do transformador, cunha do ramal,
      espaçadores, cintas, suportes, postes, transformadores e elos.
   3. Quantidade final = o ajuste digitado, se houver; senão a de projeto.
      Quantidade para cotação = final + margem do grupo, para cima.
   ========================================================================== */
function tabLista(){ return cat("lista_tabelas")||{}; }
function parLista(){
  var p=tabLista().parametros||{}, n=function(v,d){ return (v===null||v===undefined||v===""||isNaN(Number(v)))?d:Number(v); };
  return {folgaSec:n(p.folgaSecundario,0.1), folgaPrim:n(p.folgaPrimario,0.05), rabicho:n(p.rabichoMetros,0.6),
          kgNeutro:n(p.neutroKgPorMetro,0.1457), lig1:n(p.ligacoesConjunto1,8), lig2:n(p.ligacoesConjunto2,17), perfIP:n(p.perfuracoesIP,2)};
}
/* ROUNDUP do Excel, depois de limpar o resíduo da conta em ponto flutuante. */
function arredCima(v){ var x=Number(Number(v).toPrecision(15)); return x<0?-Math.ceil(-x):Math.ceil(x); }
var LIGACAO_RABICHO="Rabichos", LIGACAO_CONECTOR="Conector de 4 derivações";
function ligacaoConsumidores(o){ return o&&o.ligacaoConsumidores===LIGACAO_CONECTOR?LIGACAO_CONECTOR:LIGACAO_RABICHO; }
var CABOS_PRIM_VALIDOS=["E35","1E35","E70","1E70","E150","1E150","E185","1E185"];
var NEUTRO_TAG="A1/0";

/* Quantas vezes o nome conta: "2xML100i" conta 2 vezes como ML100i. */
function contarNome(cont,nome,poste){
  if(nome===null||nome===undefined||nome===""||nome===0) return;
  var s=String(nome), m=s.match(/^([234])x(.+)$/), n=1;
  if(m){ n=Number(m[1]); s=m[2]; }
  s=nomeEstrutura(s);
  var c=cont[s]=cont[s]||{n:0,postes:[]};
  c.n+=n; c.postes.push(n>1?poste+" ("+n+"x)":poste);
}
function engastamentoDoPoste(nome){
  var r=null; (tabLista().engastamento||[]).some(function(x){ if(String(x.poste)===String(nome)){ r=x.engastamento; return true; } return false; });
  return r||null;
}
function afastamentoEspacador(est){
  var l=tabLista().afastamentos||[], r=null, demais=12;
  l.forEach(function(x){ if(String(x.estrutura)===String(est)) r=Number(x.afastamento); if(/DEMAIS/i.test(String(x.estrutura))) demais=Number(x.afastamento); });
  return r===null?demais:r;
}
function espacadoresNoVao(dist){
  var l=(tabLista().espacadores||[]).slice().sort(function(a,b){ return a.distancia-b.distancia; }), r=null;
  l.some(function(x){ if(Number(x.distancia)>=dist){ r=Number(x.espacadores); return true; } return false; });
  return r;
}
function cunhaDoRamal(tag){
  var r=null; (tabLista().cunhaRamal||[]).some(function(x){ if(Number(x.bitola)===Number(tag)){ r=x.conector; return true; } return false; });
  return r;
}
function eloDoTrafo(pot,tensao){
  var col=tensao<=11?"11":(tensao<23?"11,9":"23"), r=null;
  (tabLista().elosTrafo||[]).some(function(x){ if(Number(x.potencia)===Number(pot)){ r=x[col]; return true; } return false; });
  return r;
}
function terminalSubDe(bitola){
  var r=null; (tabLista().terminalSub||[]).some(function(x){ if(Number(x.bitola)===Number(bitola)){ r=x.terminal; return true; } return false; });
  return r;
}
function linhaTabela(lista,chave){ var r=null; (lista||[]).some(function(x){ if(x.chave===chave){ r=x; return true; } return false; }); return r; }

/* Linha do poste na planilha: as células J, L, N, P (secundário de cada vão),
   e o que sai delas — ramal, luminária, aterramento e as chaves de procura. */
function postePlanilha(obra,r,ctx,par,ligacao){
  var p=r.ponto, vaos=r.vaos||[], av=[];
  var suf=finalSecundario(vaos,r.trafo);
  var cel=[0,1,2,3].map(function(i){ var v=vaos[i]; if(!v) return ""; return v.neutro?NEUTRO_TAG:(v.sec?tagComSufixo(v.sec,suf):""); });
  var nums=cel.filter(function(c){ return /^\d+$/.test(c); }).map(Number);
  var eq=r.equipamento||"", G=r.elo||"";
  // Ramal (coluna AA): IP se todo o secundário é de 35 mm²; senão os conjuntos pelas ligações do ponto.
  var ramal=0, lig=(Number(p.consT1)||0)+(Number(p.consT2)||0);
  if(nums.length){
    var soIP=/^3/.test(cel[0])&&cel.slice(1).every(function(c){ return !c||/^3/.test(c); });
    if(soIP) ramal="IP";
    else if(lig<=par.lig1) ramal=1;
    else if(lig<=par.lig2) ramal=2;
    else av.push("Mais de "+par.lig2+" ligações no poste: fora de norma. O ramal fica sem conjunto (0), como na planilha.");
  }
  var lum=luminariaDoPoste(obra,p);
  // Engastamento (coluna Z): pelo tipo de poste; com chave sem elo a planilha não põe.
  var eng=(pedeElo(eq)&&!G)?null:(r.nome?engastamentoDoPoste(r.nome):null);
  // Aterramento (coluna AC), na ordem das condições da planilha.
  var ehTr=ehPotenciaTrafo(eq), primOk=r.nPrim>0&&CABOS_PRIM_VALIDOS.indexOf(String(ctx.caboPrim))>=0;
  var neutroSo=cel[0]===NEUTRO_TAG&&!cel[1]&&!cel[2]&&!cel[3];
  var fimCabo=cel.some(function(c){ return c==="30"||c==="50"||c==="70"||c==="120"; });
  var at="", porque="";
  if(pedeElo(eq)&&!G){ at=""; porque="equipamento com chave sem o elo"; }
  else if(!r.altura){ at=""; porque="poste sem altura"; }
  else if(["MERG","MERG2","CEMERG","CEMERG2","PR","NBF"].indexOf(eq)>=0){ at="APF"; porque="equipamento "+eq; }
  else if(ehTr&&primOk&&(r.nPrim===1||r.nPrim===2)){ at="APF"; porque="transformador com "+r.nPrim+" vão(s) primário(s)"; }
  else if((eq==="PR"||eq==="MERG"||eq==="AT"||ehTr)&&primOk&&r.nPrim===2){ at="AP"; porque="equipamento "+eq+" com dois vãos primários"; }
  else if((neutroSo||fimCabo)&&Number(r.altura)>9){ at="AP"; porque=(neutroSo?"vão 1 só de neutro":"cabo secundário termina no poste")+" e poste acima de 9 m"; }
  else if(neutroSo||fimCabo){ at="AS"; porque=neutroSo?"vão 1 só de neutro":"cabo secundário termina no poste"; }
  else if(lum){ at="AIP"; porque="poste com luminária"; }
  else { at=""; porque="nenhuma condição"; }
  // Chave das ferragens do secundário (alças, laços, conectores): estrutura + cabos dos vãos 1 a 3.
  var c3=function(c){ return !c?"":(/^\d+$/.test(c)?c:"N"); };
  // No poste do transformador a ITA.ITA procura a tabela como ITA (resposta do João, 07/12).
  var estSec=r.estruturaSec?String(r.estruturaSec):"", itaTrafo=!!(r.trafo&&estSec&&estSec===nomeEstrutura("ITA.ITA"));
  if(itaTrafo) estSec=nomeEstrutura("ITA");
  var chaveSec=estSec?estSec+c3(cel[0])+c3(cel[1])+c3(cel[2]):"";
  // Chave dos terminais do transformador.
  var conta=function(v){ return cel.filter(function(c){ return c===v; }).length; };
  var chaveTerm=ehTr?conta(NEUTRO_TAG)+NEUTRO_TAG+conta("30")+"30"+conta("50")+"50"+conta("70")+"70"+conta("120")+"120":"";
  // Cunha do ramal: um conector por conjunto, pela maior bitola, depois a segunda…
  var cunhas=[];
  if(typeof ramal==="number"&&ramal>0){
    var ord=nums.slice().sort(function(a,b){ return b-a; });
    for(var k=0;k<ramal;k++) if(ord[k]!==undefined){ var cn=cunhaDoRamal(ord[k]); if(cn) cunhas.push(cn); }
  }
  // Bitola dos rabichos (colunas EN e EO): a maior bitola do poste, 120 e 70 viram 70.
  var rabichos=[];
  if(ligacao===LIGACAO_RABICHO){
    var norm=cel.filter(function(c){ return /^\d+$/.test(c); }).map(function(c){ return /^3/.test(c)?35:Number(c.slice(0,-1)+"0"); })
      .sort(function(a,b){ return b-a; });
    var rb=function(b){ return (b===120||b===70)?70:(b===50?50:null); };
    if(norm.length&&rb(norm[0])) rabichos.push(rb(norm[0]));
    if(ramal!==1&&norm.length>1&&rb(norm[1])) rabichos.push(rb(norm[1]));
  }
  return {id:r.id, r:r, cel:cel, ramal:ramal, ligacoes:lig, lum:lum, eng:eng, at:at, atPorque:porque,
          chaveSec:chaveSec, itaTrafo:itaTrafo, chaveTerm:chaveTerm, cunhas:cunhas, rabichos:rabichos, equipamento:eq, elo:G, avisos:av};
}

/* Fly-tap: no ponto de conexão (FT) vale o escolhido na grade; sem escolha,
   FTP se chega primário e FTS se chega secundário (FTN se só neutro). */
function flyTapsDoPonto(obra,p){
  var prim=false, sec=false, neu=false;
  (obra.trechos||[]).forEach(function(t){
    if(String(t.de)!==String(p.id)&&String(t.para)!==String(p.id)) return;
    if(t.classificacao==="P"||t.classificacao==="PR") prim=true;
    if(t.classificacao==="P"||t.classificacao==="S"||t.classificacao==="IP") sec=true;
    if(t.classificacao==="N"||t.classificacao==="PR") neu=true;
  });
  var ftp=(p.flyTapPrim!==undefined&&p.flyTapPrim!==null)?(p.flyTapPrim==="nenhum"?"":p.flyTapPrim):(prim?"FTP":"");
  var fts=(p.flyTapSec!==undefined&&p.flyTapSec!==null)?(p.flyTapSec==="nenhum"?"":p.flyTapSec):(sec?"FTS":(neu?"FTN":""));
  return {ftp:ftp, fts:fts, autoPrim:prim?"FTP":"", autoSec:sec?"FTS":(neu?"FTN":"")};
}

/* Descrição como ela sai na obra: a classe de tensão e a tensão secundária
   entram nos nomes que a planilha monta por fórmula. */
function descricaoNaObra(desc,info){
  var d=String(desc||""), k=info&&info.classe;
  if(!k) return d;
  var m=d.match(/^Transf\. trif\. ([\d,]+)kVA-kV-$/);
  if(m){ var pot=Number(m[1].replace(",","."));
    return "Transf. trif. "+m[1]+"kVA-"+k+"kV-"+(info.ff&&info.fn?info.ff+"/"+info.fn+"V SPADE "+(pot>112.5?"04":"02")+" furos":""); }
  if(/^Pino haste aço p\/ isol\. - cruzeta aço$/.test(d)) return d+" "+({15:"194mm Ø 25mm",25:"224mm Ø 35mm",35:"234mm Ø 35mm"}[k]||"");
  if(/^Pino haste aço p\/ isol\. - cruzeta madeira$/.test(d)) return d+" "+({15:"294mm Ø 25mm",25:"324mm Ø 35mm",35:"344mm Ø 35mm"}[k]||"");
  if(/^Terminação contrátil a frio ext\. 16-95mm²$/.test(d)) return d+" "+({15:"8,7/15kV",25:"15/25kV",35:"20/35kV"}[k]||"");
  if(/^Cabo de alumínio protegido XLPE \d+mm² kV$/.test(d)&&info.prim) d=d.replace(/XLPE \d+mm²/,"XLPE "+String(info.prim).replace(/^1?E/,"")+"mm²");
  return d.replace(/ kV$/," "+k+"kV");
}

/* Linhas da lista: as do cadastro "Lista de materiais, linhas e origem" e, para nada
   se perder, mais duas origens automáticas.
   1. Material incluído numa composição de estrutura que não tem linha com origem
      "composição": entra na lista, na seção da linha que ele já tem ou na rede.
   2. Tipo de poste da obra (13/6, por exemplo) sem linha na lista: entra com o
      material "Poste de concreto circular 13/600 daN" do cadastro de materiais.
   Com os cadastros da planilha nenhuma das duas acontece; elas existem para as
   linhas e postes que o usuário incluir. */
function modeloEfetivoLista(porMat,X,catM,avisos){
  var base=items("lista_modelo"), cobre={}, temLinha={}, poste={};
  base.forEach(function(it){ temLinha[it.material]=it; if(it.composicao) cobre[it.material]=1;
    (it.extras||[]).forEach(function(e){ if(e.t==="poste") poste[e.poste]=1; }); });
  var out=base.map(function(it){
    if(!it.composicao&&porMat[it.material]) return Object.assign({},it,{composicao:true});
    return it; });
  var inserir=function(linha,depoisDe){
    var k=-1; out.forEach(function(x,i){ if(depoisDe(x)) k=i; });
    if(k<0) out.push(linha); else out.splice(k+1,0,linha); };
  Object.keys(porMat).forEach(function(mat){
    if(cobre[mat]||temLinha[mat]) return;
    if(!catM[mat]){ avisos.push("Material \""+mat+"\" da composição não existe no cadastro de materiais: fica fora da lista."); return; }
    inserir({material:mat,secao:"Rede de distribuição",composicao:true,arred:true,extras:[],auto:"composicao"},function(x){ return x.secao==="Rede de distribuição"; });
  });
  Object.keys(X).forEach(function(k){
    if(k.indexOf("poste_")!==0||!X[k].v) return;
    var tipo=k.slice(6); if(poste[tipo]) return;
    var pp=tipo.split("/"), alt=pp[0], cap=Number(String(pp[1]||"").replace(",","."))*100;
    var nome="Poste de concreto circular "+alt+"/"+cap+" daN";
    if(!catM[nome]){ avisos.push("Postes "+tipo+": sem linha na lista e sem o material \""+nome+"\" no cadastro de materiais. Cadastre o material (pode clonar um poste parecido) para ele entrar na lista."); return; }
    inserir({material:nome,secao:"Rede de distribuição",composicao:false,arred:false,extras:[{t:"poste",poste:tipo}],auto:"poste"},
      function(x){ return /^Poste de concreto/.test(x.material); });
  });
  return out;
}
function calcularListaPlanilha(obra){
  var par=parLista(), ligacao=ligacaoConsumidores(obra);
  var C=calcularCintas(obra), ctx=C.ctx, mi=municipioInfo(obra.municipio);
  var info={classe:mi?mi.classe15_25:null, ff:mi?mi.tensaoSecFF:null, fn:mi?mi.tensaoSecFN:null, prim:ctx.caboPrim,
            tensao:mi?Number(mi.tensaoPrimNominal):null};
  var avisos=[];
  var postes=C.postes.map(function(x){ return postePlanilha(obra,x.esforco,ctx,par,ligacao); });

  // 1. Estruturas da obra (linha 4 da lista).
  var cont={};
  postes.forEach(function(L){
    var r=L.r, id=String(r.id);
    contarNome(cont,r.nome,id); contarNome(cont,r.estruturaPrim,id); contarNome(cont,r.estruturaSec,id);
    contarNome(cont,L.eng,id); if(L.ramal==="IP") contarNome(cont,"IP",id);
    contarNome(cont,L.lum,id); contarNome(cont,L.at,id); contarNome(cont,r.estai,id);
  });
  var fts=(obra.pontos||[]).filter(ehConexao).map(function(p){ var f=flyTapsDoPonto(obra,p); f.id=String(p.id); return f; });
  fts.forEach(function(f){ contarNome(cont,f.ftp,f.id); contarNome(cont,f.fts,f.id); });

  // 2. Contas próprias.
  var X={}, add=function(k,v,origem){ var e=X[k]=X[k]||{v:0,de:[]}; e.v+=v; if(origem) e.de.push(origem); };
  // Cabos da rede aérea, pelos vãos.
  var porBitola={}, neutro=0, prim=0, semCabo={}, foraQueda=[], naQueda=vaosNaQueda(obra);
  (obra.trechos||[]).forEach(function(t,idx){
    var L=Number(t.comprimento)||0, cl=t.classificacao, rot=t.de+"–"+t.para;
    if(cl==="M"||!L) return;
    if(cl==="P"||cl==="PR"){ prim+=L; add("vaosPrim",L,rot+" "+L+" m"); }
    if(cl==="N"||cl==="PR"){ neutro+=L; add("vaosNeutro",L,rot+" "+L+" m"); }
    if(cl==="P"||cl==="S"||cl==="IP"){
      // Cabo secundário só na rede secundária calculada: o vão tem de estar na queda de
      // tensão de um transformador (homologação, 07/12/2026). Vão da rede primária lançado
      // como secundária, ou solto do circuito, não gera cabo, mesmo com bitola.
      if(naQueda[idx]===undefined){ foraQueda.push(rot+" ("+L+" m)"); return; }
      var b=String(bitolaVao(obra,t,idx)||"");
      if(["120","70","50","35"].indexOf(b)<0){ if(b) semCabo[b]=1; return; }
      porBitola[b]=(porBitola[b]||0)+L; add("vaos"+b,L,rot+" "+L+" m");
    }
  });
  Object.keys(semCabo).forEach(function(b){ avisos.push("Bitola "+b+" mm² nos vãos não tem cabo multiplexado na lista da planilha (120, 70, 50 e 35)."); });
  if(foraQueda.length) avisos.push(foraQueda.length+" vão"+(foraQueda.length>1?"s":"")+" com secundário fora da queda de tensão fic"+(foraQueda.length>1?"am":"a")+" fora do cabo secundário: "+
    foraQueda.slice(0,8).join(", ")+(foraQueda.length>8?"…":"")+". Se o vão tem rede secundária, ligue-o ao circuito de um transformador; se é só primária, use a classificação Primária.");
  var nRab={70:0,50:0};
  postes.forEach(function(L){ L.rabichos.forEach(function(b){ nRab[b]++; add("rabicho"+b,1,"poste "+L.id); }); });
  ["120","70","50","35"].forEach(function(b){
    var base=(porBitola[b]||0)*(1+par.folgaSec), rab=(nRab[b]||0)*par.rabicho*(1+par.folgaSec);
    X["cabo"+b]={v:arredCima(base+rab), base:porBitola[b]||0, rab:nRab[b]||0};
  });
  X.neutroM={v:arredCima(neutro*(1+par.folgaSec)), base:neutro};
  X.primario={v:arredCima(prim*(1+par.folgaPrim)*3), base:prim};
  // Espaçadores nos vãos primários.
  var espTot=0, espDe=[];
  (obra.trechos||[]).forEach(function(t){
    if(t.classificacao!=="P"&&t.classificacao!=="PR") return;
    var L=Number(t.comprimento)||0; if(!L) return;
    var estDe=function(id){ var p=null; (obra.pontos||[]).forEach(function(q){ if(String(q.id)===String(id)) p=q; });
      if(p&&ehConexao(p)) return "FT";
      var r=null; postes.forEach(function(x){ if(String(x.id)===String(id)) r=x.r; }); return r&&r.estruturaPrim?r.estruturaPrim:""; };
    var e1=estDe(t.de), e2=estDe(t.para), a1=afastamentoEspacador(e1), a2=afastamentoEspacador(e2);
    var util=Math.trunc(Number((L-a1-a2).toPrecision(15)));
    var n=espacadoresNoVao(util);
    if(n===null){ avisos.push("Vão primário "+t.de+"–"+t.para+" com "+util+" m úteis, além da tabela de espaçadores."); return; }
    espTot+=n+2; espDe.push({vao:t.de+"–"+t.para, L:L, e1:e1, e2:e2, a1:a1, a2:a2, util:util, n:n, total:n+2});
  });
  X.espacadores={v:espTot, de:espDe};
  // Alças, laços e conectores do secundário, pela estrutura e cabos de cada poste.
  var tabSec=tabLista().secundario||[], semSec=[];
  postes.forEach(function(L){
    if(!L.chaveSec) return;
    var lin=linhaTabela(tabSec,L.chaveSec);
    if(!lin){ semSec.push(L.id+" ("+L.chaveSec+")"); return; }
    Object.keys(lin.qtd||{}).forEach(function(k){ add("sec_"+k,Number(lin.qtd[k]),{poste:L.id,chave:L.chaveSec,qtd:Number(lin.qtd[k])}); });
  });
  // Sem linha na tabela a planilha também fica sem alças e laços no poste (IFERROR): a auditoria mostra quais.
  // Terminais do transformador.
  var tabTerm=tabLista().terminais||[];
  postes.forEach(function(L){
    if(!L.chaveTerm) return;
    var lin=linhaTabela(tabTerm,L.chaveTerm);
    if(!lin){ avisos.push("Poste "+L.id+": combinação de cabos "+L.chaveTerm+" sem linha na tabela de terminais do transformador."); return; }
    Object.keys(lin.qtd||{}).forEach(function(k){ add("term_"+k,Number(lin.qtd[k]),{poste:L.id,chave:L.chaveTerm,qtd:Number(lin.qtd[k])}); });
  });
  // Ramais: cunha, conectores de 4 saídas ou rabichos, perfuração para IP.
  postes.forEach(function(L){
    L.cunhas.forEach(function(cn){ add("cunha_"+cn,1,{poste:L.id,qtd:1}); });
    if(L.ramal===1) add("conj4",3,{poste:L.id,qtd:3,ramal:1});
    if(L.ramal===2) add("conj4",6,{poste:L.id,qtd:6,ramal:2});
    if(L.ramal==="IP") add("ramalIP",1,{poste:L.id,qtd:1});
    L.avisos.forEach(function(a){ avisos.push("Poste "+L.id+": "+a); });
  });
  // Postes, transformadores, elos e lâminas.
  var trafos=[];
  postes.forEach(function(L){
    var r=L.r;
    if(r.nome) add("poste_"+r.nome,1,{poste:L.id});
    if(ehPotenciaTrafo(L.equipamento)){
      var pot=potenciaDoEquip(L.equipamento); add("trafo_"+pot,1,{poste:L.id});
      var elo=eloDoTrafo(pot,info.tensao);
      trafos.push({poste:L.id,pot:pot,elo:elo});
      if(elo) add("eloTrafo_"+elo,3,{poste:L.id,qtd:3,pot:pot});
      else avisos.push("Transformador de "+num(pot)+" kVA no poste "+L.id+" sem elo na tabela para "+(info.tensao?num(info.tensao,1)+" kV":"a tensão do município")+".");
    }
    if(eloNumerico(L.elo)) add("elo_"+Number(String(L.elo).replace(",",".")),3,{poste:L.id,qtd:3});
    if(L.elo==="LD") add("lamina",3,{poste:L.id,qtd:3});
  });
  // Circuitos subterrâneos do transformador (colunas A a E do esforço).
  (obra.circuitosSub||[]).forEach(function(c,i){
    var comp=Number(c.comprimento)||0, q=Number(c.quantidade)||0, nome=c.nome||("circuito "+(i+1));
    if(c.fase){ add("cobre_"+c.fase,comp*q,{circuito:nome,comp:comp,q:q});
      var tf=terminalSubDe(c.fase); if(tf) add("termSub_"+tf,3*q,{circuito:nome,qtd:3*q,cabo:"fase "+c.fase}); }
    if(c.neutro){ var tn=terminalSubDe(c.neutro); if(tn) add("termSub_"+tn,q,{circuito:nome,qtd:q,cabo:"neutro "+c.neutro}); }
  });

  // Mergulho primário (homologação, 07/12/2026): cada vão "Mergulho" é um ramal
  // subterrâneo, no lugar do RAMAL SUBTERRÂNEO 01 a 04 da folha da planilha.
  // Comprimento do vão + 3%, para cima em 2 casas (ESFORÇO MECÂNICO, AZ3:BC3).
  var merg=[];
  (obra.trechos||[]).forEach(function(t){ var Lm=Number(t.comprimento)||0;
    if(t.classificacao==="M"&&Lm>0) merg.push({vao:t.de+"–"+t.para, comp:Lm, L:Math.ceil(Number((Lm*1.03*100).toPrecision(12)))/100, cabo:caboMergulho(t.bitola)}); });
  var semCaboM=merg.slice(0,4).filter(function(m){ return !m.cabo; }).map(function(m){ return m.vao; });
  if(semCaboM.length) avisos.push("Mergulho sem o cabo escolhido ("+semCaboM.join(", ")+"): escolha o cabo na coluna Bitola do vão. Sem ele, a linha sai como Cabo isolado para o mergulho.");
  if(merg.length>4) avisos.push(merg.length+" vãos de mergulho: a lista, como a planilha, tem linhas para 4 mergulhos. Do 5º em diante não entram.");

  // 3. Linhas da lista.
  var comp={}; items("composicao").forEach(function(e){ comp[e.estrutura]=e; });
  var porMat={};
  items("composicao").forEach(function(e){
    var c=cont[e.estrutura]; if(!c||!c.n) return;
    (e.materiais||[]).forEach(function(m){
      var q=Number(m.qtd)||0; if(!q) return;
      (porMat[m.material]=porMat[m.material]||[]).push({estrutura:e.estrutura,n:c.n,qtd:q,postes:c.postes});
    });
  });
  var catM={}; items("materiais").forEach(function(m){ catM[m.descricao]=m; });
  var margens=(cat("lista_modelo")&&cat("lista_modelo").margemCotacao)||{};
  var ajustes=(obra.lista&&obra.lista.ajustes)||{};
  var xv=function(k){ return X[k]?X[k].v:0; };
  var xd=function(){ var l=[]; for(var i=0;i<arguments.length;i++){ var k=arguments[i]; if(X[k]&&X[k].de) l=l.concat(X[k].de); } return l; };
  var linhas=modeloEfetivoLista(porMat,X,catM,avisos).map(function(it){
    var mat=it.material, cm=catM[mat]||null, partes=[], soma=0;
    if(it.composicao){
      var cs=porMat[mat]||[];
      var sc=cs.reduce(function(s,x){ return s+x.n*x.qtd; },0);
      if(cs.length) partes.push({tipo:"composicao",v:sc,itens:cs});
      soma+=sc;
    }
    var zera=false, ehMerg=false, rm=null;
    (it.extras||[]).forEach(function(e){
      var v=0, rot="", de=[];
      switch(e.t){
        case "cabo": v=xv("cabo"+e.bitola); rot="Cabo multiplexado "+e.bitola+" mm² pelos vãos, + "+num(par.folgaSec*100,0)+"%"+
          (X["cabo"+e.bitola]&&X["cabo"+e.bitola].rab?" e "+X["cabo"+e.bitola].rab+" rabicho(s) de "+num(par.rabicho,1)+" m":"");
          de=xd("vaos"+e.bitola).concat(xd("rabicho"+e.bitola).map(function(x){ return "rabicho no "+x; })); break;
        case "primario": v=xv("primario")*(e.fator||1); rot=e.fator?"Cabo primário da obra ÷ 3":"Vãos primários × 3 fases + "+num(par.folgaPrim*100,0)+"%"; de=xd("vaosPrim"); break;
        case "neutroKg": v=arredCima(xv("neutroM")*(e.fator||par.kgNeutro)); rot="Vãos de neutro + "+num(par.folgaSec*100,0)+"% = "+xv("neutroM")+" m × "+num(e.fator||par.kgNeutro,4)+" kg/m"; de=xd("vaosNeutro"); break;
        case "tabSec": v=xv("sec_"+e.col); rot="Ferragens do secundário, pela estrutura e cabos de cada poste"; de=xd("sec_"+e.col); break;
        case "cunhaRamal": v=xv("cunha_"+e.cn); rot="Cunha do ramal "+e.cn+", um por conjunto"; de=xd("cunha_"+e.cn); break;
        case "terminal": v=e.col==="M10"?(xv("term_M10X45")+xv("term_M10X60")+xv("term_M10X75")):xv("term_"+e.col); rot="Terminais do transformador";
          de=e.col==="M10"?xd("term_M10X45","term_M10X60","term_M10X75"):xd("term_"+e.col); break;
        case "terminalSub": v=xv("termSub_"+e.col); rot="Terminais dos circuitos subterrâneos"; de=xd("termSub_"+e.col); break;
        case "rabicho": v=ligacao===LIGACAO_RABICHO?xv("conj4")*(e.fator||1):0; rot="Ramais com rabicho (3 por conjunto"+(e.fator&&e.fator<1?", ÷ 3":"")+")"; de=xd("conj4"); break;
        case "conector4": v=(e.so==="conector"&&ligacao===LIGACAO_RABICHO)?0:xv("conj4"); rot="Conector de 4 derivações, 3 por conjunto de ramal"; de=xd("conj4"); break;
        case "perfIP": v=xv("ramalIP")*(e.fator||par.perfIP); rot="Ramal de iluminação pública × "+(e.fator||par.perfIP); de=xd("ramalIP"); break;
        case "espacadores": v=xv("espacadores"); rot="Espaçadores nos vãos primários"; de=(X.espacadores&&X.espacadores.de)||[]; break;
        case "trafos":
          trafos.forEach(function(t){ if((e.ate&&t.pot<=e.ate)||(e.acima&&t.pot>e.acima)) v+=e.fator; });
          rot="Transformadores "+(e.ate?"até "+e.ate:"acima de "+e.acima)+" kVA × "+e.fator; break;
        case "cinta": v=C.porDiametro[e.diametro]||0; rot="Cintas de "+e.diametro+" mm"; break;
        case "suporte": v=arredCima(C.suportes[e.diametro]||0); rot="Suporte de transformador "+e.diametro+" mm"; break;
        case "poste": v=xv("poste_"+e.poste); rot="Postes "+e.poste; de=xd("poste_"+e.poste); break;
        case "trafo": v=xv("trafo_"+e.potencia); rot="Transformadores de "+num(e.potencia)+" kVA"; de=xd("trafo_"+e.potencia); break;
        case "elo": v=xv("elo_"+e.numero); rot="Elo "+e.numero+" na coluna Elos e alterações, 3 por poste"; de=xd("elo_"+e.numero); break;
        case "eloTrafo": var nm=mat.replace(/^Elo fusível /,""); v=xv("eloTrafo_"+nm); rot="Elo dos transformadores, 3 por transformador"; de=xd("eloTrafo_"+nm); break;
        case "lamina": v=xv("lamina"); rot="LD na coluna Elos e alterações, 3 por poste"; de=xd("lamina"); break;
        case "cobreSub":
          var mm=mat.match(/flexível (\d+)mm² .* (AZCL|PT|VD)$/);
          if(mm){ v=xv("cobre_"+mm[1])*((mm[2]==="AZCL"||mm[2]==="VD")?1:3); }
          rot="Circuitos subterrâneos"; break;
        case "mergulho": ehMerg=true; break;
        case "tora": rot="Tora (a planilha multiplica por zero)"; break;
      }
      if(v) partes.push({tipo:e.t,v:v,rot:rot,extra:e,de:de});
      soma+=v;
    });
    if(ehMerg){
      rm=regraMergulho(mat,soma,merg,info.classe);
      if(!rm){ zera=true; soma=0; partes=[{tipo:"mergulho",v:0,rot:merg.length?"Sem este mergulho nos vãos: a linha fica zero":"Sem vão com a classificação Mergulho: as linhas do mergulho ficam zero"}]; }
      else {
        var compV=rm.usaComp?soma:0; partes=rm.usaComp?partes.filter(function(p){ return p.tipo==="composicao"; }):[];
        if(rm.total-compV) partes.push({tipo:"mergulhoVao",v:rm.total-compV,rot:rm.rot,de:rm.de});
        soma=rm.total;
      }
    }
    var projeto=it.arred?arredCima(soma):Number(Number(soma).toPrecision(15));
    var aj=ajustes[mat], temAj=aj!==undefined&&aj!==null&&aj!=="";
    var final=temAj?Number(aj):projeto;
    var grupo=cm?cm.grupo:"", mg=Number(margens[grupo]||0);
    return {material:mat, descricao:(rm&&rm.desc)||descricaoNaObra(mat,info), cad:cm, secao:it.secao, grupo:grupo, unidade:cm?cm.unidade:"",
            projeto:projeto, soma:soma, ajuste:temAj?Number(aj):null, final:final, margem:mg,
            cotacao:final?arredCima(final+final*mg):0, partes:partes, regra:it, mergulho:zera, auto:it.auto||null};
  });
  return {ctx:ctx, info:info, ligacao:ligacao, postes:postes, cont:cont, flyTaps:fts, extras:X, trafos:trafos,
          linhas:linhas, avisos:avisos, cintas:C, foraQueda:foraQueda};
}

/* ==========================================================================
   LISTA NO PADRÃO ELEKTRO (homologação parte 03)

   O roteiro de cálculo não muda: a lista sai do cálculo da planilha, como
   sempre, e na obra Elektro é convertida para os materiais da Elektro:
   1. Cada estrutura de cada poste (o nome que o esforço mecânico escolhe)
      vira o componente da Elektro pela tabela de equivalência (no
      secundário, pela bitola do cabo no poste) e entra com os materiais da
      ficha da Elektro, na coluna do tipo de poste da obra.
   2. Estrutura sem equivalência entra com a composição da planilha, com cada
      material trocado pelo código Elektro do cadastro de materiais.
   3. As contas próprias (cabos, postes, cintas, transformadores, elos,
      espaçadores, ramais…) entram com o material trocado pelo código Elektro.
      As ferragens do secundário pela tabela (alças, laços, conectores) saem
      dos postes cuja estrutura secundária virou componente da Elektro, que
      já traz as dela. A cinta "de diâmetro adequado" das fichas também fica
      de fora: as cintas vêm do cálculo de cintas por diâmetro.
   Material sem código Elektro continua na lista, com a descrição da planilha.
   ========================================================================== */
var BITOLAS_ELK=["35","50","70","120","misto"];
var POSTE_ELK=[["circular","Circular"],["duploT","Duplo T"],["madeira","Madeira"]];
function usaListaElektro(o){ return !!o&&ehElektro(o)&&o.padraoLista!=="CPFL"; }
function colunaPosteElk(o){ var c=o&&o.posteElk; return c==="duploT"||c==="madeira"?c:"circular"; }
var _elkCache={m:null,e:null,mapaM:{},mapaE:{},chave:{},porChave:{},cpflDe:{},vazio:[]};
function elkIndices(){
  // Pela versão vigente das tabelas (cat), como o resto do cálculo.
  var vz=_elkCache.vazio, im=(cat("elektro_materiais")||{}).items||vz, ie=(cat("elektro_estruturas")||{}).items||vz, ic=(cat("materiais")||{}).items||vz;
  if(_elkCache.m===im&&_elkCache.e===ie&&_elkCache.c===ic) return _elkCache;
  var mapaM={}, mapaE={}, nDesc={}, chave={}, porChave={}, cpflDe={};
  (im||[]).forEach(function(x){ mapaM[String(x.codigo)]=x; nDesc[x.descricao]=(nDesc[x.descricao]||0)+1; });
  // Chave da linha na lista: a descrição; com descrição repetida no cadastro, mais o código.
  (im||[]).forEach(function(x){ var k=nDesc[x.descricao]>1?x.descricao+" ("+x.codigo+")":x.descricao; chave[String(x.codigo)]=k; porChave[k]=x; });
  (ie||[]).forEach(function(x){ mapaE[String(x.componente)]=x; });
  (ic||[]).forEach(function(x){ var c=String(x.codigoElektro||"").trim(); if(c&&!cpflDe[c]) cpflDe[c]=x.descricao; });
  _elkCache={m:im,e:ie,c:ic,mapaM:mapaM,mapaE:mapaE,chave:chave,porChave:porChave,cpflDe:cpflDe,vazio:vz};
  return _elkCache;
}
/* Material da Elektro pela chave da linha da lista (para preço, grupo e cronograma). */
function materialElk(chave){ var I=elkIndices(), x=I.porChave[chave]; if(!x) return null;
  return Object.assign({},x,{_elk:true,_cpfl:I.cpflDe[String(x.codigo)]||null}); }
/* Bitola do secundário no poste, para a equivalência: 35, 50, 70, 120 ou misto (120 com 50 ou 70). */
function bitolaElkDe(cel){
  var b={}; (cel||[]).forEach(function(c){ if(!/^\d+$/.test(c)) return; b[/^3/.test(c)?35:Number(c.slice(0,-1)+"0")]=1; });
  if(b[120]&&(b[50]||b[70])) return "misto";
  return [120,70,50,35].filter(function(x){ return b[x]; }).map(String)[0]||"";
}
/* Componentes da Elektro de uma estrutura da planilha: [{comp,n}] ou null sem equivalência. */
function equivalenciaElk(tag,bitola){
  var l=items("elektro_equivalencias").filter(function(x){ return String(x.cpfl)===String(tag); });
  var r=l.filter(function(x){ return String(x.bitola||"")===String(bitola||""); })[0]||l.filter(function(x){ return !x.bitola; })[0];
  if(!r||!String(r.elektro||"").trim()) return null;
  var out=String(r.elektro).split("+").map(function(p){ var s=p.trim(), m=s.match(/^(\d+)\s*x\s*(.+)$/i);
    return m?{comp:m[2].trim(),n:Number(m[1])}:{comp:s,n:1}; }).filter(function(x){ return x.comp; });
  return out.length?{itens:out,linha:r}:null;
}
/* Código Elektro de um material da planilha. O cabo primário segue a bitola da obra. */
function codigoElkDe(mat,descNaObra){
  var m=String(descNaObra||"").match(/^Cabo de alumínio protegido XLPE (\d+)mm²/);
  if(m){ var I=elkIndices(), alvo={"35":"CABO AL PROT. 35MM2 - 15KV","50":"CABO AL PROT. 50MM2 - 15KV","70":"CABO AL PROT. 70MM2 - 15KV"}[m[1]], cod=null;
    if(alvo) Object.keys(I.mapaM).some(function(k){ if(I.mapaM[k].descricao===alvo){ cod=k; return true; } return false; });
    return cod; }
  var c=materialCad(mat); return c&&String(c.codigoElektro||"").trim()?String(c.codigoElektro).trim():null;
}
function secaoPorGrupoComp(g){
  g=String(g||"");
  if(/LUMIN/i.test(g)) return "Iluminação pública";
  if(/ENGASTAMENTO/i.test(g)) return "Concretagem de postes";
  if(/ATERRAMENTO TEMPOR/i.test(g)) return "Aterramento temporário";
  if(/MERGULHO/i.test(g)) return "Mergulho primário";
  return "Rede de distribuição";
}
function converterListaElektro(obra,L){
  var I=elkIndices(), col=colunaPosteElk(obra), avisos=L.avisos.slice();
  var secCpfl={}; items("lista_modelo").forEach(function(it){ if(!secCpfl[it.material]) secCpfl[it.material]=it.secao; });
  L.linhas.forEach(function(l){ if(!secCpfl[l.material]) secCpfl[l.material]=l.secao; });
  var comp={}; items("composicao").forEach(function(e){ comp[e.estrutura]=e; });
  var acc={}, ordem=[];
  // Soma v na linha do material: código Elektro ou, sem código, o material da planilha.
  var somar=function(codigo,cpflMat,descCpfl,v,secao,parte,extra){
    if(!v) return;
    var e=codigo?I.mapaM[codigo]:null, k=e?I.chave[codigo]:cpflMat;
    var a=acc[k];
    if(!a){ a=acc[k]={material:k, codigo:e?String(e.codigo):"", elk:e||null, cpfl:cpflMat||(e?I.cpflDe[String(e.codigo)]||null:null),
      descricao:e?e.descricao:(descCpfl||cpflMat), unidade:e?e.unidade:"", secao:secao, soma:0, partes:[], extras:[]}; ordem.push(k); }
    if(!a.cpfl&&cpflMat) a.cpfl=cpflMat;
    a.soma+=v;
    var ult=a.partes[a.partes.length-1];
    if(parte.tipo!=="extra"&&ult&&ult.tipo===parte.tipo&&ult.chave===parte.chave){ ult.v+=v; ult.itens=ult.itens.concat(parte.itens); }
    else a.partes.push(Object.assign({v:v},parte));
    if(extra) a.extras.push(extra);
  };
  // 1 e 2. Estruturas de cada poste e dos pontos de fly-tap.
  var grupos={}, ordemG=[], secMapeado={}, usadas={};
  var registrar=function(tag,poste,bitola,ehSec){
    if(tag===null||tag===undefined||tag===""||tag===0) return;
    var s=String(tag), mm=s.match(/^([234])x(.+)$/), n=1; if(mm){ n=Number(mm[1]); s=mm[2]; }
    if(/^\d+(,\d+)?\/\d+$/.test(s)) return; // tipo de poste: entra pela conta dos postes
    var eq=equivalenciaElk(s,bitola), chave=s+"|"+(eq?bitola:"");
    var g=grupos[chave];
    if(!g){ g=grupos[chave]={tag:s, bitola:eq?bitola:"", eq:eq, n:0, postes:[]}; ordemG.push(chave); }
    g.n+=n; g.postes.push(n>1?poste+" ("+n+"x)":poste);
    if(eq&&ehSec) secMapeado[poste]=1;
  };
  L.postes.forEach(function(P){
    var r=P.r, id=String(r.id), b=bitolaElkDe(P.cel);
    registrar(r.estruturaPrim,id,""); registrar(r.estruturaSec,id,b,true);
    registrar(P.eng,id,""); if(P.ramal==="IP") registrar("IP",id,"");
    registrar(P.lum,id,""); registrar(P.at,id,""); registrar(r.estai,id,"");
  });
  (L.flyTaps||[]).forEach(function(f){
    var bs={}; (obra.trechos||[]).forEach(function(t,ti){
      if(String(t.de)!==f.id&&String(t.para)!==f.id) return;
      if(t.classificacao==="P"||t.classificacao==="S"||t.classificacao==="IP"){ var x=String(bitolaVao(obra,t,ti)||""); if(x) bs[x==="30"?"35":x]=1; } });
    var b=bs["120"]&&(bs["50"]||bs["70"])?"misto":(["120","70","50","35"].filter(function(x){ return bs[x]; })[0]||"");
    registrar(f.ftp,f.id,""); registrar(f.fts,f.id,b);
  });
  var resumo=[];
  ordemG.forEach(function(chave){
    var g=grupos[chave];
    if(g.eq){
      var falta=[];
      g.eq.itens.forEach(function(it){
        var E=I.mapaE[it.comp]; if(!E){ falta.push(it.comp); return; }
        usadas[it.comp]=1;
        (E.materiais||[]).forEach(function(m){
          var q=Number(m[col])||0, cod=String(m.codigo); if(!q||cod==="CINTA") return;
          if(!I.mapaM[cod]) avisos.push("Componente "+it.comp+": material "+cod+" fora do cadastro de materiais da Elektro.");
          var cp=I.cpflDe[cod]||null;
          somar(I.mapaM[cod]?cod:null,cp,cod,g.n*it.n*q,secCpfl[cp]||"Rede de distribuição",
            {tipo:"elektro",chave:it.comp+"|"+g.tag,itens:[{estrutura:it.comp,cpfl:g.tag,bitola:g.bitola,n:g.n*it.n,qtd:q,postes:g.postes}]});
        });
      });
      if(falta.length) avisos.push("Equivalência de "+g.tag+(g.bitola?" ("+g.bitola+")":"")+": componente "+falta.join(", ")+" sem ficha nas estruturas da Elektro.");
      resumo.push({tag:g.tag, bitola:g.bitola, n:g.n, postes:g.postes, como:"elektro", componentes:g.eq.itens, conferido:!!g.eq.linha.conferido, falta:falta});
    } else {
      var e=comp[g.tag], mats=(e&&e.materiais)||[];
      mats.forEach(function(m){
        var q=Number(m.qtd)||0; if(!q) return;
        var cod=codigoElkDe(m.material,m.material);
        somar(cod&&I.mapaM[cod]?cod:null,m.material,m.material,g.n*q,secCpfl[m.material]||secaoPorGrupoComp(e.grupo),
          {tipo:"composicao",chave:"cpfl|"+g.tag,cpfl:m.material,itens:[{estrutura:g.tag,n:g.n,qtd:q,postes:g.postes,material:m.material}]});
      });
      resumo.push({tag:g.tag, bitola:"", n:g.n, postes:g.postes, como:mats.length?"cpfl":"vazia", componentes:[]});
    }
  });
  // 3. Contas próprias da planilha, com o material trocado pelo código Elektro.
  L.linhas.forEach(function(l){
    if(l.mergulho) return;
    var cod=codigoElkDe(l.material,l.descricao);
    l.partes.forEach(function(p){
      if(p.tipo==="composicao"||p.tipo==="mergulho") return;
      var v=p.v, de=p.de;
      if(p.tipo==="tabSec"){
        de=(p.de||[]).filter(function(d){ return !secMapeado[String(d.poste)]; });
        v=de.reduce(function(s,d){ return s+(Number(d.qtd)||0); },0);
      }
      somar(cod&&I.mapaM[cod]?cod:null,l.material,l.descricao,v,l.secao,{tipo:"extra",rot:p.rot,de:de,extra:p.extra,cpfl:l.material},p.extra);
    });
  });
  // Linhas: por seção, em ordem de descrição (como a relação do Proredis).
  var margens=(cat("lista_modelo")&&cat("lista_modelo").margemCotacao)||{};
  var ajustes=(obra.lista&&obra.lista.ajustes)||{};
  var semCodigo=[];
  var linhas=ordem.map(function(k){
    var a=acc[k], cc=a.cpfl?materialCad(a.cpfl):null, e=a.elk;
    if(!e) semCodigo.push(a.material);
    var soma=Number(Number(a.soma).toPrecision(15)), projeto=arredCima(soma);
    var aj=ajustes[k], temAj=aj!==undefined&&aj!==null&&aj!=="";
    var final=temAj?Number(aj):projeto;
    var grupo=e?(e.grupo||(cc?cc.grupo:"")):(cc?cc.grupo:""), mg=Number(margens[grupo]||0);
    var cad=e?{codigo:String(e.codigo),descricao:e.descricao,unidade:e.unidade,grupo:grupo,precoUnitario:e.precoUnitario,
      fabricante:cc?cc.fabricante:"",fornecedor:cc?cc.fornecedor:"",ged:String(e.codigo),elektro:true}:cc;
    return {material:k, descricao:a.descricao, codigo:a.codigo, cad:cad, secao:a.secao, grupo:grupo, unidade:e?e.unidade:(cc?cc.unidade:""),
            projeto:projeto, soma:soma, ajuste:temAj?Number(aj):null, final:final, margem:mg,
            cotacao:final?arredCima(final+final*mg):0, partes:a.partes, regra:{arred:true,extras:a.extras}, mergulho:false, auto:null,
            elektro:!!e, cpfl:a.cpfl};
  });
  var pos={}; SECOES_LISTA.forEach(function(s,i){ pos[s]=i; });
  linhas.sort(function(x,y){ return (pos[x.secao]-pos[y.secao])||String(x.descricao).localeCompare(String(y.descricao),"pt"); });
  var semEq=resumo.filter(function(x){ return x.como==="cpfl"; });
  if(semEq.length) avisos.push("Padrão Elektro: "+semEq.length+" estrutura"+(semEq.length>1?"s":"")+" sem equivalência na Elektro sa"+(semEq.length>1?"em":"i")+
    " com a composição da planilha ("+semEq.map(function(x){ return x.tag; }).join(", ")+"). Veja Tabelas normativas, Elektro, equivalência de estruturas.");
  if(semCodigo.length) avisos.push("Padrão Elektro: "+semCodigo.length+" materia"+(semCodigo.length>1?"is":"l")+" da planilha sem código Elektro, na lista com a descrição da planilha. Preencha o código Elektro no cadastro de materiais.");
  return Object.assign({},L,{linhas:linhas, avisos:avisos, padrao:"Elektro", linhasPlanilha:L.linhas,
    elektro:{coluna:col, estruturas:resumo, semCodigo:semCodigo, secMapeado:secMapeado}});
}
function calcularLista(obra){
  var L=calcularListaPlanilha(obra);
  if(usaListaElektro(obra)) L=converterListaElektro(obra,L);
  return escopoProjeto(obra).ip?L:listaSemIluminacao(L);
}
/* Cabos do mergulho, digitados no vão (coluna Bitola do vão "Mergulho"), como a
   tabela da planilha (TABELAS, BR3:BT8): código, cabo e terminal. */
var CABOS_MERGULHO=[["UA35","Cabo de alumínio isolado 35mm² EPR"],["UC35","Cabo de cobre isolado 35mm² EPR"],
  ["UA70","Cabo de alumínio isolado 70mm² EPR"],["UC70","Cabo de cobre isolado 70mm² EPR"],
  ["UA50","Cabo de alumínio isolado 50mm² EPR"],["UC50","Cabo de cobre isolado 50mm² EPR"]];
function caboMergulho(cod){ var r=null; CABOS_MERGULHO.forEach(function(x){ if(x[0]===String(cod||"")) r=x; }); return r; }
/* Linhas do mergulho primário, pelas fórmulas da planilha (LISTA DE MATERIAIS,
   linhas 288 a 304), com o comprimento de cada vão "Mergulho" + 3% no lugar do
   RAMAL SUBTERRÂNEO da folha. sc = soma das estruturas da obra nesta linha.
   Devolve null quando a linha fica zero. */
function regraMergulho(mat,sc,merg,classe){
  var M=merg.slice(0,4), n=M.length, sL=M.reduce(function(s,m){ return s+m.L; },0);
  var de=function(ms){ return ms.map(function(m){ return "Mergulho "+(merg.indexOf(m)+1)+": vão "+m.vao+", "+num(m.comp,2)+" m + 3% = "+num(m.L,2)+" m"; }); };
  var mk=String(mat).match(/mergulho 0?(\d)$/i), mm=mk?M[Number(mk[1])-1]:null;
  var tens={15:" 8,7/15kV",25:" 15/25kV",35:" 20/35kV"}[classe]||"";
  if(/^Cabo isolado para o mergulho/i.test(mat)){ if(!mm) return null;
    return {total:arredCima((sc+mm.L)*3), usaComp:true, de:de([mm]), desc:mm.cabo?mm.cabo[1]+tens:null,
      rot:"Mergulho "+mk[1]+" (vão "+mm.vao+"): (estruturas "+fmtQtd(sc)+" + "+num(mm.L,2)+" m) × 3 fases, para cima"}; }
  if(/^Terminal para o mergulho/i.test(mat)){ if(!mm) return null;
    return {total:arredCima(sc), usaComp:true, de:de([mm]), desc:mm.cabo?"Terminal dupla compr. cobre estanh. s/ janela "+mm.cabo[0].slice(-2)+"mm²":null,
      rot:"Mergulho "+mk[1]+" (vão "+mm.vao+"): terminais das estruturas"}; }
  if(!n) return null;
  if(/^Cabo de cobre flexível PVC 35mm²/i.test(mat))
    return {total:arredCima(sc+sL), usaComp:true, de:de(M), rot:"Estruturas "+fmtQtd(sc)+" + soma dos mergulhos "+num(sL,2)+" m, para cima"};
  if(/^Duto PEAD/i.test(mat)) return {total:arredCima(sL*3), usaComp:false, de:de(M), rot:"Soma dos mergulhos "+num(sL,2)+" m × 3, para cima"};
  if(/^Terminação contrátil/i.test(mat)) return {total:n*6, usaComp:false, de:de(M), rot:n+" mergulho"+(n>1?"s":"")+" × 6"};
  if(/^Terminal dupla compr/i.test(mat)) return {total:n*2, usaComp:false, de:de(M), rot:n+" mergulho"+(n>1?"s":"")+" × 2"};
  return null;
}
/* Projeto sem iluminação pública: a seção Iluminação pública sai da lista. */
function listaSemIluminacao(L){
  var n=L.linhas.filter(function(l){ return l.secao==="Iluminação pública"&&(l.final||l.projeto); }).length;
  return Object.assign({},L,{semIP:true,linhas:L.linhas.filter(function(l){ return l.secao!=="Iluminação pública"; }),
    avisos:(L.avisos||[]).concat(n?["Projeto sem iluminação pública: a seção Iluminação pública não entra na lista ("+n+" materia"+(n===1?"l":"is")+" com quantidade)."]:[])});
}

/* ==========================================================================
   CUSTOS E RESULTADO (entrega 3.2) — LISTA DE MATERIAIS colunas K a Y e
   aba CUSTOS DE SERVIÇOS da planilha

   Preço unitário = a menor cotação maior que zero entre os grupos de
   fornecedores considerados (colunas M a Y). Valor total = quantidade
   escolhida (de projeto ou para cotação) × preço. Valor do contrato =
   materiais + total de serviços. O total de serviços se divide em três
   notas (projeto, mão de obra, revenda de materiais), cada uma com os seus
   impostos; o resultado líquido desconta impostos, a nota de entrada dos
   materiais e os custos operacionais da equipe.
   ========================================================================== */
function custosPadrao(){ return cat("custos_padrao")||{}; }
var GRUPOS_COTACAO_PLANILHA=["MARGEM","DIVERSOS RE","DIVERSOS","POSTES","TRAFOS","LUMINÁRIAS","BRAÇOS IP","CABOS","CONECTORES","ISOL. ANCORAGEM","CHAVES","PÁRA-RAIOS","MAT. MERGULHO"];
function gruposCotacao(){ var g=custosPadrao().gruposCotacao; return (g&&g.length?g:GRUPOS_COTACAO_PLANILHA).slice(); }
function nCusto(v){ return (v===null||v===undefined||v===""||isNaN(Number(v)))?0:Number(v); }
function temValor(v){ return !(v===null||v===undefined||v===""||isNaN(Number(v))); }
/* TRUNC(v; 2) do Excel, limpando o resíduo de ponto flutuante antes e depois de × 100. */
function trunc2(v){ var x=Number(Number(v).toPrecision(15)); return Math.trunc(Number((x*100).toPrecision(15)))/100; }
/* ROUND do Excel: metade para longe do zero. */
function arredExcel(v,c){ var f=Math.pow(10,c||0), x=Number((Math.abs(v)*f).toPrecision(15)); return Math.sign(v)*Math.round(x)/f; }
function impostosDaNota(cu,chave){
  var cp=custosPadrao().impostos||{};
  var l=cu&&cu.impostos&&cu.impostos[chave];
  return (l||cp[chave]||[]).map(function(x){ return {imposto:x.imposto||"",aliquota:nCusto(x.aliquota)}; });
}
function inssDaObra(cu){ var c=cu&&cu.impostos; return c&&temValor(c.inss)?Number(c.inss):nCusto((custosPadrao().impostos||{}).inss); }
function calcularCustos(obra,L){
  L=L||calcularLista(obra);
  var cu=obra.custos||{}, grupos=gruposCotacao(), excl=cu.gruposExcluidos||[], cot=cu.cotacoes||{};
  var porCotacao=cu.totalizarPor==="cotacao";
  var ref={}; items("precos_referencia").forEach(function(x){ if(Number(x.preco)>0) ref[x.material]=Number(x.preco); });
  // Homologação parte 02: um preço por item (cu.precos). Sem ele, vale a menor das
  // cotações antigas por grupo de fornecedor, para as obras feitas antes não mudarem.
  // Preço automático (respostas do João): o do cadastro de materiais ou, sem ele, o de referência.
  // Obra com cotações no formato antigo continua com elas até o usuário trocar para automático.
  var precos=cu.precos||{}, legado=Object.keys(cot).some(function(m){ return grupos.some(function(g){ return Number((cot[m]||{})[g])>0; }); });
  var linhas=L.linhas.map(function(l){
    var q=cot[l.material]||(l.cpfl&&cot[l.cpfl])||{}, menor=null, grupo="";
    grupos.forEach(function(g){ var v=Number(q[g]); if(excl.indexOf(g)>=0||!(v>0)) return; if(menor===null||v<menor){ menor=v; grupo=g; } });
    var novo=temValor(precos[l.material])?Number(precos[l.material]):null;
    var mc=materialCad(l.material), cad=mc&&temValor(mc.precoUnitario)&&Number(mc.precoUnitario)>0?Number(mc.precoUnitario):null, rf=ref[l.material]||null;
    // Lista da Elektro: sem preço no cadastro da Elektro, vale o do material equivalente da planilha.
    if(l.cpfl&&l.cpfl!==l.material){ var mq=materialCad(l.cpfl); if(cad===null&&mq&&temValor(mq.precoUnitario)&&Number(mq.precoUnitario)>0) cad=Number(mq.precoUnitario); if(!rf) rf=ref[l.cpfl]||null; }
    var auto=legado?(menor||null):(cad!==null?cad:(rf>0?rf:null));
    var origem=novo!==null?"obra":(auto===null?"":(legado?"antigo":(cad!==null?"cadastro":"ref")));
    var qtd=porCotacao?l.cotacao:l.final, unit=novo!==null?novo:(auto||0);
    return {l:l, cot:q, unit:unit, grupo:novo!==null||!legado?"":grupo, precoNovo:novo, precoAuto:auto, origemPreco:origem, precoAntigo:menor, qtd:qtd, total:qtd*unit, ref:rf,
            categoria:categoriaMaterial(l.material,l.secao)};
  });
  var sub={}; SECOES_LISTA.forEach(function(s){ sub[s]=0; });
  linhas.forEach(function(x){ if(sub[x.l.secao]!==undefined) sub[x.l.secao]+=x.total; });
  SECOES_LISTA.forEach(function(s){ sub[s]=trunc2(sub[s]); });
  var materiais=trunc2(SECOES_LISTA.reduce(function(t,s){ return t+sub[s]; },0));
  var semPreco=linhas.filter(function(x){ return x.qtd&&!x.unit; });

  // Serviços: três notas fiscais.
  var sv=cu.servicos||{}, temServ=temValor(sv.total), D2=nCusto(sv.total);
  var pA=nCusto(sv.pctAssessoria), pM=nCusto(sv.pctMaoDeObra), pR=1-pA-pM;
  // Assessoria na compra de materiais (respostas do João): % sobre os materiais, somado ao valor
  // dos materiais a ser orçado e ao contrato. Fica fora das notas de serviço.
  var pctAssMat=nCusto(cu.pctAssessoriaMateriais), assMat=trunc2(materiais*pctAssMat);
  var nfProj=D2*pA, nfMO=D2*pM, nfRev=D2*pR;
  var impP=impostosDaNota(cu,"projeto").map(function(x){ return {imposto:x.imposto,aliquota:x.aliquota,valor:nfProj*x.aliquota}; });
  var impM=impostosDaNota(cu,"maoDeObra").map(function(x){ return {imposto:x.imposto,aliquota:x.aliquota,valor:nfMO*x.aliquota}; });
  var inss=inssDaObra(cu), equip=nCusto(cu.impostos&&cu.impostos.equipamentos);
  var vInss=nfMO*inss*(1-equip);
  var impR=impostosDaNota(cu,"revenda").map(function(x){ return {imposto:x.imposto,aliquota:x.aliquota,valor:nfRev*x.aliquota}; });
  var soma=function(l){ return l.reduce(function(s,x){ return s+x.valor; },0); };
  var totP=soma(impP), totM=soma(impM)+vInss, totR=soma(impR);
  var entrada=nCusto(sv.entradaMateriais);

  // Custos operacionais da equipe (linhas 42 a 62).
  var op=cu.operacionais||{};
  var nPostes=L.linhas.filter(function(l){ return (l.regra.extras||[]).some(function(e){ return e.t==="poste"; }); })
    .reduce(function(s,l){ return s+(Number(l.final)||0); },0);
  // Dias e viagens pela regra da planilha: 3 postes por dia, 2 viagens a cada 5 dias.
  var diasPl=arredExcel(nPostes/3,0), dias=diasPl, viagens=dias/5*2, pensao=nPostes/3;
  var o2={valorPoste:nCusto(op.valorPoste), combustivel:nCusto(op.combustivel), pedagio:nCusto(op.pedagio), marmitex:nCusto(op.marmitex),
          cafe:nCusto(op.cafe), diariaHotel:nCusto(op.diariaHotel), funcionarios:nCusto(op.funcionarios), projeto:nCusto(op.projeto),
          trt:nCusto(op.trt), engenheiro:nCusto(op.engenheiro), aluguelMes:nCusto(op.aluguelMes), mesesLocacao:nCusto(op.mesesLocacao),
          kmViagem:nCusto(op.kmViagem), combustivelKm:nCusto(op.combustivelKm), manutencaoPct:nCusto(op.manutencaoPct),
          almoco:temValor(op.almoco)?Number(op.almoco):nCusto(op.marmitex), jantar:temValor(op.jantar)?Number(op.jantar):nCusto(op.marmitex)};
  var mdo=o2.valorPoste*nPostes;
  // Custos rodoviários: combustível por km rodado (ou o valor por viagem antigo), pedágio e
  // manutenção em % do combustível + pedágio.
  var porKm=temValor(op.combustivelKm)&&o2.kmViagem>0;
  var combustivel=porKm?viagens*o2.kmViagem*o2.combustivelKm:viagens*o2.combustivel;
  var pedagio=viagens*o2.pedagio, manutencao=(combustivel+pedagio)*o2.manutencaoPct;
  var desloc=(!porKm&&!o2.manutencaoPct)?viagens*(o2.combustivel+o2.pedagio):combustivel+pedagio+manutencao;
  // Estadias: café, almoço e jantar por pessoa por dia; hotel por pessoa por noite; ou aluguel mensal.
  var refeicao=(temValor(op.almoco)||temValor(op.jantar))?dias*(o2.cafe+o2.almoco+o2.jantar)*o2.funcionarios:dias*(o2.marmitex*2+o2.cafe)*o2.funcionarios;
  var hotel=pensao*o2.diariaHotel*o2.funcionarios, aluguel=o2.aluguelMes*o2.mesesLocacao;
  var estadia=pensao*o2.diariaHotel*o2.funcionarios+o2.aluguelMes*o2.mesesLocacao;
  var operacionais=mdo+o2.projeto+o2.trt+o2.engenheiro+desloc+refeicao+estadia;

  var resultado=temServ?nfProj+nfMO+nfRev-totP-totM-entrada-totR-operacionais:null;
  var contrato=materiais+assMat+D2;
  return {L:L, linhas:linhas, porCotacao:porCotacao, grupos:grupos, excluidos:excl, subtotais:sub, materiais:materiais, semPreco:semPreco,
    servicos:{temValor:temServ, total:D2, pctAssessoria:pA, pctMaoDeObra:pM, pctMateriais:pR, nfProjeto:nfProj, nfMaoDeObra:nfMO, nfRevenda:nfRev,
      impostosProjeto:impP, impostosMaoDeObra:impM, inss:inss, equipamentos:equip, valorInss:vInss, impostosRevenda:impR,
      totalProjeto:totP, totalMaoDeObra:totM, totalRevenda:totR, entradaMateriais:entrada},
    operacionais:{entradas:o2, nPostes:nPostes, diasRefeicao:dias, viagens:viagens, diasPensao:pensao, diasPlanilha:diasPl, porKm:porKm,
      maoDeObra:mdo, combustivel:combustivel, pedagio:pedagio, manutencao:manutencao, deslocamento:desloc,
      refeicao:refeicao, hotel:hotel, aluguel:aluguel, estadia:estadia, total:operacionais},
    assessoriaMateriais:{pct:pctAssMat, valor:assMat}, materiaisOrcados:materiais+assMat, precosAntigos:legado,
    abc:curvaABC(linhas),
    resultado:resultado, margem:temServ&&D2?resultado/D2:null,
    contrato:contrato, contratoPorPoste:nPostes?contrato/nPostes:null,
    servicoPorPoste:nPostes&&temServ?D2/nPostes:null, resultadoPorPoste:nPostes&&temServ?resultado/nPostes:null};
}

/* Grupo de pagamento de cada material (cronograma, homologação parte 02): o escolhido
   no cadastro de materiais ou, sem escolha, pela descrição. */
var CATEGORIAS_CRONO=["FERRAGENS","POSTES","TRAFOS","LUMINÁRIAS","CABOS PRIMÁRIOS","CABOS SECUNDÁRIOS","PRÉ-FORMADOS","PROTEÇÃO","DIVERSOS"];
var NOTA_CATEGORIA={"FERRAGENS":"cintas, parafusos, suportes, braços de luminárias","CABOS PRIMÁRIOS":"conforme projeto","CABOS SECUNDÁRIOS":"35, 50, 70 e 120",
  "PRÉ-FORMADOS":"alças e laços","PROTEÇÃO":"chaves, elos e pára-raios","DIVERSOS":"conectores, isoladores e demais"};
function categoriaPorRegra(desc){
  var d=String(desc||"");
  if(/^Poste /i.test(d)) return "POSTES";
  if(/^Transf/i.test(d)) return "TRAFOS";
  if(/Lumin[aá]ria|Rel[eé] foto/i.test(d)) return "LUMINÁRIAS";
  if(/^(Alça|Laço) pref|pr[eé]-?formad/i.test(d)) return "PRÉ-FORMADOS";
  if(/Chave fus|P[áa]ra-?raios|^Elo fus/i.test(d)) return "PROTEÇÃO";
  if(/^Cordoalha/i.test(d)) return "CABOS PRIMÁRIOS";
  if(/^Cabo/i.test(d)) return /0,6\/1 ?kV|multiplex/i.test(d)?"CABOS SECUNDÁRIOS":(/\d ?kV/i.test(d)?"CABOS PRIMÁRIOS":"CABOS SECUNDÁRIOS");
  if(/^(Cinta|Parafuso|Suporte|Braço|Mão francesa|Arruela|Porca|Cruzeta|Sela|Perfil|Placa de aço|Olhal|Armação|Estribo|Manilha|Sapatilha|Haste|Arame)/i.test(d)) return "FERRAGENS";
  return "DIVERSOS";
}
/* Grupo de pagamento de material da Elektro sem equivalente na planilha: as mesmas regras,
   nas descrições em maiúsculas e sem acento do Proredis. */
function categoriaPorRegraElk(desc){
  var d=String(desc||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase();
  if(/^POSTE /.test(d)) return "POSTES";
  if(/^TRAFO/.test(d)) return "TRAFOS";
  if(/LUMINARIA|RELE FOTO/.test(d)) return "LUMINÁRIAS";
  if(/^(ALCA|LACO)/.test(d)) return "PRÉ-FORMADOS";
  if(/CHAVE FUS|PARA-?RAIOS|^ELO FUS/.test(d)) return "PROTEÇÃO";
  if(/^CORDOALHA/.test(d)) return "CABOS PRIMÁRIOS";
  if(/^CABO/.test(d)) return /15 ?KV|PROT\./.test(d)?"CABOS PRIMÁRIOS":"CABOS SECUNDÁRIOS";
  if(/^(CINTA|PARAFUSO|SUPORTE|BRACO|MAO FRANCESA|ARRUELA|PORCA|CRUZETA|SELA|PERFIL|OLHAL|ARMACAO|ESTRIBO|MANILHA|SAPATILHA|HASTE|ARAME|GANCHO|PINO)/.test(d)) return "FERRAGENS";
  return "DIVERSOS";
}
function categoriaMaterial(desc){
  var m=materialCad(desc); if(m&&m.categoria&&CATEGORIAS_CRONO.indexOf(m.categoria)>=0) return m.categoria;
  if(m&&m._elk) return m._cpfl?categoriaMaterial(m._cpfl):categoriaPorRegraElk(m.descricao);
  return categoriaPorRegra(desc);
}
/* Curva ABC dos materiais: do maior valor para o menor; A até 80% do valor acumulado,
   B até 95%, C o resto. */
function curvaABC(linhas){
  var l=linhas.filter(function(x){ return x.total>0; }).slice().sort(function(a,b){ return b.total-a.total; });
  var tot=l.reduce(function(s,x){ return s+x.total; },0), ac=0, res={A:{n:0,valor:0},B:{n:0,valor:0},C:{n:0,valor:0}};
  var itens=l.map(function(x){ var antes=tot?ac/tot:0; ac+=x.total;
    var cl=antes<0.8-1e-9?"A":(antes<0.95-1e-9?"B":"C"); res[cl].n++; res[cl].valor+=x.total;
    return {x:x, pct:tot?x.total/tot:0, acum:tot?ac/tot:0, classe:cl}; });
  return {itens:itens, total:tot, resumo:res};
}
/* Custo de cada estrutura da obra: Σ quantidade da composição × preço do material,
   vezes o número de vezes que a estrutura aparece. Agrupado em primárias,
   secundárias, equipamentos e as demais. */
var GRUPOS_ESTRUTURA=["Primárias","Secundárias","Equipamentos","Iluminação, aterramento e complementos"];
function grupoEstrutura(g){
  var s=String(g||"");
  if(/TRANSFORMADOR|CHAVE|P[ÁA]RA.?RAIOS|ENTRADA DE CLIENTE/i.test(s)) return "Equipamentos";
  if(/PRIM[ÁA]RI|TRANSI[ÇC][ÃA]O|ESPA[ÇC]/i.test(s)) return "Primárias";
  if(/SECUND|RAMAIS/i.test(s)) return "Secundárias";
  return "Iluminação, aterramento e complementos";
}
function custosEstruturas(C){
  var cont=(C.L&&C.L.cont)||{}, preco={};
  C.linhas.forEach(function(x){ if(x.unit>0) preco[x.l.material]=x.unit; });
  var comp={}; items("composicao").forEach(function(c){ comp[c.estrutura]=c; });
  var g={}; GRUPOS_ESTRUTURA.forEach(function(n){ g[n]={nome:n,itens:[],total:0}; });
  Object.keys(cont).forEach(function(k){
    var c=comp[k]; if(!c||!(c.materiais||[]).length) return;
    var unit=0, falta=0; c.materiais.forEach(function(m){ var p=preco[m.material]; if(p>0) unit+=Number(m.qtd)*p; else falta++; });
    var n=cont[k].n, gr=g[grupoEstrutura(c.grupo)];
    gr.itens.push({estrutura:k, grupo:c.grupo||"", n:n, postes:cont[k].postes, unit:unit, total:unit*n, semPreco:falta, nMat:c.materiais.length});
    gr.total+=unit*n;
  });
  var gs=GRUPOS_ESTRUTURA.map(function(n){ g[n].itens.sort(function(a,b){ return b.total-a.total||a.estrutura.localeCompare(b.estrutura); }); return g[n]; });
  return {grupos:gs, porNome:g, total:gs.reduce(function(s,x){ return s+x.total; },0)};
}
/* Custo por metro de circuito: (cabo com a sobra + estruturas do circuito) ÷ metros.
   No secundário as estruturas se dividem pelos metros de todos os cabos, e cada
   bitola (35, 50, 70 e 120) tem o seu cabo, mesmo a que a obra não usa, para comparar. */
function custoPorMetro(C,E){
  E=E||custosEstruturas(C);
  var X=(C.L&&C.L.extras)||{}, par=parLista(), cabo={}, prim=[];
  C.linhas.forEach(function(x){ ((x.l.regra&&x.l.regra.extras)||[]).forEach(function(e){ if(e.t==="cabo") cabo[e.bitola]=x; if(e.t==="primario"&&!e.fator) prim.push(x); }); });
  var mPrim=X.primario?Number(X.primario.base)||0:0;
  var caboPrim=prim.reduce(function(s,x){ return s+x.total; },0), estrPrim=E.porNome["Primárias"].total;
  var linhaPrim={circuito:"Primário"+(prim[0]?" ("+prim[0].l.descricao+")":""), metros:mPrim, caboM:mPrim?caboPrim/mPrim:null, estrM:mPrim?estrPrim/mPrim:null,
    semPreco:prim.some(function(x){ return x.qtd&&!x.unit; })};
  linhaPrim.totalM=mPrim?(caboPrim+estrPrim)/mPrim:null;
  var bit=["35","50","70","120"], mSec=bit.reduce(function(s,b){ return s+(X["cabo"+b]?Number(X["cabo"+b].base)||0:0); },0);
  var estrSec=E.porNome["Secundárias"].total, estrSecM=mSec?estrSec/mSec:null;
  var sec=bit.map(function(b){
    var x=cabo[b], unit=x?x.unit:0, m=X["cabo"+b]?Number(X["cabo"+b].base)||0:0;
    var cm=unit>0?unit*(1+par.folgaSec):null;
    return {circuito:"Secundário "+formacaoCabo(b,{}), bitola:b, metros:m, caboM:cm, estrM:estrSecM, semPreco:!(unit>0),
      totalM:cm!==null&&estrSecM!==null?cm+estrSecM:(cm!==null&&!mSec?cm:null)};
  });
  return {primario:linhaPrim, secundario:sec, folgaSec:par.folgaSec, folgaPrim:par.folgaPrim, estruturasPrim:estrPrim, estruturasSec:estrSec, metrosSec:mSec};
}

/* ==========================================================================
   FOLHA DE DADOS — esquema e regras
   ========================================================================== */
var FD=[
 {id:"cliente",titulo:"Dados do cliente",campos:[
  {k:"tipoPessoa",l:"Tipo de pessoa",req:1,w:1,tipo:"select",ops:["Jurídica","Física"],
   nota:"Define se o cliente é identificado por CNPJ ou por CPF."},
  {k:"cliente",fmt:"titulo",l:"Cliente",req:1,w:3},
  {k:"cnpj",fmt:"cnpj",l:"CNPJ",req:1,w:2,val:okCNPJ,msg:"CNPJ inválido",
   verSe:function(o){ return o.tipoPessoa!=="Física"; }},
  {k:"cpfCliente",fmt:"cpf",l:"CPF do cliente",req:1,w:2,val:okCPF,msg:"CPF inválido",
   verSe:function(o){ return o.tipoPessoa==="Física"; }},
  {k:"rgCliente",l:"RG do cliente",w:1,verSe:function(o){ return o.tipoPessoa==="Física"; }},
  {k:"nacCliente",fmt:"titulo",l:"Nacionalidade",w:1,verSe:function(o){ return o.tipoPessoa==="Física"; }},
  {k:"ecCliente",l:"Estado civil",w:2,tipo:"select",ops:["Solteiro(a)","Casado(a)","Divorciado(a)","Viúvo(a)","União estável"],
   verSe:function(o){ return o.tipoPessoa==="Física"; }},
  {k:"profCliente",fmt:"titulo",l:"Profissão",w:2,verSe:function(o){ return o.tipoPessoa==="Física"; }},
  {k:"codigoObra",l:"Código da obra",w:1},
  {k:"rua",fmt:"titulo",l:"Rua",req:1,w:3},{k:"numero",l:"Nº",req:1,w:1},{k:"bairro",fmt:"titulo",l:"Bairro",req:1,w:2},
  {k:"municipioCli",l:"Município",req:1,w:3,tipo:"municipio"},
  {k:"ufCli",fmt:"maiuscula",l:"UF",w:1,ro:1,drv:"Preenchida pelo município"},
  {k:"cepCli",fmt:"cep",l:"CEP",req:1,w:2,val:okCEP,msg:"CEP deve ter 8 dígitos"},
  {k:"emailNfe",fmt:"minuscula",l:"E-mail para envio de NF-e",req:1,w:3,val:okEmail,msg:"E-mail inválido"},
  {k:"respConcess",fmt:"titulo",l:"Responsável pelo cliente junto à concessionária",req:1,w:3},
  {k:"cpfResp",fmt:"cpf",l:"CPF do responsável",req:1,w:2,val:okCPF,msg:"CPF inválido"},
  {k:"rep1",fmt:"titulo",l:"Representante legal 1",req:1,w:2,pj:1},{k:"nac1",fmt:"titulo",l:"Nacionalidade",w:2,pj:1},
  {k:"ec1",l:"Estado civil",w:2,tipo:"select",ops:["Solteiro(a)","Casado(a)","Divorciado(a)","Viúvo(a)","União estável"],pj:1},
  {k:"rg1",l:"RG",w:2,pj:1},{k:"cpf1",fmt:"cpf",l:"CPF",w:2,val:okCPF,msg:"CPF inválido",pj:1},
  {k:"rep2",fmt:"titulo",l:"Representante legal 2",w:2,pj:1},{k:"nac2",fmt:"titulo",l:"Nacionalidade",w:2,pj:1},
  {k:"ec2",l:"Estado civil",w:2,tipo:"select",ops:["Solteiro(a)","Casado(a)","Divorciado(a)","Viúvo(a)","União estável"],pj:1},
  {k:"rg2",l:"RG",w:2,pj:1},{k:"cpf2",fmt:"cpf",l:"CPF",w:2,val:okCPF,msg:"CPF inválido",pj:1},
  {k:"testCli",fmt:"titulo",l:"Testemunha da contratante",w:2},{k:"rgTestCli",l:"RG",w:2},
  {k:"cpfTestCli",fmt:"cpf",l:"CPF",w:2,val:okCPF,msg:"CPF inválido"}
 ]},
 {id:"obra",titulo:"Dados da obra",campos:[
  {k:"empreendimento",fmt:"titulo",l:"Nome do empreendimento",req:1,w:4},
  {k:"dataEnergizacao",l:"Data prevista para energização",req:1,w:2,tipo:"date"},
  {k:"municipio",l:"Município da obra",req:1,w:3,tipo:"municipio",
   nota:"Define a concessionária, as constantes A e B, a tensão primária e a classe de tensão."},
  {k:"uf",fmt:"maiuscula",l:"UF",w:1,ro:1,drv:"Preenchida pelo município"},
  {k:"ruaObra",fmt:"titulo",l:"Rua (logradouro)",req:1,w:4,nota:"Entra no endereço da obra do memorial descritivo e no cabeçalho das impressões."},
  {k:"complementoObra",l:"Complemento",w:2},
  {k:"bairroObra",fmt:"titulo",l:"Bairro",req:1,w:2},
  {k:"cepObra",fmt:"cep",l:"CEP",req:1,w:2,val:okCEP,msg:"CEP deve ter 8 dígitos"},
  {k:"tipoEmpreendimento",escopo:"queda",l:"Tipo de empreendimento",req:1,w:2,tipo:"select",ops:["Loteamento","Núcleo habitacional"]},
  {k:"respIP",escopo:"ip",l:"Responsável pelo consumo da iluminação pública",req:1,w:2,tipo:"select",ops:["Prefeitura","Condomínio","Cliente"]},
  {k:"oficioPrefeitura",escopo:"ip",l:"Já existe ofício da prefeitura?",w:2,tipo:"select",ops:["Sim","Não"],
   reqSe:function(o){return o.respIP==="Prefeitura";},nota:"Obrigatório quando a iluminação pública é da prefeitura."}
 ]},
 {id:"projeto",titulo:"Dados do projeto",campos:[
  {k:"concessionaria",l:"Concessionária",w:2,tipo:"concessionaria",roSe:function(o){ return !!o.concessionaria; },
   nota:"Escolhida antes de criar a obra e não muda depois: as tabelas e as contas dependem dela."},
  {k:"regional",fmt:"titulo",l:"Regional",req:1,w:2},
  {k:"tipoProjeto",l:"Tipo de projeto",req:1,w:6,tipo:"select",ops:[
    "Rede de distribuição aérea primária e secundária com iluminação pública",
    "Rede de distribuição aérea primária e secundária sem iluminação pública",
    "Rede de distribuição subterrânea",
    "Somente cálculo de esforço mecânico",
    "Cálculo de esforço mecânico + lista de materiais"]},
  {k:"gedKvas",escopo:"queda",l:"Tabela para cálculo do kVA",req:1,w:3,tipo:"select",
   ops:["Anexo 1 — Previsão de consumo (kWh) por tipo de empreendimento"],verSe:function(o){ return !ehElektro(o); }},
  {k:"tipoConsumidorElk",escopo:"queda",l:"Tipo de consumidor (DIS-NOR-012, Tabela 17)",w:3,tipo:"select",ops:["A","B","C","D"],verSe:ehElektro,reqSe:ehElektro,
   nota:"Escolhe a coluna da demanda diversificada por unidade residencial da Elektro."},
  {k:"fatorProjecao",escopo:"queda",l:"Fator de projeção para o horizonte de crescimento",w:2,tipo:"number",step:"0.01",min:0,verSe:ehElektro,reqSe:ehElektro,
   val:function(v){ return v>0&&v<=5; },msg:"Maior que zero",nota:"Multiplica a demanda da Tabela 17 em cada trecho e no transformador."},
  {k:"caboPrimario",l:"Cabo principal da rede primária",req:1,w:2,tipo:"select",ops:["E70","E50","E35","CA 1/0","CA 4/0"]},
  {k:"caboSecundario",l:"Cabo padrão da rede secundária",req:1,w:2,tipo:"cabo",
   nota:"Usado no cálculo de queda de tensão quando o trecho não indicar outra bitola."},
  {k:"vaoBasico",l:"Vão básico entre postes (m)",req:1,w:1,tipo:"number",min:20,max:60,
   val:function(v){return v>=20&&v<=60;},msg:"Entre 20 e 60 m"},
  {k:"lotesT1",escopo:"queda",l:"Tamanho médio dos lotes tipo 1 (m²)",req:1,w:2,tipo:"number",min:1},
  {k:"atividadeT1",escopo:"queda",l:"Tipo de empreendimento do consumidor tipo 1",req:1,w:2,tipo:"atividade",verSe:function(o){ return !ehElektro(o); }},
  {k:"ligacaoT1",escopo:"consumo",l:"Ligação do consumidor tipo 1",req:1,w:1,tipo:"ligacao",verSe:function(o){ return !ehElektro(o); }},
  {k:"qtdT1",escopo:"queda",l:"Quantidade de consumidores tipo 1",req:1,w:1,tipo:"number",min:1},
  {k:"lotesT2",escopo:"queda",l:"Tamanho médio dos lotes tipo 2 (m²)",w:2,tipo:"number",reqSe:function(o){return Number(o.qtdT2)>0;}},
  {k:"atividadeT2",escopo:"queda",l:"Tipo de empreendimento do consumidor tipo 2",w:2,tipo:"atividade",reqSe:function(o){return Number(o.qtdT2)>0;},verSe:function(o){ return !ehElektro(o); }},
  {k:"ligacaoT2",escopo:"consumo",l:"Ligação do consumidor tipo 2",w:1,tipo:"ligacao",reqSe:function(o){return Number(o.qtdT2)>0;},verSe:function(o){ return !ehElektro(o); }},
  {k:"qtdT2",l:"Quantidade de consumidores tipo 2",w:1,tipo:"number",min:0,
   nota:"Deixe zero quando não houver segundo tipo de consumidor."},
  {k:"lotesTotais",l:"Quantidade total de lotes do empreendimento",w:2,tipo:"number",min:0,
   nota:"Todos os lotes do loteamento, inclusive os que não entram nesta obra."},
  {k:"consumidoresEspeciais",l:"Consumidores especiais (portaria, clube, administração, salão de festas)",w:6,tipo:"textarea",
   nota:"Quantificar e descrever cada tipo. Deixar em branco se não houver."},
  {k:"luminaria",escopo:"consumo",l:"Luminária tipo 1",req:1,w:3,tipo:"luminaria",
   nota:"Modelo e consumo conforme a tabela da concessionária."},
  {k:"luminaria2",l:"Luminária tipo 2",w:3,tipo:"luminaria",
   nota:"Preencher apenas quando o projeto usar um segundo modelo."},
  {k:"respProjeto",fmt:"titulo",l:"Responsabilidade do projeto",w:3},
  {k:"numeroProjeto",l:"Número do projeto",w:2},{k:"tipoResp",l:"Documento de responsabilidade",w:1,tipo:"select",ops:["ART","RRT","TRT"],
   drv:function(o){ return "Sem escolha vale o do conselho do responsável técnico: "+docRespPadrao(o)+" ("+(o.conselhoRT||o.conselhoEmp||"CREA")+")."; }},
  {k:"trt",l:"Número da ART / RRT / TRT",w:2},
  {k:"refEletricas",l:"Referências elétricas",w:2},{k:"numAtividade",l:"Número da atividade",w:2},
  {k:"viabilidade",l:"Viabilidade aprovada em",w:2,tipo:"date"},
  {k:"pontoInterligacao1",l:"Ponto de interligação 01",w:2},{k:"pontoInterligacao2",l:"Ponto de interligação 02",w:2},{k:"pontoInterligacao3",l:"Ponto de interligação 03",w:2},
  {k:"atividadeCancelar",l:"Atividade a ser cancelada",w:2},
  {k:"ramal1",l:"Ramal subterrâneo 01",w:3},{k:"ramal2",l:"Ramal subterrâneo 02",w:3},
  {k:"ramal3",l:"Ramal subterrâneo 03",w:3},{k:"ramal4",l:"Ramal subterrâneo 04",w:3},
  {k:"impressao",l:"Impressão",w:2,tipo:"select",ops:["Folha timbrada","Folha sem timbre"]},
  {k:"logoEmp",l:"Logo da empresa",w:4,tipo:"imagem",
   nota:"Sai no cabeçalho da folha timbrada, ao lado do nome e do endereço da empreiteira, e no cabeçalho do Anexo 3 da GED 15132 (memorial de iluminação pública). PNG ou JPG. Vai junto quando a empreiteira é repetida em outra obra."}
 ]},
 /* Carta de viabilidade no modelo do João (respostas das partes 01 e 02): lotes por ponto
    de interligação, lotes da rede existente e localizações elétricas. Só entra na carta. */
 {id:"carta",titulo:"Carta de viabilidade (Anexo 1)",campos:[
  {k:"caracteristicasEmp",l:"Características do empreendimento",w:6,tipo:"textarea",
   nota:"Completa a frase da carta: \"Por oportuno informamos as características do empreendimento ..., com um total de N lotes.\" Ex.: misto, sendo área externa com finalidades comerciais e internas com finalidades residenciais."},
  {k:"cartaP1T1",l:"Ponto 01: lotes tipo 1",w:1,tipo:"number",min:0,nota:"Vazio: todos os lotes da folha ficam no ponto 01. O total da carta soma os pontos e a rede existente."},
  {k:"cartaP1T2",l:"Ponto 01: lotes tipo 2",w:1,tipo:"number",min:0},
  {k:"cartaP1Obs",l:"Ponto 01: outras informações",w:4,tipo:"textarea",nota:"Uma por linha: quadras, sistemas de lazer, área institucional, lote com carga prevista."},
  {k:"cartaP2T1",l:"Ponto 02: lotes tipo 1",w:1,tipo:"number",min:0,verSe:function(o){ return !!String(o.pontoInterligacao2||"").trim(); }},
  {k:"cartaP2T2",l:"Ponto 02: lotes tipo 2",w:1,tipo:"number",min:0,verSe:function(o){ return !!String(o.pontoInterligacao2||"").trim(); }},
  {k:"cartaP2Obs",l:"Ponto 02: outras informações",w:4,tipo:"textarea",verSe:function(o){ return !!String(o.pontoInterligacao2||"").trim(); }},
  {k:"cartaP3T1",l:"Ponto 03: lotes tipo 1",w:1,tipo:"number",min:0,verSe:function(o){ return !!String(o.pontoInterligacao3||"").trim(); }},
  {k:"cartaP3T2",l:"Ponto 03: lotes tipo 2",w:1,tipo:"number",min:0,verSe:function(o){ return !!String(o.pontoInterligacao3||"").trim(); }},
  {k:"cartaP3Obs",l:"Ponto 03: outras informações",w:4,tipo:"textarea",verSe:function(o){ return !!String(o.pontoInterligacao3||"").trim(); }},
  {k:"cartaRedeT1",l:"Rede existente: lotes tipo 1",w:1,tipo:"number",min:0,nota:"Lotes atendidos pela rede da concessionária. Não entram nos cálculos."},
  {k:"cartaRedeT2",l:"Rede existente: lotes tipo 2",w:1,tipo:"number",min:0},
  {k:"cartaRedeTexto",l:"Rede existente: descrição",w:4,tipo:"textarea",nota:"Ex.: Os lotes da quadra AB, com frente para a Estrada Municipal Irmã Theoberta, serão atendidos pela rede existente."},
  {k:"cartaLocalizacoes",l:"Localizações elétricas",w:6,tipo:"textarea",
   nota:"Ex.: ET 375552 localizado na Rua Romeu Antunes Ribeiro e ET 375563 na Rua Irmã Theoberta, Bairro Araçoiabinha."}
 ]},
 {id:"empreiteira",titulo:"Dados da empreiteira",campos:[
  {k:"empreiteira",fmt:"titulo",l:"Empreiteira",req:1,w:3},
  {k:"cnpjEmp",fmt:"cnpj",l:"CNPJ",req:1,w:2,val:okCNPJ,msg:"CNPJ inválido"},
  {k:"conselhoEmp",l:"Conselho",w:1,tipo:"select",ops:["CREA","CAU","CFT"],
   nota:"CREA para nível superior, CAU para arquitetura e urbanismo, CFT para técnico industrial."},
  {k:"registroEmp",fmt:"maiuscula",l:"Registro no conselho",w:2,reqSe:function(o){ return !!o.conselhoEmp; }},
  {k:"ieEmp",fmt:"ie",l:"Inscrição estadual",w:2},
  {k:"ruaEmp",fmt:"titulo",l:"Rua",w:3},{k:"numEmp",l:"Nº",w:1},
  {k:"bairroEmp",fmt:"titulo",l:"Bairro",w:2},{k:"munEmp",l:"Município",w:3,tipo:"municipio"},
  {k:"ufEmp",fmt:"maiuscula",l:"UF",w:1,ro:1,drv:"Preenchida pelo município"},
  {k:"cepEmp",fmt:"cep",l:"CEP",w:2,val:okCEP,msg:"CEP deve ter 8 dígitos"},
  {k:"contatoEmp",fmt:"titulo",l:"Contato",w:2},{k:"cpfContato",fmt:"cpf",l:"CPF do contato",w:2,val:okCPF,msg:"CPF inválido"},
  {k:"telEmp",fmt:"telefone",l:"Telefone(s)",w:2},
  {k:"emailEmp",fmt:"minuscula",l:"E-mail para contato",w:3,val:okEmail,msg:"E-mail inválido"},
  {k:"responsavelEmp",fmt:"titulo",l:"Responsável",w:3},{k:"nacEmp",fmt:"titulo",l:"Nacionalidade",w:2},
  {k:"ecEmp",l:"Estado civil",w:2,tipo:"select",ops:["Solteiro(a)","Casado(a)","Divorciado(a)","Viúvo(a)","União estável"]},
  {k:"rgEmp",l:"RG",w:1},{k:"orgaoEmp",l:"Órgão expedidor",w:1},
  {k:"cpfEmp",fmt:"cpf",l:"CPF",w:2,val:okCPF,msg:"CPF inválido"},
  {k:"testEmp",fmt:"titulo",l:"Testemunha da contratada",w:2},{k:"rgTestEmp",l:"RG",w:2},
  {k:"cpfTestEmp",fmt:"cpf",l:"CPF",w:2,val:okCPF,msg:"CPF inválido"},
  {k:"respTecnico",fmt:"titulo",l:"Responsável técnico",req:1,w:3},
  {k:"conselhoRT",l:"Conselho do responsável técnico",req:1,w:1,tipo:"select",ops:["CREA","CAU","CFT"]},
  {k:"registroRT",fmt:"maiuscula",l:"Registro no conselho",req:1,w:2}
 ]},
 {id:"parametros",titulo:"Parâmetros de cálculo",campos:[
  {k:"qtMaxSec",escopo:"queda",l:"Queda de tensão máxima na rede secundária (%)",req:1,w:2,tipo:"number",step:"0.1",
   val:function(v){return v>0&&v<=10;},msg:"Entre 0 e 10 %",nota:"Limite usado na conferência de queda de tensão."},
  {k:"qtMaxIP",escopo:"queda",l:"Queda de tensão máxima na rede de iluminação pública (%)",req:1,w:2,tipo:"number",step:"0.1",
   val:function(v){return v>0&&v<=10;},msg:"Entre 0 e 10 %"},
  {k:"funcaoArred",escopo:"queda",l:"Função para corte de casas decimais",req:1,w:2,tipo:"select",
   ops:["ARRED","ARREDONDAR.PARA.CIMA","ARREDONDAR.PARA.BAIXO","TRUNCAR"],verSe:function(o){ return !ehElektro(o); }},
  {k:"casasDecimais",escopo:"queda",l:"Nº de casas decimais para a queda de tensão",req:1,w:2,tipo:"number",min:0,max:6,
   val:function(v){return v>=0&&v<=6;},msg:"Entre 0 e 6",verSe:function(o){ return !ehElektro(o); }},
  {k:"fatorCarreg",l:"Fator de carregamento do transformador (KVAT = fator × KVAN)",w:2,tipo:"number",step:"0.001",verSe:function(o){ return !ehElektro(o); },
   val:function(v){return v>0&&v<=3;},msg:"Entre 0 e 3",
   nota:"Em branco usa o fator do tipo de empreendimento. Núcleo habitacional 1,5 e loteamento 1,875 na planilha de origem."},
  {k:"fpCabos",l:"Fator de potência dos cabos",w:2,tipo:"select",ops:["1","0,92"],verSe:function(o){ return !ehElektro(o); },
   nota:"Escolhe a coluna (fp 1 ou fp 0,92) da tabela Cabos, queda de tensão, nas Tabelas normativas.",
   drv:function(o){ var fp=fatorPotencia(o.tipoEmpreendimento);
     return o.fpCabos?"Queda unitária na coluna fp "+o.fpCabos+".":"Em branco, segue o fator de potência do tipo de empreendimento ("+num(fp,2)+"): coluna fp "+(Number(fp)===1?"1":"0,92")+"."; }}
 ]},
 /* Anexo 3 da GED 15132, memorial descritivo de iluminação pública (homologação 11/12):
    os dados do relatório de ensaio da luminária e as figuras, que mudam com a luminária. */
 {id:"anexo3ip",titulo:"Memorial de iluminação pública (Anexo 3 da GED 15132)",campos:[
  {k:"lumFab1",escopo:"ip",l:"Fabricante e modelo da luminária tipo 1",w:4,verSe:function(o){ return escopoProjeto(o).ip; },
   nota:"Como está no relatório de ensaio. Ex.: BR LUMENS – MODELO BALI-P01 LPLI / 100W 5K. A potência declarada vem do cadastro de luminárias."},
  {k:"lumPotMed1",escopo:"ip",l:"Potência total medida (W)",w:2,tipo:"number",min:0,verSe:function(o){ return escopoProjeto(o).ip; }},
  {k:"lumTensaoMed1",escopo:"ip",l:"Tensão de alimentação medida (V)",w:2,tipo:"number",min:0,verSe:function(o){ return escopoProjeto(o).ip; }},
  {k:"lumFigEnsaio1",escopo:"ip",l:"Figura do relatório de ensaio (luminária tipo 1)",w:4,tipo:"imagem",pdf:true,verSe:function(o){ return escopoProjeto(o).ip; },
   nota:"PNG, JPG ou PDF do relatório do laboratório acreditado pelo INMETRO, com os resultados medidos. No PDF, você escolhe as páginas. Troque quando mudar a luminária."},
  {k:"lumFigCert1",escopo:"ip",l:"Foto da luminária com a certificação INMETRO e a etiqueta ENCE (tipo 1)",w:4,tipo:"imagem",pdf:true,verSe:function(o){ return escopoProjeto(o).ip; },
   nota:"PNG, JPG ou PDF."},
  {k:"lumFab2",escopo:"ip",l:"Fabricante e modelo da luminária tipo 2",w:4,verSe:function(o){ return escopoProjeto(o).ip&&!!o.luminaria2; }},
  {k:"lumPotMed2",escopo:"ip",l:"Potência total medida (W), tipo 2",w:2,tipo:"number",min:0,verSe:function(o){ return escopoProjeto(o).ip&&!!o.luminaria2; }},
  {k:"lumTensaoMed2",escopo:"ip",l:"Tensão de alimentação medida (V), tipo 2",w:2,tipo:"number",min:0,verSe:function(o){ return escopoProjeto(o).ip&&!!o.luminaria2; }},
  {k:"lumFigEnsaio2",escopo:"ip",l:"Figura do relatório de ensaio (luminária tipo 2)",w:4,tipo:"imagem",pdf:true,verSe:function(o){ return escopoProjeto(o).ip&&!!o.luminaria2; }},
  {k:"lumFigCert2",escopo:"ip",l:"Foto da luminária com a certificação INMETRO e a etiqueta ENCE (tipo 2)",w:4,tipo:"imagem",pdf:true,verSe:function(o){ return escopoProjeto(o).ip&&!!o.luminaria2; }}
 ]}
];
var PADROES={qtMaxSec:3.5,qtMaxIP:6,funcaoArred:"ARRED",casasDecimais:2,vaoBasico:35,qtdT2:0,
  tipoPessoa:"Jurídica",
  gedKvas:"Anexo 1 — Previsão de consumo (kWh) por tipo de empreendimento",
  impressao:"Folha timbrada"};

/* O que cada tipo de projeto calcula (homologação, 07/12/2026). Os outros tipos,
   e a obra sem tipo, calculam tudo; a subterrânea fica para a extensão do contrato.
   queda: aba Queda de tensão; lista: Lista de materiais e Custos; ip: iluminação
   pública na lista e nos campos dela; consumo: consumidores e luminárias. */
var ESCOPO_PROJETO={
  "Rede de distribuição aérea primária e secundária sem iluminação pública":{queda:true,lista:true,ip:false},
  "Somente cálculo de esforço mecânico":{queda:false,lista:false,ip:false},
  "Cálculo de esforço mecânico + lista de materiais":{queda:false,lista:true,ip:true}
};
function escopoProjeto(o){
  var e=ESCOPO_PROJETO[o&&o.tipoProjeto]||{queda:true,lista:true,ip:true};
  return {queda:e.queda,lista:e.lista,ip:e.ip,consumo:e.queda||e.lista};
}
function abaNoEscopo(o,aba){
  var e=escopoProjeto(o);
  if(aba==="queda") return e.queda;
  if(aba==="lista"||aba==="custos") return e.lista;
  return true;
}
function avisoForaEscopo(o,aba){
  if(abaNoEscopo(o,aba)) return "";
  return '<div class="panel"><div class="empty"><h4>'+esc(NOME_ABA[aba]||aba)+" não faz parte deste tipo de projeto</h4>"+
    "<p>A obra está como "+esc(o.tipoProjeto)+". Para usar esta aba, troque o tipo de projeto em Dados do projeto, na folha de dados.</p></div></div>";
}
function obrigatorio(c,o){ if(!visivel(c,o)) return false; if(c.escopo&&o&&!escopoProjeto(o)[c.escopo]) return false; if(c.req) return true; if(c.reqSe) return !!c.reqSe(o); return false; }
/* Campo que só aparece em certas condições. "pj" marca os campos que só fazem
   sentido para pessoa jurídica, como os representantes legais. */
function visivel(c,o){
  if(c.pj&&o&&o.tipoPessoa==="Física") return false;
  return c.verSe?!!c.verSe(o):true;
}
function validarObra(o){
  var errs=[];
  var mo=municipioInfo(o.municipio);
  if(mo&&o.concessionaria&&mo.concessionaria!==o.concessionaria)
    errs.push({sec:"obra",secT:"Dados da obra",k:"municipio",l:"Município da obra",tipo:"coerencia",
      msg:o.municipio+" é atendido pela "+mo.concessionaria+", e a obra é da "+o.concessionaria});
  FD.forEach(function(s){ s.campos.forEach(function(c){
    if(!visivel(c,o)) return;
    var v=o[c.k], vazio=(v===undefined||v===null||String(v).trim()==="");
    if(obrigatorio(c,o)&&vazio){ errs.push({sec:s.id,secT:s.titulo,k:c.k,l:c.l,tipo:"obrigatorio",msg:"Campo obrigatório não preenchido"}); return; }
    if(valorOrfao(c,v)){
      errs.push({sec:s.id,secT:s.titulo,k:c.k,l:c.l,tipo:"orfao",
        msg:'"'+v+'" não existe mais na lista. Escolha um valor atual.'});
      return;
    }
    if(!vazio&&c.val&&!c.val(c.tipo==="number"?Number(v):v))
      errs.push({sec:s.id,secT:s.titulo,k:c.k,l:c.l,tipo:"formato",msg:c.msg||"Valor inválido"});
  });});
  if(!ehElektro(o)) [["T1","lotesT1","atividadeT1","ligacaoT1","tipo 1"],["T2","lotesT2","atividadeT2","ligacaoT2","tipo 2"]].forEach(function(t){
    var ativ=o[t[2]], lig=o[t[3]], lote=Number(o[t[1]]);
    if(t[0]==="T2"&&!(Number(o.qtdT2)>0)) return;
    var defAtiv=null, defLig=null;
    FD.forEach(function(s){ s.campos.forEach(function(c){ if(c.k===t[2]) defAtiv=c; if(c.k===t[3]) defLig=c; }); });
    var orfaoA=valorOrfao(defAtiv,ativ), orfaoL=valorOrfao(defLig,lig);
    if(orfaoA||orfaoL) return; // já sinalizado como valor fora da lista
    if(!ativ||!lig) return;
    if(consumoAnexo1(ativ,lig)===null)
      errs.push({sec:"projeto",secT:"Dados do projeto",k:t[3],l:"Ligação do consumidor "+t[4],tipo:"formato",
        msg:"O Anexo 1 não prevê "+nomeLigacao(lig).toLowerCase()+" para esse tipo de empreendimento"});
    var def=tipoAnexo1(ativ);
    if(def&&def.faixa&&lote>0){
      if(def.faixa==="ate500"&&lote>500)
        errs.push({sec:"projeto",secT:"Dados do projeto",k:t[1],l:"Tamanho médio dos lotes "+t[4],tipo:"coerencia",
          msg:"Lote de "+num(lote)+" m² com faixa de até 500 m² selecionada"});
      if(def.faixa==="acima500"&&lote<=500)
        errs.push({sec:"projeto",secT:"Dados do projeto",k:t[1],l:"Tamanho médio dos lotes "+t[4],tipo:"coerencia",
          msg:"Lote de "+num(lote)+" m² com faixa acima de 500 m² selecionada"});
    }
  });
  [["registroEmp","conselhoEmp","da empreiteira"],["registroRT","conselhoRT","do responsável técnico"]].forEach(function(t){
    if(o[t[0]]&&!o[t[1]])
      errs.push({sec:"empreiteira",secT:"Dados da empreiteira",k:t[1],l:"Conselho "+t[2],tipo:"formato",
        msg:"Informe a qual conselho o registro pertence"});
  });
  if(Number(o.qtdT1)>0&&Number(o.lotesT1)>0&&Number(o.lotesT1)<50)
    errs.push({sec:"projeto",secT:"Dados do projeto",k:"lotesT1",l:"Tamanho médio dos lotes tipo 1",
      tipo:"coerencia",msg:"Lote menor que 50 m² — confirmar com o responsável técnico"});
  if(o.qtMaxSec&&o.qtMaxIP&&Number(o.qtMaxIP)<Number(o.qtMaxSec))
    errs.push({sec:"parametros",secT:"Parâmetros de cálculo",k:"qtMaxIP",l:"Queda máxima na iluminação pública",
      tipo:"coerencia",msg:"Normalmente o limite da iluminação pública é maior que o da rede secundária"});
  return errs;
}
function totalCampos(o){
  var n=0;
  FD.forEach(function(s){ s.campos.forEach(function(c){ if(!o||visivel(c,o)) n++; }); });
  return n;
}
// A cinta é o menor múltiplo de 10 mm que acomoda o diâmetro, com folga de 5 mm.
/* A cinta é o menor múltiplo de 10 mm que acomoda o diâmetro, com folga de 5 mm:
   até 5 mm acima da dezena arredonda para baixo, como a coluna G da tabela da
   planilha faz. O diâmetro é limpo antes, senão 205,000000000003 viraria 210. */
function cintaPara(diametro){ var d=Math.round(Number(diametro)*1e6)/1e6; return Math.ceil((d-5)/10)*10; }
/* Conicidade usada no diâmetro do poste. A tabela da planilha aplica 0,02 mm
   por mm em todas as bitolas (coluna F: topo + distância × 0,02), e não a
   diferença entre base e topo de cada uma. */
function conicidadePadrao(){ var c=cat("cintas")&&Number(cat("cintas").conicidade); return c>0?c:0.02; }
/* Diâmetro do poste a uma distância do topo, em mm. */
function diametroNoPoste(bitola,distancia){
  var r=null; items("cintas").forEach(function(x){ if(String(x.bitola)===String(bitola)) r=x; });
  if(!r) return null;
  return Number(r.diamTopo)+Number(distancia)*conicidadePadrao();
}
var QTD_PONTOS=10;
// Diâmetro e cinta em cada ponto de fixação declarado para a bitola.
function pontosDe(r){
  var out=[];
  for(var i=0;i<QTD_PONTOS;i++){
    var d=(r.distancias||[])[i];
    if(d===null||d===undefined||d===""){ out.push({n:i+1,d:null}); continue; }
    d=Number(d);
    var dia=r.diamTopo+d*r.conicidade;
    out.push({n:i+1,d:d,diametro:Number(dia.toFixed(1)),cinta:cintaPara(dia),
              fora:d>r.altura*1000});
  }
  return out;
}
function recalcularBitola(r){
  var altura=Number(r.altura)||0, topo=Number(r.diamTopo)||0, base=Number(r.diamBase)||0;
  r.conicidade = conicidadePadrao();
  r.maxDist = altura*1000;
  var faixas=[], atual=null;
  for(var d=0; d<=altura*1000; d+=10){
    var dia=topo+d*r.conicidade, c=cintaPara(dia);
    if(!atual||atual.cinta!==c){ atual={cinta:c,de:Number(dia.toFixed(1)),ate:Number(dia.toFixed(1))}; faixas.push(atual); }
    else atual.ate=Number(dia.toFixed(1));
  }
  r.faixas=faixas;
  return r;
}
function anexo1Tipos(){ return items("anexo1"); }
function anexo1Ligacoes(){ return (cat("anexo1")&&cat("anexo1").ligacoes)||[]; }
function tipoAnexo1(nome){ var r=null; anexo1Tipos().forEach(function(x){ if(x.tipo===nome) r=x; }); return r; }
// Consumo estimado em kWh/mês. Sem valor quando a combinação não existe no Anexo 1.
function consumoAnexo1(tipo,ligacao){
  var t=tipoAnexo1(tipo);
  if(!t||!ligacao) return null;
  var v=t.consumo[ligacao];
  return (v===undefined)?null:v;
}
function nomeLigacao(cod){ var n=cod; anexo1Ligacoes().forEach(function(l){ if(l.codigo===cod) n=l.nome; }); return n; }
function contarMunicipios(nome){ var n=0; items("municipios").forEach(function(m){ if(m.concessionaria===nome) n++; }); return n; }
function concessionariaInfo(nome){ var l=items("concessionarias"); for(var i=0;i<l.length;i++) if(l[i].nome===nome) return l[i]; return null; }
// As constantes A e B pertencem à concessionária. O município só aponta para ela.
function constantesDe(municipio){
  var c=municipio&&concessionariaInfo(municipio.concessionaria);
  return c?{constA:c.constA,constB:c.constB}:{constA:null,constB:null};
}
/* Município pelo nome. Quando dois estados têm o mesmo nome (Planalto no RS e
   em SP), a lista da folha oferece "Planalto / SP": o sufixo escolhe a UF. Só o
   nome continua achando o primeiro cadastrado, como sempre achou. */
function municipioInfo(nome){
  var l=items("municipios"), n=String(nome===undefined||nome===null?"":nome), uf=null;
  var m=n.match(/^(.*) \/ ([A-Z]{2})$/);
  if(m){ n=m[1]; uf=m[2]; }
  for(var i=0;i<l.length;i++) if(l[i].municipio===n&&(!uf||l[i].uf===uf)) return Object.assign({},l[i],constantesDe(l[i]));
  return null;
}
function nomesMunicipioRepetidos(){
  var c={}; items("municipios").forEach(function(m){ c[m.municipio]=(c[m.municipio]||0)+1; });
  return c;
}

/* ==========================================================================
   CARGA
   ========================================================================== */
// Obras gravadas quando o campo era só "CFT", antes de virar conselho + registro.
function migrarConselho(o){
  if(o.cftEmp&&!o.registroEmp){ o.conselhoEmp=o.conselhoEmp||"CFT"; o.registroEmp=String(o.cftEmp).toUpperCase(); }
  if(o.cftRT&&!o.registroRT){ o.conselhoRT=o.conselhoRT||"CFT"; o.registroRT=String(o.cftRT).toUpperCase(); }
  delete o.cftEmp; delete o.cftRT;
  return o;
}
async function carregar(){
  try{
    var d=await Store.carregar();
    S.cat=d.catalogos||{}; S.obras=(d.obras||[]).map(migrarConselho).map(nomesComSigla); S.usuarios=d.usuarios||[];
    // A conicidade e as faixas de cinta são derivadas: refeitas na carga, para o
    // cadastro gravado antes da correção da conicidade já aparecer certo.
    items("cintas").forEach(recalcularBitola);
    S.precisaPrimeiro=!!d.precisaPrimeiroAcesso;
    if(d.sessao) S.sess=d.sessao;
    if(S.sess) recuperarConcessionaria();
    S.offline=false;
  }catch(e){ S.offline=true; }
  S.ready=true;
}
async function lerLog(){ S.log=await Store.lerRegistro(); }

/* ==========================================================================
   ENTRADA
   ========================================================================== */
function desenhoRede(){ return '<svg viewBox="0 0 640 240" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">'+
 '<line x1="0" y1="212" x2="640" y2="212" stroke-dasharray="2 4" opacity=".45"/>'+
 [70,240,410,580].map(function(x,i){ var topo=i===1?48:62;
   return '<g>'+
   '<path d="M'+(x-4)+' 212 L'+(x-2.4)+' '+topo+' L'+(x+2.4)+' '+topo+' L'+(x+4)+' 212 Z" opacity=".9"/>'+
   '<line x1="'+(x-22)+'" y1="'+(topo+16)+'" x2="'+(x+22)+'" y2="'+(topo+16)+'"/>'+
   '<line x1="'+(x-14)+'" y1="'+(topo+16)+'" x2="'+x+'" y2="'+(topo+4)+'" opacity=".6"/>'+
   '<line x1="'+(x+14)+'" y1="'+(topo+16)+'" x2="'+x+'" y2="'+(topo+4)+'" opacity=".6"/>'+
   '<circle cx="'+(x-22)+'" cy="'+(topo+16)+'" r="2.6"/><circle cx="'+x+'" cy="'+(topo+16)+'" r="2.6"/>'+
   '<circle cx="'+(x+22)+'" cy="'+(topo+16)+'" r="2.6"/>'+
   '<line x1="'+(x-16)+'" y1="'+(topo+44)+'" x2="'+(x+16)+'" y2="'+(topo+44)+'" opacity=".55"/></g>'; }).join("")+
 '<path d="M70 78 Q155 104 240 64" opacity=".85"/><path d="M240 64 Q325 100 410 78" opacity=".85"/><path d="M410 78 Q495 106 580 78" opacity=".85"/>'+
 '<path d="M70 106 Q155 130 240 92" opacity=".5"/><path d="M240 92 Q325 126 410 106" opacity=".5"/><path d="M410 106 Q495 132 580 106" opacity=".5"/>'+
 '<rect x="250" y="96" width="26" height="34" rx="2"/><line x1="250" y1="104" x2="276" y2="104" opacity=".5"/>'+
 '<line x1="256" y1="96" x2="256" y2="88" opacity=".7"/><line x1="270" y1="96" x2="270" y2="88" opacity=".7"/>'+
 '<line x1="414" y1="94" x2="436" y2="90" opacity=".8"/><path d="M436 90 l10 4 -4 7 -9 -4 z" opacity=".8"/>'+
 '<line x1="70" y1="228" x2="240" y2="228" opacity=".55"/>'+
 '<line x1="70" y1="222" x2="70" y2="234" opacity=".55"/><line x1="240" y1="222" x2="240" y2="234" opacity=".55"/>'+
 '<text x="155" y="224" font-size="9" fill="currentColor" stroke="none" text-anchor="middle" font-family="IBM Plex Mono, monospace" opacity=".8">vão básico</text>'+
 '</svg>'; }

function viewLogin(){
  var primeiro=S.precisaPrimeiro;
  return '<div class="login">'+
   '<div class="login-art">'+
     '<div><div class="brandline"><span style="color:#fff;font-weight:600;font-size:15px">GPO RDAS</span></div>'+
       '<h1 style="margin-top:22px">Projeto de rede de distribuição, do cadastro à lista de materiais.</h1>'+
       '<p>Cadastros base, tabelas normativas, folha de dados com validação em tela e controle de acesso por perfil, em um sistema único.</p></div>'+
     '<div class="login-draw">'+desenhoRede()+'</div>'+
     '<div class="login-meta"><span>Rede de distribuição de energia elétrica</span><span>Loteamentos e núcleos habitacionais</span></div>'+
   '</div>'+
   '<div class="login-form"><div class="inner">'+
     '<h2>'+(primeiro?"Criar o primeiro acesso":"Entrar no sistema")+"</h2>"+
     '<p class="sub">'+(primeiro?"Nenhum usuário cadastrado. Defina o administrador do sistema.":"Informe seu usuário e senha.")+"</p>"+
     '<form id="fLogin">'+
       (primeiro?'<div class="fld" style="margin-bottom:12px"><label>Nome completo</label><input type="text" id="lNome" required></div>':"")+
       '<div class="fld" style="margin-bottom:12px"><label>Usuário</label><input type="text" id="lUser" autocomplete="username" required></div>'+
       '<div class="fld" style="margin-bottom:16px"><label>Senha</label><input type="password" id="lPass" autocomplete="current-password" required></div>'+
       '<button class="btn" style="width:100%" type="submit">'+(primeiro?"Criar acesso e entrar":"Entrar")+"</button>"+
       '<div id="lErr" class="fld"><div class="err" style="margin-top:10px;display:none"></div></div>'+
     "</form>"+
     (S.offline?'<div class="hint">O sistema não conseguiu falar com o servidor. Verifique se o serviço está no ar.</div>':"")+
   "</div></div></div>";
}
function ligarLogin(){
  var f=document.getElementById("fLogin"); if(!f) return;
  f.addEventListener("submit",async function(ev){
    ev.preventDefault();
    var erro=document.querySelector("#lErr .err");
    var u=document.getElementById("lUser").value.trim().toLowerCase();
    var p=document.getElementById("lPass").value;
    try{
      var usuario;
      if(S.precisaPrimeiro){
        var nome=document.getElementById("lNome").value.trim();
        if(p.length<6) throw new Error("A senha precisa de pelo menos 6 caracteres.");
        usuario=await Store.primeiroAcesso(nome,u,p);
        S.precisaPrimeiro=false;
      } else {
        usuario=await Store.login(u,p);
      }
      S.sess={id:usuario._id,login:usuario.login,nome:usuario.nome,perfil:usuario.perfil};
      await carregar();
      if(can("log.ler")) await lerLog();
      S.route="painel"; render();
    }catch(e){ erro.style.display="flex"; erro.textContent=e.message||"Não foi possível entrar."; }
  });
}

/* ==========================================================================
   NAVEGAÇÃO
   ========================================================================== */
var MENU=[
 {grp:"Projeto",itens:[{r:"painel",l:"Painel"},{r:"obras",l:"Obras"}]},
 {grp:"Cadastros base",itens:[
   {r:"concessionarias",l:"Concessionárias",c:"concessionarias"},
   {r:"municipios",l:"Municípios e constantes",c:"municipios"},
   {r:"materiais",l:"Materiais",c:"materiais"},
   {r:"servicos",l:"Serviços",c:"servicos"},
   {r:"precos_referencia",l:"Preços, fabricantes e fornecedores",c:"precos_referencia"},
   {r:"custos_padrao",l:"Custos e impostos padrão"},
   {r:"modelos_documentos",l:"Modelos de documentos"},
   {r:"fornecedores",l:"Fornecedores",c:"fornecedores"},
   {r:"fabricantes",l:"Fabricantes",c:"fabricantes"},
   {r:"unidades",l:"Unidades",c:"unidades"}]},
 {grp:"Tabelas normativas",itens:[
   {r:"anexo1",l:"Anexo 1 — consumo",c:"anexo1"},
   {r:"ged",l:"GED aplicável",c:"ged"},
   {r:"ged3738",l:"GED 3738 (anterior)",c:"ged3738"},
   {r:"normas",l:"Normas técnicas",c:"normas"},
   {r:"padroes",l:"Padrões de instalação",c:"padroes"},
   {r:"especificacoes",l:"Especificações técnicas",c:"especificacoes"},
   {r:"aprovados",l:"Fornecedores aprovados",c:"fornecedores_aprovados"},
   {r:"cabos",l:"Dados técnicos de cabos",c:"cabos"},
   {r:"cintas",l:"Diâmetro de poste e cintas",c:"cintas"},
   {r:"cabos_qt",l:"Cabos — queda de tensão",c:"cabos_qt"},
   {r:"trafos",l:"Transformadores",c:"trafos"},
   {r:"luminarias",l:"Luminárias",c:"luminarias"},
   {r:"empreendimentos",l:"Tipos de empreendimento",c:"empreendimentos"},
   {r:"est_sec",l:"Estruturas secundárias por ângulo",c:"estruturas"},
   {r:"est_prim",l:"Estruturas primárias por ângulo",c:"estruturas"},
   {r:"tracao",l:"Tração de cabos — GED 3648",c:"tracao"},
   {r:"postes_cap",l:"Postes — capacidade útil",c:"postes"},
   {r:"postes_geo",l:"Postes — geometria",c:"postes"},
   {r:"postes_disp",l:"Postes — alturas disponíveis",c:"postes"},
   {r:"estruturas_rc",l:"Estruturas da rede compacta",c:"estruturas_rc"},
   {r:"est_sec_cod",l:"Estrutura secundária — códigos",c:"estruturas_sec"},
   {r:"est_sec_tab",l:"Estrutura secundária — por deflexão",c:"estruturas_sec"},
   {r:"cintas_est",l:"Cintas por estrutura",c:"cintas_estruturas"},
   {r:"elk_demanda",l:"Elektro — demanda por unidade (Tab. 17)",c:"elektro"},
   {r:"elk_trafos",l:"Elektro — limite do transformador (Tab. 19)",c:"elektro"},
   {r:"elk_cabos",l:"Elektro — cabos de BT (Tab. 26)",c:"elektro"},
   {r:"elektro_mat",l:"Elektro — materiais",c:"elektro_materiais"},
   {r:"elektro_est",l:"Elektro — estruturas (fichas)",c:"elektro_estruturas"},
   {r:"elektro_eq",l:"Elektro — equivalência de estruturas",c:"elektro_equivalencias"},
   {r:"composicao",l:"Composição das estruturas",c:"composicao"},
   {r:"lista_modelo",l:"Lista — linhas e origem",c:"lista_modelo"},
   {r:"lista_sec",l:"Lista — ferragens do secundário",c:"lista_tabelas"},
   {r:"lista_term",l:"Lista — terminais do transformador",c:"lista_tabelas"},
   {r:"lista_apoio",l:"Lista — tabelas auxiliares"}]},
 {grp:"Administração",itens:[{r:"usuarios",l:"Usuários e perfis"},{r:"registro",l:"Registro de operações"}]}
];
function grupoPorNome(n){ var r=null; MENU.forEach(function(g){ if(g.grp===n) r=g; }); return r; }
function grupoAberto(g){
  if(S.grupos[g.grp]!==undefined) return S.grupos[g.grp];
  return g.itens.some(function(i){ return i.r===S.route; });
}
function viewRail(){
  var h='<aside class="rail"><div class="rail-head"><div class="logo">GPO RDAS</div>'+
    '<div class="sysname">Engenharia e gestão de obra</div></div><nav>';
  MENU.forEach(function(g){
    if(g.grp==="Administração"&&!can("user.ler")&&!can("log.ler")) return;
    var aberto=grupoAberto(g);
    h+='<div class="grp'+(aberto?" aberto":"")+'" data-grp="'+esc(g.grp)+'">'+esc(g.grp)+'<span class="seta">\u203A</span></div>';
    h+='<div class="grp-itens'+(aberto?"":" fechado")+'">';
    g.itens.forEach(function(it){
      var n="";
      if(it.c){ var ln=TAB[it.r]?listaTab(TAB[it.r]).length:items(it.c).length; n=ln?String(ln):"—"; }
      if(it.r==="obras") n=String(obrasVisiveis().length);
      // As tabelas da Elektro só aparecem para a Elektro; Anexo 1 e GED 3738 só para a CPFL.
      var pa=perfilConcessionaria(concessionariaAtiva());
      if(/^elektro/.test(it.c||"")&&pa!=="Elektro") return;
      if((it.c==="anexo1"||it.c==="ged3738")&&pa==="Elektro") return;
      if(it.r==="usuarios"){ if(!can("user.ler")) return; n=String(S.usuarios.length); }
      if(it.r==="registro"&&!can("log.ler")) return;
      h+='<a data-r="'+it.r+'" class="'+(S.route===it.r?"on":"")+'">'+esc(it.l)+'<span class="n">'+n+"</span></a>";
    });
    h+="</div>";
  });
  h+="</nav><div class=\"rail-foot\">Versão 1.0</div></aside>";
  return h;
}
function viewTop(){
  var p=PERFIS[S.sess.perfil], ci=concessionariaInfo(concessionariaAtiva());
  return '<div class="topbar"><div style="display:flex;align-items:center;gap:12px">'+
    "<strong style=\"font-size:13.5px\">"+esc(tituloRota())+"</strong>"+
    (ci?'<span class="conc-chip" title="Concessionária em uso">'+esc(ci.nome)+
      (ci.gedVigente?' <span class="norma">'+esc(/^\d+$/.test(ci.gedVigente)?"GED "+ci.gedVigente:ci.gedVigente)+"</span>":"")+
      (S.rascunho?"":'<button class="linkbtn" id="btnTrocarConc">Trocar</button>')+"</span>":"")+
    (S.offline?'<span class="chip bad">Sem conexão com o servidor</span>':"")+
    '</div><div class="who"><span class="chip">'+esc(p.nome)+"</span>"+
    '<div class="avatar">'+esc(initials(S.sess.nome))+"</div>"+
    '<span style="color:var(--text-2)">'+esc(S.sess.nome)+"</span>"+
    '<button class="linkbtn" id="btnSair">Sair</button></div></div>';
}
function tituloRota(){
  var t=""; MENU.forEach(function(g){ g.itens.forEach(function(i){ if(i.r===S.route) t=i.l; }); });
  ABAS_OBRA.forEach(function(x){ if(x.r===S.route) t=x.l; });
  return t||"Painel";
}

/* ==========================================================================
   PAINEL
   ========================================================================== */
function viewPainel(){
  var totCad=items("concessionarias").length+items("municipios").length+items("materiais").length+
             items("servicos").length+items("fornecedores").length+items("fabricantes").length+items("unidades").length;
  var totNorm=items("normas").length+items("padroes").length+items("especificacoes").length+
              items("fornecedores_aprovados").length+items("ged").length+items("ged3738").length+items("cintas").length;
  var pend=0, completas=0;
  obrasVisiveis().forEach(function(o){ var e=validarObra(o); if(e.length===0) completas++; else pend+=e.length; });

  var h='<div class="phead"><div><h2>Painel</h2>'+
    '<p class="desc">Cadastros, tabelas normativas e obras do sistema.</p></div>'+
    (can("obra.edit")?'<div class="actions"><button class="btn" id="btnNovaObra">Nova obra</button></div>':"")+"</div>";

  h+='<div class="grid g4" style="margin-bottom:18px">'+
    '<div class="stat line-70"><div class="k">Registros de cadastro</div><div class="v">'+num(totCad)+
      '</div><div class="f">Concessionárias, municípios, materiais, serviços, fornecedores, fabricantes e unidades</div></div>'+
    '<div class="stat line-50"><div class="k">Registros normativos</div><div class="v">'+num(totNorm)+
      '</div><div class="f">Normas, padrões, especificações e tabelas, com data de revisão editável</div></div>'+
    '<div class="stat line-10"><div class="k">Obras cadastradas</div><div class="v">'+num(obrasVisiveis().length)+
      '</div><div class="f">'+num(completas)+" com folha de dados completa</div></div>"+
    '<div class="stat line-35"><div class="k">Pendências de consistência</div><div class="v">'+num(pend)+
      '</div><div class="f">Campos obrigatórios ou fora de formato nas obras abertas</div></div></div>';

  h+='<div class="grid g2"><div class="panel"><div class="panel-h"><div><h3>Módulos do sistema</h3>'+
     '<p class="sub">O que já está disponível e o que está em desenvolvimento</p></div></div><div class="panel-b">'+
     [["Cadastros base","disponível","Concessionárias, municípios, materiais, serviços, fornecedores, fabricantes e unidades"],
      ["Tabelas normativas","disponível","Normas, padrões, especificações, fornecedores aprovados, GED e cabos"],
      ["Folha de dados","disponível","Cliente, obra, projeto e empreiteira, com validação em tela"],
      ["Usuários e perfis","disponível","Quatro perfis de acesso e registro das operações"],
      ["Motor de engenharia","em desenvolvimento","Demanda, vãos entre pontos, queda de tensão e esforço mecânico"],
      ["Lista de materiais","disponível","Quantidades por estrutura, ajuste manual e quantidade para cotação"],
      ["Custos e resultado","em desenvolvimento","Preços, impostos por tipo de nota, custos operacionais e resultado"],
      ["Documentos e TAGs","em desenvolvimento","Memorial descritivo, termos, laudos e exportação"]]
     .map(function(r){ return '<div class="kv"><span>'+esc(r[0])+"</span><span>"+
       (r[1]==="disponível"?'<span class="chip ok">disponível</span>':'<span class="chip warn">em desenvolvimento</span>')+
       '<div class="note" style="margin-top:3px">'+esc(r[2])+"</div></span></div>"; }).join("")+
     "</div></div>";

  h+='<div class="panel"><div class="panel-h"><div><h3>Obras recentes</h3><p class="sub">Estado da folha de dados</p></div></div>';
  if(!obrasVisiveis().length){
    h+='<div class="empty"><h4>Nenhuma obra cadastrada</h4><p>Crie a primeira obra para preencher a folha de dados e acompanhar a conferência de consistência.</p></div>';
  } else {
    h+='<div class="tbl-wrap"><table><thead><tr><th>Empreendimento</th><th>Município</th><th>Consistência</th><th></th></tr></thead><tbody>';
    obrasVisiveis().slice().sort(function(a,b){ return (b.atualizadoEm||"").localeCompare(a.atualizadoEm||""); }).slice(0,6).forEach(function(o){
      var e=validarObra(o);
      h+="<tr><td><strong>"+esc(o.empreendimento||"(sem nome)")+"</strong></td><td>"+esc(o.municipio||"—")+"</td><td>"+
        (e.length?'<span class="chip bad">'+e.length+" pendência"+(e.length>1?"s":"")+"</span>":'<span class="chip ok">completa</span>')+
        '</td><td style="text-align:right"><button class="btn ghost sm" data-obra="'+esc(o._id)+'">Abrir</button></td></tr>';
    });
    h+="</tbody></table></div>";
  }
  return h+"</div></div>";
}

/* ==========================================================================
   OBRAS E FOLHA DE DADOS
   ========================================================================== */
function obraPorId(id){ var o=null; S.obras.forEach(function(x){ if(x._id===id) o=x; }); return o; }
function abrirFolha(id){
  var o=obraPorId(id);
  if(!o) return;
  S.obraId=id;
  S.rascunho=sincronizarDerivados(JSON.parse(JSON.stringify(o)));
  S.original=JSON.stringify(S.rascunho);
  S.salvoEm=null;
  S.route="folha";
}
/* Campos que não se digitam: saem do município escolhido. Derivados na abertura
   e antes de cada gravação, para que uma obra vinda do banco nunca mostre vazio
   um valor que o cadastro já sabe. */
function sincronizarDerivados(o){
  if(!o) return o;
  /* A concessionária é escolhida na criação e não muda. O município só traz a
     UF; obra antiga sem concessionária herda a dele. */
  var m=municipioInfo(o.municipio);
  if(m){ o.uf=m.uf; if(!o.concessionaria) o.concessionaria=m.concessionaria; }
  var mc=municipioInfo(o.municipioCli); if(mc) o.ufCli=mc.uf;
  var me=municipioInfo(o.munEmp);       if(me) o.ufEmp=me.uf;
  return o;
}
function emObra(){ return S.route==="folha"||S.route==="topologia"||S.route==="queda"||S.route==="esforco"||S.route==="cintasobra"||S.route==="lista"||S.route==="custos"||S.route==="cronograma"||S.route==="tags"||S.route==="documentos"||S.route==="validacao"; }
function marcarSujo(){
  var bar=document.querySelector(".salvabar");
  if(bar&&!bar.classList.contains("sujo")){
    bar.classList.add("sujo");
    bar.querySelector(".estado").innerHTML='<span class="ponto"></span>Alterações não salvas';
    bar.querySelectorAll("button").forEach(function(b){ b.disabled=false; });
  }
}
function folhaAlterada(){ return !!S.rascunho && JSON.stringify(S.rascunho)!==S.original; }
function fecharFolha(){ S.rascunho=null; S.original=""; S.salvoEm=null; }
async function salvarFolha(){
  if(!S.rascunho||S.salvando) return true;
  S.salvando=true;
  try{
    S.rascunho.revisoes=revisoesAtuais();
    sincronizarDerivados(S.rascunho);
    await Store.salvarObra(S.rascunho);
    var i=-1; S.obras.forEach(function(x,k){ if(x._id===S.rascunho._id) i=k; });
    S.rascunho.atualizadoEm=new Date().toISOString();
    S.rascunho.atualizadoPor=S.sess.nome;
    if(i>=0) S.obras[i]=JSON.parse(JSON.stringify(S.rascunho));
    S.original=JSON.stringify(S.rascunho);
    S.salvoEm=new Date();
    await Store.registrar("Salvou obra",S.rascunho._id,S.rascunho.empreendimento||"(sem nome)");
    S.salvando=false;
    toast("Obra salva");
    return true;
  }catch(e){
    S.salvando=false;
    toast("Não foi possível salvar: "+e.message);
    return false;
  }
}
function confirmarSaida(depois){
  if(!folhaAlterada()) { fecharFolha(); depois(); return; }
  var bg=modal("Alterações não salvas",
    "<p>Esta obra tem alterações que ainda não foram gravadas.</p>",
    async function(){ if(await salvarFolha()){ fecharFolha(); depois(); return true; } return false; },
    "Salvar e sair");
  var rodape=bg.querySelector(".modal-f");
  var descartar=el('<button class="btn danger">Sair sem salvar</button>');
  descartar.addEventListener("click",function(){ bg.remove(); fecharFolha(); depois(); });
  rodape.insertBefore(descartar,rodape.firstChild);
}
function viewObras(){
  var h='<div class="phead"><div><h2>Obras da '+esc(S.concessionaria||"concessionária")+"</h2>"+
    '<p class="desc">Cada obra guarda a própria folha de dados. Os cadastros ficam fora dela e são apenas referenciados.</p></div>'+
    (can("obra.edit")?'<div class="actions"><button class="btn" id="btnNovaObra">Nova obra</button></div>':"")+"</div>";
  if(!obrasVisiveis().length) return h+'<div class="panel"><div class="empty"><h4>Nenhuma obra cadastrada</h4>'+
    "<p>A folha de dados confere os campos obrigatórios enquanto você digita e aponta o que falta antes do cálculo.</p></div></div>";
  h+='<div class="panel"><div class="tbl-wrap"><table><thead><tr><th>Empreendimento</th><th>Cliente</th><th>Município</th>'+
    "<th>Concessionária</th><th>Energização</th><th>Consistência</th><th>Situação</th><th>Atualizada</th><th></th></tr></thead><tbody>";
  obrasVisiveis().slice().sort(function(a,b){ return (b.atualizadoEm||"").localeCompare(a.atualizadoEm||""); }).forEach(function(o){
    var e=validarObra(o), pr=Math.round((1-e.length/totalCampos(o))*100);
    h+="<tr><td><strong>"+esc(o.empreendimento||"(sem nome)")+"</strong></td><td>"+esc(o.cliente||"—")+"</td><td>"+
      esc(o.municipio||"—")+"</td><td>"+esc(o.concessionaria||"—")+'</td><td class="num">'+
      (o.dataEnergizacao?esc(o.dataEnergizacao.split("-").reverse().join("/")):"—")+"</td><td>"+
      (e.length?'<span class="chip bad">'+e.length+" pendente"+(e.length>1?"s":"")+"</span>":'<span class="chip ok">completa '+pr+"%</span>")+
      "</td><td>"+(obraConcluida(o)?'<span class="chip ok">Concluída em '+esc(dataBR(o.dataConclusao))+"</span>"
        :(o.baseReaberta?'<span class="chip warn">Reaberta</span>':'<span class="pill">Em andamento</span>'))+
      '</td><td class="num" style="color:var(--muted);font-size:12px">'+fmtDT(o.atualizadoEm)+
      '</td><td style="text-align:right;white-space:nowrap"><button class="btn ghost sm" data-obra="'+esc(o._id)+'">Abrir</button>'+
      (can("obra.edit")&&(!obraConcluida(o)||S.sess.perfil==="admin")?' <button class="btn danger sm" data-del-obra="'+esc(o._id)+'">Excluir</button>':"")+"</td></tr>";
  });
  return h+'</tbody></table></div><div class="tbl-foot"><span>'+obrasVisiveis().length+" obra"+(obrasVisiveis().length>1?"s":"")+"</span></div></div>";
}

// Opções válidas de um campo de seleção, na forma [valor, rótulo].
function opcoesDe(c){
  if(c.tipo==="municipio"){
    var conc=c.k==="municipio"&&S.rascunho?S.rascunho.concessionaria:null;
    return items("municipios").filter(function(m){ return !conc||m.concessionaria===conc; })
      .map(function(m){ return [m.municipio, m.municipio+" / "+m.uf]; });
  }
  if(c.tipo==="atividade") return anexo1Tipos().map(function(a){ return [a.tipo, a.tipo]; });
  if(c.tipo==="ligacao") return anexo1Ligacoes().map(function(l){ return [l.codigo, l.nome]; });
  if(c.tipo==="luminaria") return items("luminarias").map(function(x){
    return [x.modelo, x.modelo+(x.consumo?" · "+num(x.consumo,3)+" kVA":"")+(x.tipo?" · "+x.tipo:"")]; });
  if(c.tipo==="cabo"){
    if(ehElektro(S.rascunho)) return (elkTabela().cabos||[]).map(function(x){ return [String(x.bitola), x.bitola+" mm² · "+x.formacao]; });
    return items("cabos_qt").filter(function(x){ return x.coef["380_1"]!==null; })
      .map(function(x){ return [x.bitola, x.bitola+" "+x.unidade+" · "+num(x.amperagem)+" A"]; });
  }
  if(c.tipo==="select") return (c.ops||[]).map(function(x){ return [x,x]; });
  if(c.tipo==="concessionaria") return items("concessionarias").map(function(x){ return [x.nome, x.nome+(x.perfil==="Elektro"?" · cálculo Elektro":"")]; });
  return null;
}
// Valor gravado que saiu da lista, por troca de tabela ou de cadastro.
// Município é lista aberta: o cliente pode ser de qualquer região, então um
// nome fora do cadastro é aceito — só não traz constante nenhuma.
function valorOrfao(c,v){
  if(c.tipo==="municipio") return false;
  if(v===undefined||v===null||String(v).trim()==="") return false;
  var ops=opcoesDe(c);
  if(!ops||!ops.length) return false;
  return !ops.some(function(par){ return String(par[0])===String(v); });
}
/* Data em AAAA-MM-DD vira dd/mm/aaaa para digitação, e volta na gravação. */
function dataBR(iso){
  var m=String(iso||"").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m?m[3]+"/"+m[2]+"/"+m[1]:(iso||"");
}
function dataISO(br){
  var s=String(br||"").trim();
  var m=s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if(!m) return /^\d{4}-\d{2}-\d{2}$/.test(s)?s:"";
  var d=Number(m[1]), mes=Number(m[2]), a=Number(m[3]);
  if(d<1||d>31||mes<1||mes>12) return "";
  return m[3]+"-"+m[2]+"-"+m[1];
}
/* Vai pondo as barras enquanto o usuário digita os números. */
function mascaraData(v){
  var d=String(v||"").replace(/\D/g,"").slice(0,8);
  if(d.length<=2) return d;
  if(d.length<=4) return d.slice(0,2)+"/"+d.slice(2);
  return d.slice(0,2)+"/"+d.slice(2,4)+"/"+d.slice(4);
}

function campoHTML(c,o,errs){
  var err=null; errs.forEach(function(e){ if(e.k===c.k) err=e; });
  var v=o[c.k]===undefined||o[c.k]===null?"":o[c.k];
  var req=obrigatorio(c,o);
  var dis=(!podeEditarObra()||c.ro||(c.roSe&&c.roSe(o)))?" disabled":"";
  var inner;
  /* Município é lista aberta: sugere os cadastrados, mas aceita qualquer nome,
     porque há cliente de região que ainda não está na base. */
  if(c.tipo==="municipio"){
    var lista="mun-"+c.k;
    inner='<input type="text" list="'+lista+'" data-k="'+c.k+'" value="'+esc(v)+'" autocomplete="off"'+dis+'>'+
      '<datalist id="'+lista+'">'+(function(){ var rep=nomesMunicipioRepetidos(); return items("municipios").map(function(m){
        var v=rep[m.municipio]>1?m.municipio+" / "+m.uf:m.municipio;
        return '<option value="'+esc(v)+'">'+esc(m.municipio+" / "+m.uf+" · "+(m.concessionaria||""))+"</option>"; }).join(""); })()+"</datalist>";
  } else if(c.tipo==="select"||c.tipo==="atividade"||c.tipo==="ligacao"||c.tipo==="luminaria"||c.tipo==="cabo"||c.tipo==="concessionaria"){
    var ops=[];
    var pares=opcoesDe(c)||[];
    var orfao=valorOrfao(c,v);
    inner='<select data-k="'+c.k+'"'+dis+'>'+
      (orfao?'<option value="'+esc(v)+'" selected>'+esc(v)+" (fora da lista atual)</option>":"")+
      '<option value=""'+(!orfao&&!v?" selected":"")+">—</option>"+
      pares.map(function(par){
        return '<option value="'+esc(par[0])+'"'+(String(v)===String(par[0])?" selected":"")+">"+esc(par[1])+"</option>"; }).join("")+"</select>";
  } else if(c.tipo==="textarea"){
    inner='<textarea data-k="'+c.k+'" rows="2"'+dis+">"+esc(v)+"</textarea>";
  } else if(c.tipo==="imagem"){
    var figs=figurasDe(v), img=figs[0]||"", dePdf=img&&o&&o[c.k+"Pdf"];
    inner='<div class="img-campo">'+(img?figs.map(function(u,i){ return '<img src="'+esc(u)+'" alt="'+esc(c.l+(figs.length>1?" "+(i+1):""))+'">'; }).join(""):'<span class="img-vazio">Nenhuma imagem</span>')+
      (dePdf?'<span class="img-vazio">'+esc(dePdf)+"</span>":"")+
      (dis?"":'<label class="btn ghost sm">'+(img?(c.pdf?"Trocar":"Trocar imagem"):(c.pdf?"Escolher imagem ou PDF":"Escolher imagem"))+
        '<input type="file" accept="image/png,image/jpeg,image/webp,image/gif'+(c.pdf?',application/pdf,.pdf':'')+'" data-img="'+c.k+'"'+(c.pdf?' data-img-pdf="1"':"")+' style="display:none"></label>'+
        (img?'<button type="button" class="btn ghost sm" data-img-tirar="'+c.k+'">Tirar</button>':""))+"</div>";
  } else {
    var t=c.tipo==="number"?"number":(c.tipo==="date"?"date":"text");
    /* A data vai como texto com máscara, para poder ser digitada direto.
       O valor continua gravado em AAAA-MM-DD. */
    if(c.tipo==="date")
      inner='<input type="text" data-k="'+c.k+'" data-data="1" value="'+esc(dataBR(v))+
        '" placeholder="dd/mm/aaaa" inputmode="numeric" maxlength="10" autocomplete="off"'+dis+">";
    else
      inner='<input type="'+t+'" data-k="'+c.k+'" value="'+esc(v)+'"'+
        (c.step?' step="'+c.step+'"':"")+(c.min!==undefined?' min="'+c.min+'"':"")+(c.max!==undefined?' max="'+c.max+'"':"")+dis+">";
  }
  return '<div class="fld c'+(c.w||2)+(err?" bad":"")+'"><label>'+esc(c.l)+(req?'<span class="req">*</span>':"")+"</label>"+inner+
    (err?'<div class="err">'+esc(err.msg)+"</div>":"")+
    (c.drv?'<div class="drv">'+esc(typeof c.drv==="function"?c.drv(o):c.drv)+"</div>":"")+
    (c.nota&&!err?'<div class="drv">'+esc(c.nota)+"</div>":"")+"</div>";
}

/* Cabeçalho comum das telas de uma obra: título, abas e barra de gravação. */
var ABAS_OBRA=[{r:"folha",l:"Folha de dados"},{r:"topologia",l:"Vãos entre pontos"},{r:"queda",l:"Queda de tensão"},{r:"esforco",l:"Esforço mecânico"},{r:"cintasobra",l:"Cintas e suporte"},{r:"lista",l:"Lista de materiais"},{r:"custos",l:"Custos e resultado"},{r:"cronograma",l:"Cronograma"},{r:"tags",l:"TAGs do projeto"},{r:"documentos",l:"Documentos"},{r:"validacao",l:"Validação"}];
function cabecalhoObra(o,desc){
  var concl=obraConcluida(o);
  var h='<div class="obra-topo'+(TOPO_PRESO?" preso":"")+'"><div class="phead"><div><h2>'+esc(o.empreendimento||"Nova obra")+"</h2></div>"+
    '<div class="actions">'+(AUD_MONTA[S.route]?'<button class="btn ghost" id="btnAuditoria">Auditoria de cálculo</button>':"")+
    ((o.trechos||[]).length||S.route==="folha"||S.route==="topologia"?'<button class="btn ghost" id="btnExcel" title="Todas as abas da obra num arquivo .xlsx">Exportar Excel</button>'+
      (S.route!=="documentos"?'<button class="btn ghost" id="btnPdfAba" title="Abre a impressão desta aba; escolha Salvar como PDF">PDF desta aba</button>':""):"")+
    (!concl&&can("obra.edit")?'<button class="btn ghost" id="btnConcluir">Concluir obra</button>':"")+
    (concl&&S.sess&&S.sess.perfil==="admin"?'<button class="btn ghost" id="btnReabrir">Reabrir obra</button>':"")+
    '<button class="btn ghost" id="btnVoltar">Voltar para obras</button></div></div>';
  /* Concessionária, norma e situação sempre à vista. Concluída, a obra fica só
     leitura e calcula com as tabelas da data da conclusão. */
  var ci=concessionariaInfo(o.concessionaria);
  h+='<div class="obra-base'+(concl?" concluida":"")+'">'+
    "<span><strong>"+esc(o.concessionaria||"Sem concessionária")+"</strong>"+(ci&&ci.gedVigente?" · "+esc(/^\d+$/.test(ci.gedVigente)?"GED "+ci.gedVigente:ci.gedVigente):"")+"</span>"+
    (concl?'<span class="chip ok">Concluída em '+esc(dataBR(o.dataConclusao))+"</span>"+
            '<span class="note">Cálculos congelados nas tabelas vigentes nessa data. Só leitura'+(o.concluidaPor?" · por "+esc(o.concluidaPor):"")+".</span>"
          :(o.baseReaberta?'<span class="chip warn">Reaberta</span><span class="note">Calcula com as tabelas de '+esc(dataBR(o.baseReaberta.data))+" até ser concluída de novo.</span>"
           :'<span class="chip">Em andamento</span><span class="note">Calcula com as tabelas vigentes hoje.</span>'))+
    "</div>";
  h+='<div class="tabs">'+ABAS_OBRA.filter(function(a){ return abaNoEscopo(o,a.r); }).map(function(a){
    return '<button data-aba="'+a.r+'" class="'+(S.route===a.r?"on":"")+'">'+esc(a.l)+"</button>"; }).join("")+"</div>";
  var sujo=folhaAlterada();
  h+='<div class="salvabar'+(sujo?" sujo":"")+'"><div class="estado">'+
    (sujo?'<span class="ponto"></span>Alterações não salvas'
        :(S.salvoEm?'<span class="ok">✓</span>Salvo às '+S.salvoEm.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"})
                   :'<span class="ok">✓</span>Sem alterações pendentes'))+
    '</div><div class="acoes">'+
    '<button class="btn ghost sm" id="btnDescartar"'+(sujo?"":" disabled")+'>Descartar</button>'+
    '<button class="btn" id="btnSalvar"'+(sujo&&podeEditarObra()?"":" disabled")+'>'+
    (S.salvando?"Salvando…":"Salvar")+'</button></div></div></div>'+
    (desc?'<p class="obra-desc">'+esc(desc)+"</p>":"");
  return h;
}
/* Painel da obra congelado (homologação 17/12): título, botões, situação, barra de gravação
   e abas ficam presos no alto da tela, com altura fixa (a descrição da aba fica logo abaixo
   e rola junto com a página). Aqui só a sombra quando a página rola e a folga para o "ir
   para o campo" não esconder o campo atrás do painel. Em tela baixa ou estreita o painel
   rola normal (CSS). */
var TOPO_PRESO=false, TOPO_PEDIDO=false;
function ajustarTopo(){
  var t=document.querySelector(".obra-topo"), raiz=document.documentElement;
  if(!t){ raiz.style.scrollPaddingTop=""; return; }
  var preso=window.getComputedStyle(t).position==="sticky", y=window.pageYOffset||0;
  var sombra=preso&&y>4;
  if(sombra!==TOPO_PRESO){ TOPO_PRESO=sombra; }
  if(sombra) t.classList.add("preso"); else t.classList.remove("preso");
  raiz.style.scrollPaddingTop=preso?((parseFloat(window.getComputedStyle(t).top)||0)+t.offsetHeight+10)+"px":"";
}
window.addEventListener("scroll",function(){
  if(TOPO_PEDIDO) return; TOPO_PEDIDO=true;
  (window.requestAnimationFrame||setTimeout)(function(){ TOPO_PEDIDO=false; ajustarTopo(); });
},{passive:true});
window.addEventListener("resize",function(){ ajustarTopo(); });

function viewFolha(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var errs=validarObra(o), tot=totalCampos(o);
  var preench=tot-errs.filter(function(e){ return e.tipo==="obrigatorio"; }).length;
  var pct=Math.round(preench/tot*100);
  var mi=municipioInfo(o.municipio);

  var h=cabecalhoObra(o,"Folha de dados do cliente, da obra, do projeto e da empreiteira.");

  h+='<div class="consist'+(errs.length?" bad":"")+'"><div><strong>'+
    (errs.length?errs.length+" ponto"+(errs.length>1?"s":"")+" a resolver":"Folha consistente")+"</strong>"+
    '<div class="note">'+(errs.length?"Resolva os pontos abaixo antes de seguir para o cálculo.":
      "Todos os campos obrigatórios estão preenchidos e nos formatos esperados.")+"</div></div>"+
    '<div class="bar"><i style="width:'+pct+'%"></i></div><span class="mono" style="font-size:12px">'+pct+"%</span></div>";

  /* Obra concluída: as revisões em que o cálculo ficou congelado. */
  if(obraConcluida(o)&&o.revisoes&&Object.keys(o.revisoes).length){
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div>'+
      "<h3>Tabelas usadas no cálculo</h3>"+
      '<p class="sub">Revisões vigentes em '+esc(dataBR(o.dataConclusao))+", quando a obra foi concluída. Mudanças posteriores nas tabelas não alteram esta obra.</p></div></div>"+
      '<div class="tbl-wrap"><table><thead><tr><th>Tabela</th><th>Revisão</th></tr></thead><tbody>'+
      Object.keys(o.revisoes).map(function(k){ return "<tr><td>"+esc(NOME_TABELA[k]||k)+'</td><td class="mono">'+esc(o.revisoes[k])+"</td></tr>"; }).join("")+
      "</tbody></table></div></div>";
  }

  if(errs.length){
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><h3>Pendências</h3></div>'+
      '<div class="panel-b" style="display:flex;flex-wrap:wrap;gap:7px">'+
      errs.map(function(e){ return '<span class="chip '+(e.tipo==="coerencia"||e.tipo==="orfao"?"warn":"bad")+'">'+esc(e.l)+" — "+esc(e.msg)+"</span>"; }).join("")+
      "</div></div>";
  }
  var elkF=ehElektro(o);
  if(elkF){
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Cálculo pela Elektro</h3>'+
      '<p class="sub">A queda de tensão segue a DIS-NOR-012: demanda por unidade da Tabela 17, transformador pela Tabela 19 e cabos da Tabela 26. O esforço mecânico e as cintas não mudam.</p></div></div>'+
      '<div class="panel-b grid g4" style="gap:10px">'+
      [["Concessionária",(mi?mi.concessionaria:o.concessionaria)||"—"],["Tipo de consumidor",o.tipoConsumidorElk||"—"],
       ["Fator de projeção",Number(o.fatorProjecao)>0?num(Number(o.fatorProjecao),2):"—"],["Revisão",rotuloRevisao("elektro")],
       ["Tensão primária nominal",mi?num(mi.tensaoPrimNominal,1)+" kV":"—"],["Classe de tensão",mi?num(mi.classe15_25,0)+" kV":"—"],
       ["Tensão secundária",mi?num(mi.tensaoSecFF,0)+" / "+num(mi.tensaoSecFN,0)+" V":"—"],["UF",mi?mi.uf:(o.uf||"—")]]
      .map(function(r){ return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(r[0])+
        '</div><div class="mono" style="font-size:14px;margin-top:2px">'+esc(r[1]===null||r[1]===undefined?"—":r[1])+"</div></div>"; }).join("")+
      "</div>"+(mi?"":'<div class="panel-b" style="padding-top:0"><p class="note" style="margin:0">O município não está no cadastro: a queda de tensão calcula normalmente, mas o esforço mecânico precisa da UF e da classe de tensão. Cadastre o município em Municípios e constantes com a concessionária Elektro.</p></div>')+"</div>";
  } else if(mi){
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Constantes trazidas pelo município</h3>'+
      '<p class="sub">Preenchidas pelo cadastro e usadas no cálculo de demanda</p></div></div>'+
      '<div class="panel-b grid g4" style="gap:10px">'+
      [["Concessionária",mi.concessionaria],["Constante A",num(mi.constA,4)],["Constante B",num(mi.constB,4)],
       ["Tensão primária nominal",num(mi.tensaoPrimNominal,1)+" kV"],["Classe de tensão",num(mi.classe15_25,0)+" kV"],
       ["Tensão secundária",num(mi.tensaoSecFF,0)+" / "+num(mi.tensaoSecFN,0)+" V"],["UF",mi.uf],
       ["Tabela de kVA",o.gedKvas||"—"]]
      .map(function(r){ return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(r[0])+
        '</div><div class="mono" style="font-size:14px;margin-top:2px">'+esc(r[1]===null||r[1]===undefined?"—":r[1])+"</div></div>"; }).join("")+
      "</div></div>";
  }
  var temOrfao=errs.some(function(e){ return e.tipo==="orfao"; });
  var c1=consumoAnexo1(o.atividadeT1,o.ligacaoT1), c2=consumoAnexo1(o.atividadeT2,o.ligacaoT2);
  if(!elkF&&(o.atividadeT1||o.atividadeT2)&&!temOrfao){
    var linhas=[["Consumidor tipo 1",o.atividadeT1,o.ligacaoT1,c1,Number(o.qtdT1)||0],
                ["Consumidor tipo 2",o.atividadeT2,o.ligacaoT2,c2,Number(o.qtdT2)||0]]
               .filter(function(l){ return l[1]; });
    var total=linhas.reduce(function(s,l){ return s+((l[3]||0)*l[4]); },0);
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Consumo estimado</h3>'+
      '<p class="sub">'+esc(rotuloRevisao("anexo1")==="não informada"?"Anexo 1 — revisão não informada":"Anexo 1 · "+rotuloRevisao("anexo1"))+
      '</p></div></div><div class="tbl-wrap"><table><thead><tr><th>Consumidor</th><th>Tipo de empreendimento</th>'+
      '<th>Ligação</th><th class="num">kWh/mês</th><th class="num">Qtd.</th><th class="num">Total kWh/mês</th></tr></thead><tbody>'+
      linhas.map(function(l){
        return "<tr><td>"+esc(l[0])+"</td><td>"+esc(l[1])+"</td><td>"+esc(l[2]?nomeLigacao(l[2]):"—")+
          '</td><td class="num">'+(l[3]===null?'<span class="chip bad">não previsto</span>':num(l[3]))+
          '</td><td class="num">'+num(l[4])+'</td><td class="num">'+(l[3]===null?"—":num(l[3]*l[4]))+"</td></tr>"; }).join("")+
      (total?'<tr><td colspan="5" style="text-align:right"><strong>Total</strong></td><td class="num"><strong>'+num(total)+"</strong></td></tr>":"")+
      "</tbody></table></div></div>";
  }

  FD.forEach(function(s,i){
    if(!s.campos.some(function(c){ return visivel(c,o); })) return; // seção sem campo visível (Anexo 3 de IP num projeto sem IP)
    var se=errs.filter(function(e){ return e.sec===s.id; }).length;
    h+='<div class="sect" data-sect="'+s.id+'"><div class="sect-h"><h4><span class="idx">'+String(i+1).padStart(2,"0")+"</span>"+
      esc(s.titulo)+(se?' <span class="chip bad">'+se+"</span>":"")+"</h4></div>"+
      '<div class="sect-b">'+
      (s.id==="empreiteira"&&podeEditarObra()?
        '<div style="margin-bottom:10px"><button class="btn ghost sm" id="btnRepetirEmp">Repetir empreiteira da última obra</button>'+
        '<span class="drv" style="display:inline-block;margin-left:8px">Traz todos os campos desta seção da obra gravada mais recentemente.</span></div>':"")+
      '<div class="fgrid">'+s.campos.filter(function(c){ return visivel(c,o); })
        .map(function(c){ return campoHTML(c,o,errs); }).join("")+"</div></div></div>";
  });
  return h+'<p class="note">As alterações só vão para o banco quando você clicar em Salvar.</p>';
}

/* ==========================================================================
   VÃOS ENTRE PONTOS
   Três grades: transformadores, pontos e trechos. Juntas formam a topologia
   que a queda de tensão e o esforço mecânico percorrem.
   ========================================================================== */
function proximoId(lista,prefixo){
  var n=0;
  (lista||[]).forEach(function(x){
    var m=String(x.id||"").replace(prefixo||"","");
    if(/^\d+$/.test(m)) n=Math.max(n,Number(m));
  });
  return (prefixo||"")+(n+1);
}
/* Grade editável ligada a uma lista da obra.
   Com rotulo nulo as linhas são fixas: sem botão de adicionar nem de excluir,
   usado quando a grade só complementa linhas que nascem em outra aba.
   c.pula(r) deixa a linha de fora sem mudar o índice das demais. */
function grade(titulo,sub,chave,colunas,linhas,rotulo,acoes){
  var editavel=podeEditarObra();
  var fixa=(rotulo===null);
  var h='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>'+esc(titulo)+"</h3>"+
    (sub?'<p class="sub">'+esc(sub)+"</p>":"")+"</div>"+
    (editavel&&!fixa?'<div class="actions">'+(acoes||"")+'<button class="btn sm" data-add="'+chave+'">Adicionar '+esc(rotulo)+"</button></div>":"")+"</div>";
  var pula=colunas.pula||function(){ return false; };
  var visiveis=linhas.filter(function(r){ return !pula(r); });
  if(!visiveis.length) return h+'<div class="empty" style="padding:28px"><p>'+
    (fixa?"Nada para mostrar ainda.":"Nenhum "+esc(rotulo)+" lançado.")+"</p></div></div>";
  h+='<div class="tbl-wrap"><table><thead><tr>'+
    colunas.map(function(c){ return "<th"+(c.num?' class="num"':"")+' style="min-width:'+(c.w||80)+'px">'+esc(c.l)+"</th>"; }).join("")+
    (editavel&&!fixa?"<th></th>":"")+"</tr></thead><tbody>";
  // Ordem de exibição (colunas.ordem) e faixas de grupo (colunas.grupo): o data-i continua
  // sendo a posição real na lista. colunas.inserir põe o botão de inserir linha abaixo.
  var ordem=colunas.ordem||linhas.map(function(r,i){ return i; }), grpAnt=null;
  var nCol=colunas.length+(editavel&&!fixa?1:0);
  ordem.forEach(function(i){
    var r=linhas[i]; if(!r||pula(r)) return;
    if(colunas.grupo){ var gl=colunas.grupo(r,i); if(gl!==grpAnt){ grpAnt=gl; h+='<tr class="grade-grupo"><td colspan="'+nCol+'">'+gl+"</td></tr>"; } }
    h+="<tr>"+colunas.map(function(c){
      if(c.calc) return "<td"+(c.num?' class="num"':"")+">"+c.calc(r,i)+"</td>";
      var v=c.val?c.val(r,i):r[c.k]; if(v===undefined||v===null) v="";
      var attr=' data-g="'+chave+'" data-i="'+i+'" data-k="'+c.k+'"'+(editavel?"":" disabled");
      var cor=c.cor?c.cor(r,i):null;
      if(cor) attr+=' title="'+esc(cor.t)+'"';
      if(c.ops) return '<td><select'+attr+(cor?' class="tr-c'+cor.k+'"':"")+'><option value="">'+esc((typeof c.vazio==="function"?c.vazio(r):c.vazio)||"—")+"</option>"+
        c.ops(r).map(function(p){ return '<option value="'+esc(p[0])+'"'+(String(v)===String(p[0])?" selected":"")+">"+esc(p[1])+"</option>"; }).join("")+"</select></td>";
      var cls=(c.destaque&&Number(v)>0)?' class="tem-valor"':(cor?' class="tr-c'+cor.k+'"':"");
      return "<td"+(c.num?' class="num"':"")+'><input type="'+(c.tipo||"text")+'"'+attr+cls+(c.destaque?' data-destaque="1"':"")+' value="'+esc(v)+'"'+
        (c.step?' step="'+c.step+'"':"")+(c.min!==undefined?' min="'+c.min+'"':"")+(c.max!==undefined?' max="'+c.max+'"':"")+
        (c.ph?' placeholder="'+esc(typeof c.ph==="function"?c.ph(r):c.ph)+'"':"")+"></td>";
    }).join("")+
    (editavel&&!fixa?'<td style="text-align:right;white-space:nowrap">'+(colunas.inserir?'<button class="btn ghost sm" data-ins="'+chave+'" data-i="'+i+'" title="Inserir uma linha abaixo desta">+ Linha</button> ':"")+
      '<button class="btn danger sm" data-del="'+chave+'" data-i="'+i+'">Excluir</button></td>':"")+"</tr>";
  });
  return h+"</tbody></table></div></div>";
}

/* Item 1 do João: "3-2-1", "T1-A" ou "3 4 5 FT 6" vira um vão para cada par
   seguido. Cada nome pode ser o número do ponto, a letra dele ou o
   transformador (vale o ponto onde ele está). "9 a 12" é intervalo. O vão
   novo herda trafo, classificação e bitola da última linha; o comprimento
   fica em branco. Vão que já existe, em qualquer sentido, não é repetido. */
function resolverPonto(o,nome){
  var up=String(nome).trim().toUpperCase(), r=null;
  (o.pontos||[]).forEach(function(p){ if(r===null&&String(p.id).toUpperCase()===up) r=String(p.id); });
  if(r===null) (o.pontos||[]).forEach(function(p){ if(r===null&&p.letra&&String(p.letra).toUpperCase()===up) r=String(p.id); });
  if(r===null) (o.trafos||[]).forEach(function(t){ if(r===null&&String(t.id).toUpperCase()===up&&t.ponto) r=String(t.ponto); });
  return r;
}
function lerSequencia(texto){
  var tk=String(texto||"").trim().split(/[\s,;>\u2013-]+/).filter(Boolean), out=[];
  for(var i=0;i<tk.length;i++){
    if(/^a$/i.test(tk[i])&&out.length&&tk[i+1]&&/^\d+$/.test(out[out.length-1])&&/^\d+$/.test(tk[i+1])){
      var de=Number(out[out.length-1]), ate=Number(tk[i+1]), passo=ate>de?1:-1;
      for(var k=de+passo;passo>0?k<=ate:k>=ate;k+=passo) out.push(String(k));
      i++; continue;
    }
    out.push(tk[i]);
  }
  return out;
}
function gerarVaosSequencia(o,texto){
  var nomes=lerSequencia(texto);
  if(nomes.length<2) return {erro:"Informe ao menos dois pontos."};
  var ids=[], faltam=[];
  nomes.forEach(function(n){ var id=resolverPonto(o,n); if(id===null) faltam.push(n); else ids.push(id); });
  if(faltam.length) return {erro:"Ponto não encontrado: "+faltam.join(", ")+". Cadastre na grade de pontos antes."};
  o.trechos=o.trechos||[];
  var ult=o.trechos[o.trechos.length-1]||{};
  // Trafo: o que já alimenta o primeiro ponto, ou o que está nele, ou o da última linha.
  var trafo=null;
  o.trechos.forEach(function(t){ if(!trafo&&(String(t.de)===ids[0]||String(t.para)===ids[0])&&t.trafo) trafo=t.trafo; });
  (o.trafos||[]).forEach(function(t){ if(!trafo&&String(t.ponto)===ids[0]) trafo=t.id; });
  trafo=trafo||ult.trafo||((o.trafos||[])[0]||{}).id||"";
  var existe=function(a,b){ return o.trechos.some(function(t){ return (String(t.de)===a&&String(t.para)===b)||(String(t.de)===b&&String(t.para)===a); }); };
  var novos=0, repetidos=0, primeiro=-1;
  for(var i=1;i<ids.length;i++){
    var a=ids[i-1], b=ids[i];
    if(a===b) continue;
    if(existe(a,b)){ repetidos++; continue; }
    var clS=ult.classificacao&&ult.classificacao!=="M"?ult.classificacao:"S";
    o.trechos.push({trafo:trafo,de:a,para:b,comprimento:"",classificacao:clS,bitola:clS==="S"||clS==="P"||clS==="IP"?"auto":""});
    if(primeiro<0) primeiro=o.trechos.length-1;
    novos++;
  }
  return {novos:novos,repetidos:repetidos,primeiro:primeiro};
}

/* Rede lançada pelos Pontos, como na planilha (homologação 11/12): cada ponto mostra
   de qual ponto vem e o comprimento do vão que chega nele, e os 3 ângulos.
   Os vãos continuam guardados nos Trechos; esta é só outra forma de ver e lançar.
   A árvore sai do primeiro ponto da grade, como se lança na planilha (cada ponto vem
   do de cima ou do ponto de onde deriva). O sentido em que o vão foi lançado não importa.
   O segundo vão que chega num poste (o poste de divisa entre dois transformadores numa
   rede em anel) ou o vão sem os dois pontos fica de "extra": o comprimento dele continua
   nos Trechos. Vão repetido entre os mesmos dois postes acompanha o comprimento do outro. */
function arvoreVaos(o){
  var tr=o.trechos||[], viz={}, chegada={}, pai={}, extra={}, paralelo={}, visto={}, usado={};
  tr.forEach(function(t,i){
    if(t.de===undefined||t.para===undefined||String(t.de)===""||String(t.para)===""||String(t.de)===String(t.para)){ extra[i]=true; return; }
    var a=String(t.de), b=String(t.para);
    (viz[a]=viz[a]||[]).push({i:i,outro:b}); (viz[b]=viz[b]||[]).push({i:i,outro:a});
  });
  var raizes=[], pos={}; (o.pontos||[]).forEach(function(p,i){ var k=String(p.id); raizes.push(k); if(pos[k]===undefined) pos[k]=i; });
  Object.keys(viz).forEach(function(k){ raizes.push(k); });
  var posDe=function(k){ return pos[k]===undefined?1e9:pos[k]; };
  // Em profundidade, seguindo a ordem da grade: numa rede em anel, o vão que fecha o anel é o "extra".
  var anda=function(u){
    (viz[u]||[]).slice().sort(function(a,b){ return posDe(a.outro)-posDe(b.outro)||a.i-b.i; }).forEach(function(e){
      if(usado[e.i]) return; usado[e.i]=1;
      if(visto[e.outro]){
        // Vão repetido entre os mesmos dois postes (outro circuito no mesmo vão): o comprimento é o mesmo.
        var j1=chegada[e.outro], j2=chegada[u];
        if(j1!==undefined&&pai[e.outro]===u) paralelo[e.i]=j1; else if(j2!==undefined&&pai[u]===e.outro) paralelo[e.i]=j2; else extra[e.i]=true;
        return;
      }
      visto[e.outro]=1; chegada[e.outro]=e.i; pai[e.outro]=u; anda(e.outro);
    });
  };
  raizes.forEach(function(r){ if(visto[r]||!viz[r]) return; visto[r]=1; anda(r); });
  return {chegada:chegada, pai:pai, extra:extra, paralelo:paralelo};
}
/* Trafo, classificação e bitola do vão novo: os do vão que chega no ponto de onde ele
   sai; senão, de um vão que toca esse ponto; senão, o transformador instalado nele.
   Bitola em branco é automática (o cabo secundário da folha). */
function padraoVao(o,A,de){
  var tr=o.trechos||[], t0=A.chegada[de]!==undefined?tr[A.chegada[de]]:null;
  if(!t0) tr.forEach(function(t){ if(!t0&&(String(t.de)===de||String(t.para)===de)) t0=t; });
  var trafo=t0&&t0.trafo?t0.trafo:"";
  (o.trafos||[]).forEach(function(t){ if(!trafo&&String(t.ponto)===de) trafo=t.id; });
  // Depois do mergulho o vão volta a ser aéreo: Primária e Secundária.
  var cl=t0?t0.classificacao:"";
  if(cl==="M") cl="P";
  if(!cl){ cl=tr.length?(tr[tr.length-1].classificacao||"S"):"S"; if(cl==="M") cl="P"; }
  return {trafo:trafo, classificacao:cl, bitola:cl==="S"||cl==="P"||cl==="IP"?"auto":""};
}
/* Grava "Vem do ponto" (vemDe) ou "Comprimento" (compVao) digitados na grade de Pontos. */
function ajustarVaoDoPonto(o,i,k,v){
  var p=(o.pontos||[])[i]; if(!p) return {};
  var id=String(p.id===undefined||p.id===null?"":p.id).trim();
  if(!id) return {erro:"Digite o número do ponto antes."};
  o.trechos=o.trechos||[];
  var A=arvoreVaos(o), j=A.chegada[id], t=j!==undefined?o.trechos[j]:null;
  if(k==="compVao"){
    if(t){ t.comprimento=v; Object.keys(A.paralelo).forEach(function(x){ if(A.paralelo[x]===j) o.trechos[x].comprimento=v; }); return {}; }
    if(v===""||v===null) return {};
    var ant=null; for(var a=i-1;a>=0&&!ant;a--){ var q=o.pontos[a]; if(q&&String(q.id||"").trim()) ant=String(q.id).trim(); }
    if(!ant) return {erro:"O primeiro ponto não vem de outro. Escolha em \"Vem do ponto\"."};
    if(A.pai[ant]===id) return {erro:"O ponto "+ant+" já vem do "+id+". Escolha em \"Vem do ponto\"."};
    var d=padraoVao(o,A,ant);
    o.trechos.push({trafo:d.trafo,de:ant,para:id,comprimento:v,classificacao:d.classificacao,bitola:d.bitola});
    return {novo:true};
  }
  if(k==="vemDe"){
    v=String(v||"");
    if(v===id) return {erro:"O ponto não pode vir dele mesmo."};
    if(!v){ if(t){ o.trechos.splice(j,1); return {removido:true}; } return {}; }
    // Laço: o ponto escolhido não pode estar depois deste na rede.
    var x=v, passos=0; while(x!==undefined&&passos++<10000){ if(x===id) return {erro:"O ponto "+v+" vem depois do "+id+" na rede: a ligação fecharia um laço."}; x=A.pai[x]; }
    if(t){ t.de=v; t.para=id; return {}; }
    var d2=padraoVao(o,A,v);
    o.trechos.push({trafo:d2.trafo,de:v,para:id,comprimento:"",classificacao:d2.classificacao,bitola:d2.bitola});
    return {novo:true};
  }
  return {};
}

var CORES_TRECHO=8;
function viewTopologia(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  o.trafos=o.trafos||[]; o.pontos=o.pontos||[]; o.trechos=o.trechos||[];
  var ctx=contextoCalculo(o);
  var h=cabecalhoObra(o,"Transformadores, pontos e trechos da rede. É a topologia que alimenta a queda de tensão e o esforço mecânico.");

  var elk=ctx.perfil==="Elektro";
  var faltam=[];
  if(elk){
    if(!ctx.elkTipo) faltam.push("o tipo de consumidor da Tabela 17");
    if(!ctx.elkFproj) faltam.push("o fator de projeção");
    if(!(elkTabela().demanda||[]).length) faltam.push("a tabela de demanda da Elektro (Tabelas normativas)");
  } else {
    if(!ctx.constA||!ctx.constB) faltam.push("as constantes do município");
    if(!ctx.kwh1) faltam.push("o tipo de empreendimento e a ligação do consumidor tipo 1");
  }
  if(!ctx.caboSec) faltam.push("o cabo padrão da rede secundária");
  if(faltam.length)
    h+='<div class="consist bad"><div><strong>Faltam dados na folha</strong><div class="note">Preencha '+
       faltam.join(", ")+" para o cálculo rodar.</div></div></div>";

  /* A demanda por consumidor depende de quantos consumidores o transformador
     tem, então a conta é mostrada por transformador, não uma vez só. */
  if(elk){
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Carregamento do transformador (Elektro)</h3>'+
      '<p class="sub">Carregamento = D(Nx, tipo '+esc(ctx.elkTipo||"—")+') × fator de projeção × Nx + luminárias + cargas especiais, pela DIS-NOR-012. '+
      "D sai da Tabela 17 pela quantidade de unidades do transformador e a potência da Tabela 19. Nos trechos da queda, D é refeito com as unidades de cada trecho.</p></div></div>"+
      '<div class="tbl-wrap"><table><thead><tr><th>Trafo</th><th class="num">Nx</th><th class="num">D (Tab. 17)</th><th class="num">Fator de projeção</th>'+
      '<th class="num">Luminárias (kVA)</th><th class="num">Carga especial (kVA)</th><th class="num">Carregamento (kVA)</th><th class="num">Potência (Tab. 19)</th>'+
      "</tr></thead><tbody>";
    if(!o.trafos.length)
      h+='<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:16px">Cadastre um transformador abaixo para a conta aparecer.</td></tr>';
    o.trafos.forEach(function(tr){
      var d=demandaTrafo(o,tr.id);
      h+="<tr><td><strong>"+esc(tr.id||"—")+'</strong></td><td class="num">'+num(d.n)+
        '</td><td class="num">'+(d.dTab===null?"—":num(d.dTab,2))+'</td><td class="num">'+(d.fproj?num(d.fproj,2):"—")+
        '</td><td class="num">'+num(d.iluminacao,3)+'</td><td class="num">'+num(d.totais.cargaEspecial,2)+
        '</td><td class="num"><strong>'+num(d.carregamento,4)+'</strong></td><td class="num">'+
        (!d.pronto||!d.carregamento?"—":(d.sugerido?'<span class="chip ok">'+num(d.sugerido.potencia,1)+" kVA</span>":'<span class="chip bad">potência excedida</span>'))+"</td></tr>";
    });
    h+="</tbody></table></div></div>";
  } else {
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Cálculo de demanda</h3>'+
    '<p class="sub">kVA<sub>S</sub> = A × (Nx × kWh)<sup>B</sup> ÷ Nx — a conta está aberta para conferência. '+
    'Nx é o número de consumidores tipo 1 e tipo 2 ligados ao transformador; a carga especial não entra. Quanto maior o grupo, menor a demanda de cada um.</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Trafo</th><th class="num">A</th><th class="num">B</th>'+
    '<th class="num">kWh/lote</th><th class="num">Nx</th><th class="num">kVA do grupo</th>'+
    '<th class="num">kVA<sub>S</sub> por consumidor</th><th class="num">Diurna</th><th class="num">Noturna</th>'+
    "</tr></thead><tbody>";
  if(!o.trafos.length)
    h+='<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:16px">Cadastre um transformador abaixo para a conta aparecer.</td></tr>';
  o.trafos.forEach(function(tr){
    var d=demandaTrafo(o,tr.id), g=d.grupo;
    // kWh do tipo de consumidor de cada transformador: tipo 2 só, ou os dois quando há mistura
    // (a conta já usava os dois; a tabela mostrava o do tipo 1 em todos, homologação 11/12).
    var n1=Number(d.totais.consT1)||0, n2=Number(d.totais.consT2)||0;
    var kwh=kwhDoTrafo(ctx,n1,n2,true);
    h+="<tr><td><strong>"+esc(tr.id||"—")+'</strong></td><td class="num">'+num(ctx.constA,4)+
      '</td><td class="num">'+num(ctx.constB,4)+'</td><td class="num" title="'+esc(n1+" consumidor(es) tipo 1 e "+n2+" tipo 2: "+num(g.kwhTotal||0,0)+" kWh no grupo")+'">'+kwh+
      '</td><td class="num">'+num(g.nx)+'</td><td class="num">'+num(g.total,2)+
      '</td><td class="num"><strong>'+num(d.kvas,4)+'</strong></td><td class="num">'+num(d.diurna,2)+
      '</td><td class="num"><strong>'+num(d.noturna,2)+"</strong></td></tr>";
  });
  h+="</tbody></table></div>"+
    '<div class="tbl-foot"><span>Consumo estimado do empreendimento: '+num(consumoLoteamento(o),0)+
    " kWh/mês</span><span>Fator de potência "+num(ctx.fatorPotencia,2)+" · "+esc(o.tipoEmpreendimento||"—")+
    " · carregamento KVAN × "+num(ctx.fatorCarreg,3)+"</span></div></div>";
  }

  var opsPontos=function(){ return (o.pontos||[]).map(function(p){ return [p.id,String(p.id)]; }); };
  var opsTrafos=function(){ return (o.trafos||[]).map(function(t){ return [t.id,String(t.id)]; }); };
  var opsCabo=elk?function(){ return (elkTabela().cabos||[]).map(function(x){ return [String(x.bitola),x.bitola+" mm²"]; }); }:
    function(){ return items("cabos_qt").filter(function(x){ return x.coef["380_1"]!==null; })
    .map(function(x){ return [x.bitola,x.bitola+" "+x.unidade]; }); };

  // Consumidores ligados a cada transformador e o total da obra, na frente do título (homologação 11/12).
  var consDoTrafo=function(id){ var d=demandaTrafo(o,id), t=d.totais||{}; return {t1:Number(t.consT1)||0, t2:Number(t.consT2)||0}; };
  var totCons={t1:0,t2:0}; o.trafos.forEach(function(tr){ var c=consDoTrafo(tr.id); totCons.t1+=c.t1; totCons.t2+=c.t2; });
  var tituloTrafos="Transformadores"+(o.trafos.length?" · "+num(totCons.t1+totCons.t2)+" consumidores"+
    (totCons.t2?" (tipo 1: "+num(totCons.t1)+", tipo 2: "+num(totCons.t2)+")":""):"");
  h+=grade(tituloTrafos,"Cada transformador é a raiz de um circuito.","trafos",[
    {k:"id",l:"Nº",w:70},
    {k:"ponto",l:"Ponto de instalação",w:150,ops:opsPontos},
    {k:"potencia",l:"Potência (kVA)",w:120,num:1,ops:function(){
      return (((cat("trafos")||{}).items)||[]).map(function(x){ return [x.nominal,num(x.nominal,1)+" kVA"]; }); }},
    {l:"Consumidores",num:1,w:120,calc:function(r){ var c=consDoTrafo(r.id);
      return '<span class="mono">'+num(c.t1+c.t2)+"</span>"+(c.t2?' <span class="pill">'+num(c.t1)+" + "+num(c.t2)+" tipo 2</span>":""); }},
  ].concat(elk?[
    {l:"Carregamento (kVA)",num:1,w:140,calc:function(r){
      var d=demandaTrafo(o,r.id); return '<span class="mono">'+num(d.carregamento,4)+"</span>"; }},
    {l:"Sugerido (Tab. 19)",num:1,w:130,calc:function(r){
      var d=demandaTrafo(o,r.id), s2=d.sugerido;
      if(!d.pronto||!d.carregamento) return "—";
      if(!s2) return '<span class="chip bad">excedida</span>';
      return '<span class="chip '+(r.potencia?(Number(r.potencia)===s2.potencia?"ok":"warn"):"")+'">'+num(s2.potencia,1)+" kVA</span>"; }},
    {l:"Limite da potência",num:1,w:150,calc:function(r){
      var d=demandaTrafo(o,r.id), lim=elkLimiteDe(r.potencia);
      if(!r.potencia||!d.carregamento) return "—";
      if(lim===null) return '<span class="chip warn">fora da Tab. 19</span>';
      return '<span class="chip '+(d.carregamento>lim?"bad":"ok")+'">'+num(d.carregamento,2)+" de "+num(lim,0)+" kVA</span>"; }}
  ]:[
    {l:"Demanda noturna (kVA)",num:1,w:140,calc:function(r){
      var d=demandaTrafo(o,r.id); return '<span class="mono">'+num(d.noturna,2)+"</span>"; }},
    {l:"Sugerido",num:1,w:110,calc:function(r){
      var d=demandaTrafo(o,r.id), s=dimensionarTrafo(d.noturna,o.tipoEmpreendimento,ctx.fatorCarreg);
      if(!s) return "—";
      var ok=Number(r.potencia)===s.nominal;
      return '<span class="chip '+(r.potencia?(ok?"ok":"warn"):"")+'">'+num(s.nominal,1)+" kVA</span>"; }},
    {l:"Carregamento",num:1,w:130,calc:function(r){
      var d=demandaTrafo(o,r.id);
      var c=carregamentoTrafo(d.noturna,r.potencia,ctx.fatorCarreg);
      if(!c) return "—";
      var cls=c.percentual>100?"bad":(c.percentual>90?"warn":"ok");
      return '<span class="chip '+cls+'">'+num(c.percentual,2)+" %</span>"; }},
    {l:"Máx. cons. tipo 1",num:1,w:150,calc:function(r){
      var m=maxConsumidoresT1(o,r.id,r.potencia);
      if(m===null) return "—";
      var d=demandaTrafo(o,r.id), atual=d.totais.consT1+d.totais.consT2;
      return '<span class="mono">'+num(atual)+" / "+num(m)+"</span>"+
        (atual>m?' <span class="chip bad">acima</span>':""); }}
  ]),o.trafos,"transformador");

  /* A carga do ponto depende do transformador que o alimenta, porque a demanda
     por consumidor é do grupo. Guardamos de qual circuito cada ponto veio, e o
     nome automático que ele recebeu no relatório de queda. */
  var kvasDoPonto={}, nomeAuto={};
  /* Cada trecho do relatório de queda ganha uma cor, que pinta o ponto e os
     vãos dele nas duas grades. O ponto do transformador fica sem cor, porque
     é o começo de todos os trechos que saem dele. */
  var corPonto={}, corVao={}, nCor=0, idxVao={};
  o.trechos.forEach(function(t,i){
    if(!t.de||!t.para) return;
    var a=String(t.de), b=String(t.para), k=String(t.trafo||"")+"|"+(a<b?a+"|"+b:b+"|"+a);
    (idxVao[k]=idxVao[k]||[]).push(i);
  });
  var kvasTr={}, compart=trafosPorPonto(o), temCompart=false;
  Object.keys(compart).forEach(function(k){ if(compart[k].length>1) temCompart=true; });
  o.trafos.forEach(function(tr){
    var c=calcularCircuito(o,tr.id);
    kvasTr[String(tr.id)]=c.kvas;
    (c.alcancados||[]).forEach(function(k){ kvasDoPonto[k]=c.kvas; });
    Object.keys(c.nomes||{}).forEach(function(k){ if(nomeAuto[k]===undefined) nomeAuto[k]=c.nomes[k]; });
    (c.trechos||[]).forEach(function(g){
      var cor={k:(nCor++)%CORES_TRECHO, t:"Trecho "+g.designacao};
      for(var j=1;j<g.pontos.length;j++){
        var a=String(g.pontos[j-1]), b=String(g.pontos[j]);
        if(corPonto[b]===undefined) corPonto[b]=cor;
        (idxVao[String(tr.id)+"|"+(a<b?a+"|"+b:b+"|"+a)]||[]).forEach(function(i){ if(corVao[i]===undefined) corVao[i]=cor; });
      }
    });
  });
  var corDoPonto=function(r){ return corPonto[String(r.id)]||null; };
  var corDoVao=function(r,i){ return corVao[i]||null; };

  // Vãos vistos a partir dos pontos (homologação 11/12): de qual ponto cada um vem e o comprimento.
  var AV=arvoreVaos(o), posPonto={}; (o.pontos||[]).forEach(function(p,i){ posPonto[String(p.id)]=i; });
  var colsPontos=[
    {k:"id",l:"Ponto",w:70,cor:corDoPonto},
    {k:"letra",l:"Letra",w:70,cor:corDoPonto,ph:function(r){ var n=nomeAuto[String(r.id)]; return n&&n!==String(r.id)?n:""; }},
    {k:"tipoPonto",l:"Tipo",w:120,vazio:"Poste",ops:function(){ return [["FT","Conexão (FT)"]]; }},
    {k:"vemDe",l:"Vem do ponto",w:100,val:function(r){ return AV.pai[String(r.id)]||""; },
     ops:function(r){ return (o.pontos||[]).filter(function(p){ return String(p.id)!==String(r.id)&&String(p.id).trim(); }).map(function(p){ return [p.id,String(p.id)]; }); }},
    {k:"compVao",l:"Comprimento (m)",tipo:"number",step:"0.1",min:0,num:1,w:120,
     val:function(r){ var j=AV.chegada[String(r.id)]; return j===undefined?"":o.trechos[j].comprimento; },
     ph:function(r){ return AV.chegada[String(r.id)]===undefined&&posPonto[String(r.id)]>0?"do ponto de cima":""; }},
    {k:"ang12",l:"Âng. 1–2 (°)",tipo:"number",min:0,max:360,num:1,w:90},
    {k:"ang23",l:"Âng. 2–3 (°)",tipo:"number",min:0,max:360,num:1,w:90},
    {k:"ang34",l:"Âng. 3–4 (°)",tipo:"number",min:0,max:360,num:1,w:90},
    {k:"consT1",l:"Consum. tipo 1",tipo:"number",min:0,num:1,w:110,destaque:1},
    {k:"consT2",l:"Consum. tipo 2",tipo:"number",min:0,num:1,w:110,destaque:1},
    {k:"lumT1",l:"Lumin. tipo 1",tipo:"number",min:0,num:1,w:100,destaque:1},
    {k:"lumT2",l:"Lumin. tipo 2",tipo:"number",min:0,num:1,w:100,destaque:1},
    {k:"cargaEspecial",l:"Carga especial (kVA)",tipo:"number",step:"0.01",min:0,num:1,w:140,destaque:1},
    {k:"quebraTrecho",l:"Quebra de trecho",w:130,vazio:"Automática",ops:function(){ return [["sim","Forçar quebra"]]; }}
  ].concat(temCompart?[
    // Poste em dois transformadores: metade em cada (automático) ou tudo num só.
    {l:"Divisão entre trafos",w:230,calc:function(r,i){
      var L=compart[String(r.id)]; if(!L||L.length<2) return '<span class="grade-ro">—</span>';
      var auto=L.map(function(t){ var q=parteDoPonto(Object.assign({},r,{divisao:""}),t,L); return t+": "+((Number(q.consT1)||0)+(Number(q.consT2)||0)); }).join(" · ");
      return '<select data-g="pontos" data-i="'+i+'" data-k="divisao"'+(podeEditarObra()?"":" disabled")+'><option value="">Metade ('+esc(auto)+" cons.)</option>"+
        L.map(function(t){ return '<option value="'+esc(t)+'"'+(String(r.divisao||"")===t?" selected":"")+">Tudo no "+esc(t)+"</option>"; }).join("")+"</select>"; }}]:[])
  .concat(elk?[]:[
    {l:"Carga no ponto (kVA)",num:1,w:140,calc:function(r){
      var L=compart[String(r.id)];
      if(L&&L.length>1) return '<span class="mono">'+L.map(function(t){ var kv=kvasTr[t];
        return esc(t)+" "+(kv===undefined?"—":num(cargaDoPonto(parteDoPonto(r,t,L),ctx,kv),3)); }).join(" · ")+"</span>";
      var k=kvasDoPonto[String(r.id)];
      if(k===undefined) return '<span class="mono">—</span>';
      return '<span class="mono">'+num(cargaDoPonto(r,ctx,k),3)+"</span>"; }}
  ]);
  colsPontos.inserir=true;
  h+=grade("Pontos","Cada ponto da rede, na ordem da planilha: de qual ponto ele vem, o comprimento do vão que chega nele, os 3 ângulos e as cargas. "+
    "Com o comprimento digitado, o vão vem do ponto de cima e entra sozinho nos Trechos; numa derivação, escolha em Vem do ponto de onde ele sai. "+
    "A letra é o nome do ponto no relatório de queda: em branco, o sistema nomeia sozinho (em cinza); digitada, vale a sua. "+
    "Ponto de conexão (FT) não tem poste: fecha trecho na queda e fica fora do esforço e das cintas; o fly-tap dele fica na aba Lista de materiais. "+
    "As cores mostram os trechos da queda: o ponto e os vãos de cada trecho ficam com a mesma cor."+
    (elk?" Na Elektro a demanda por unidade muda de trecho para trecho, por isso a carga aparece só na queda de tensão.":""),"pontos",colsPontos,o.pontos,"ponto");

  /* Sequência de pontos: gera os vãos de uma vez, com trafo, classificação e
     bitola da última linha; só o comprimento fica para digitar. */
  var acoesSeq=podeEditarObra()?'<input type="text" id="seqVaos" class="seq-vaos" value="'+esc(S.seqTexto||"")+'" placeholder="Sequência: T1-A, 3-2-1 ou 3 4 5 FT 6" '+
    'title="Pontos, letras ou o nome do transformador, separados por espaço, vírgula ou hífen. Também aceita intervalo: 9 a 12.">'+
    '<button class="btn ghost sm" id="btnSeqVaos">Gerar vãos</button>':"";
  /* Trechos (homologação 11/12): o comprimento é lançado nos Pontos; aqui fica só para o vão
     que não aparece lá (o segundo vão que chega num poste, ou o vão sem os dois pontos).
     Os vãos saem separados por transformador; bitola em branco é a automática. */
  var extras=Object.keys(AV.extra).length>0, posTrafo={};
  (o.trafos||[]).forEach(function(t,i){ posTrafo[String(t.id)]=i; });
  var ordemTr=(o.trechos||[]).map(function(t,i){ return i; }).sort(function(a,b){
    var pa=posTrafo[String(o.trechos[a].trafo||"")], pb=posTrafo[String(o.trechos[b].trafo||"")];
    pa=pa===undefined?1e6:pa; pb=pb===undefined?1e6:pb; return pa-pb||a-b; });
  var nPorTrafo={}; (o.trechos||[]).forEach(function(t){ var k=String(t.trafo||""); nPorTrafo[k]=(nPorTrafo[k]||0)+1; });
  // Bitola (16/12): "Automática" escolhe o cabo pela queda de tensão; em branco é o cabo da folha.
  var caboFolha=o.caboSecundario?"Cabo da folha ("+o.caboSecundario+" mm²)":"Cabo da folha";
  var opAuto=function(r){ var b=r&&r.bitola==="auto"?bitolaVao(o,r,(o.trechos||[]).indexOf(r)):"";
    return [["auto","Automática pela queda"+(b?" ("+b+" mm²)":"")]]; };
  var colsTrechos=[
    {k:"trafo",l:"Trafo",w:80,ops:opsTrafos},
    {k:"de",l:"De",w:90,ops:opsPontos,cor:corDoVao},
    {k:"para",l:"Para",w:90,ops:opsPontos,cor:corDoVao}]
    .concat(extras?[{l:"Comprimento (m)",num:1,w:130,calc:function(r,i){
      if(AV.extra[i]) return '<input type="number" step="0.1" min="0" data-g="trechos" data-i="'+i+'" data-k="comprimento" value="'+esc(r.comprimento===undefined||r.comprimento===null?"":r.comprimento)+'"'+(podeEditarObra()?"":" disabled")+">";
      return '<span class="grade-ro" title="Lançado na grade de Pontos">'+(r.comprimento===""||r.comprimento===undefined||r.comprimento===null?"—":esc(num(Number(r.comprimento),1)))+"</span>"; }}]:[])
    .concat([
    {k:"classificacao",l:"Classificação",w:130,ops:function(){
      return [["S","Secundária"],["P","Primária e Secundária"],["PR","Primária"],["IP","Iluminação pública"],["M","Mergulho"],["N","Neutro"]]; }},
    {k:"bitola",l:"Bitola",w:190,ops:function(r){ return r&&r.classificacao==="M"?CABOS_MERGULHO.map(function(x){ return [x[0],x[0]+" · "+x[1].replace(/^Cabo de /,"").replace(/ isolado| EPR/g,"")]; })
       :(r&&(r.classificacao==="PR"||r.classificacao==="N")?opsCabo(r):opAuto(r).concat(opsCabo(r))); },
     vazio:function(r){ return r&&r.classificacao==="M"?"cabo do mergulho":(r&&(r.classificacao==="PR"||r.classificacao==="N")?"—":caboFolha); }}
  ]);
  colsTrechos.ordem=ordemTr; colsTrechos.inserir=true;
  colsTrechos.grupo=function(r){ var k=String(r.trafo||""); return posTrafo[k]===undefined?"Sem transformador":esc(k)+" · "+nPorTrafo[k]+" vão"+(nPorTrafo[k]>1?"s":""); };
  h+=grade("Trechos","Os vãos lançados nos Pontos entram aqui sozinhos, separados por transformador. Aqui se troca o transformador, a classificação e a bitola. "+
    "Bitola automática: o sistema escolhe o menor cabo (50, 70 ou 120 mm²; no vão só de iluminação pública, a partir do 35 mm²) que deixa a queda dentro do máximo da folha, sem aumentar indo do transformador para a ponta; escolhendo um cabo, vale o escolhido. "+
    "Digite a sequência de pontos para gerar vários vãos de uma vez."+(extras?" O segundo vão que chega num poste (como o poste de divisa entre dois transformadores) não aparece nos Pontos: o comprimento dele fica aqui, na célula branca.":""),"trechos",colsTrechos,o.trechos,"trecho",acoesSeq);
  h+=quadroCabosVaos(o);

  return h+'<p class="note">O ponto onde o transformador está instalado é a raiz do circuito. Os trechos saem dele em cadeia ou em ramificação.</p>';
}
/* Metros de cabo por bitola, dos vãos até a lista de materiais (homologação parte 02):
   para conferir o cabo secundário vão a vão. Mesmas regras da lista. */
function quadroCabosVaos(o){
  if(!(o.trechos||[]).length||!items("lista_modelo").length) return "";
  var L; try{ L=calcularLista(o); }catch(e){ return ""; }
  var X=L.extras||{}, par=parLista(), naQueda=vaosNaQueda(o);
  var bit=["35","50","70","120"], m={};
  bit.forEach(function(b){ m[b]={S:0,P:0,IP:0}; });
  (o.trechos||[]).forEach(function(t,idx){
    var cl=t.classificacao, L0=Number(t.comprimento)||0;
    if(!L0||(cl!=="P"&&cl!=="S"&&cl!=="IP")) return;
    if(naQueda[idx]===undefined) return;
    var b=String(bitolaVao(o,t,idx)||""); if(m[b]) m[b][cl]+=L0; });
  var linhas=bit.filter(function(b){ return (X["cabo"+b]&&X["cabo"+b].v)||m[b].S+m[b].P+m[b].IP; });
  if(!linhas.length&&!L.foraQueda.length) return "";
  var h='<div class="panel" style="margin-top:14px"><div class="panel-h"><div><h3>Metros de cabo secundário por bitola</h3>'+
    '<p class="sub">Soma dos vãos de cada bitola até a quantidade da lista de materiais: vãos × (1 + '+num(par.folgaSec*100,0)+'% de folga) + rabichos de '+num(par.rabicho,1)+
    ' m, para cima. Só entram os vãos da rede secundária calculada, os mesmos da queda de tensão. Vão sem bitola usa o cabo secundário da folha. "Primária e Secundária" leva cabo secundário; vão só de primária é "Primária".</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Cabo</th><th class="num">Vãos secundária</th><th class="num">Vãos primária e secundária</th><th class="num">Vãos IP</th><th class="num">Soma dos vãos</th>'+
    '<th class="num">Rabichos</th><th class="num">Na lista (m)</th></tr></thead><tbody>'+
    linhas.map(function(b){ var x=m[b], s=x.S+x.P+x.IP, c=X["cabo"+b]||{};
      return "<tr><td><strong>"+esc(formacaoCabo(b,{}))+'</strong></td><td class="num">'+num(x.S,1)+'</td><td class="num">'+num(x.P,1)+'</td><td class="num">'+num(x.IP,1)+
        '</td><td class="num"><strong>'+num(s,1)+'</strong></td><td class="num">'+(c.rab?c.rab+" × "+num(par.rabicho,1)+" m":"—")+'</td><td class="num"><strong>'+num(c.v||0,0)+"</strong></td></tr>"; }).join("")+
    "</tbody></table></div>";
  if(L.foraQueda.length) h+='<div class="panel-b"><p class="note" style="margin:0;color:var(--alert)">Fora do cabo secundário (com secundário, mas fora da queda de tensão): '+
    esc(L.foraQueda.join(", "))+". Se o vão tem rede secundária, ligue-o ao circuito de um transformador; se é só primária, use Primária.</p></div>";
  return h+"</div>";
}

/* ==========================================================================
   QUEDA DE TENSÃO
   ========================================================================== */
function viewQueda(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"Queda de tensão por transformador, comparada aos limites da folha de dados.");
  if(!abaNoEscopo(o,"queda")) return h+avisoForaEscopo(o,"queda");
  var trafos=o.trafos||[];
  if(!trafos.length) return h+'<div class="panel"><div class="empty"><h4>Nenhum transformador lançado</h4>'+
    "<p>O cálculo percorre a topologia a partir de cada transformador. Cadastre ao menos um na aba de vãos entre pontos.</p></div></div>";

  var ctx=contextoCalculo(o);
  if(ctx.perfil==="Elektro") return h+viewQuedaElk(o,ctx);
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-b grid g4" style="gap:10px">'+
    [["Tensão secundária",ctx.tensaoNominal?num(ctx.tensaoNominal,0)+" / "+num(ctx.tensaoFN,0)+" V":"—"],
     ["Fator de potência dos cabos",null],
     ["Limite rede secundária",ctx.limiteSec?num(ctx.limiteSec,1)+" %":"—"],
     ["Limite iluminação pública",ctx.limiteIP?num(ctx.limiteIP,1)+" %":"—"]]
    .map(function(r){
      /* O fator dos cabos se escolhe aqui também (o mesmo campo dos parâmetros da folha). */
      if(r[1]===null){ var fe=fatorPotencia(o.tipoEmpreendimento), v=String(o.fpCabos||"");
        return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(r[0])+"</div>"+
          '<select data-fpq style="margin-top:2px;max-width:230px"'+(podeEditarObra()?"":" disabled")+">"+
          '<option value=""'+(v?"":" selected")+">"+esc(num(fe,2)+" (do tipo de empreendimento)")+"</option>"+
          ["1","0,92"].map(function(x){ return '<option value="'+x+'"'+(v===x?" selected":"")+">"+(x==="1"?"1,00":x)+"</option>"; }).join("")+"</select></div>"; }
      return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(r[0])+
      '</div><div class="mono" style="font-size:15px;margin-top:2px">'+esc(r[1])+"</div></div>"; }).join("")+"</div>"+
    '<div class="panel-b qt-opcoes"><label class="qt-chk"><input type="checkbox" id="chkQuedaTC"'+(quedaVerTC()?" checked":"")+"> Mostrar tensão e corrente</label>"+
    '<span class="note">Opcional, vale para a tela e para a impressão. A impressão sai uma folha por transformador, no modelo do formulário, com o croqui do circuito e o cabeçalho da obra.</span></div></div>';
  var verTC=quedaVerTC();

  trafos.forEach(function(tr){
    var r=calcularCircuito(o,tr.id);
    var d=demandaTrafo(o,tr.id);
    var carr=carregamentoTrafo(d.noturna,tr.potencia,ctx.fatorCarreg);
    var corrente=correnteTrafo(d.noturna,ctx.tensaoNominal);
    var pior=0, fora=0, semCoef=0, foraI=0;
    r.trechos.forEach(function(t){
      if(t.quedaAcumulada>pior) pior=t.quedaAcumulada;
      if(t.excedeQueda) fora++;
      if(t.semCoeficiente) semCoef++;
      if(t.excedeCorrente) foraI++;
    });
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div>'+
      "<h3>Transformador "+esc(tr.id)+(tr.potencia?" · "+num(tr.potencia,1)+" kVA":"")+"</h3>"+
      '<p class="sub">'+(r.raiz?"Instalado no ponto "+esc(r.raiz)+" · ":"")+
      r.trechos.length+" trecho"+(r.trechos.length===1?"":"s")+"</p></div>"+
      "<div>"+(r.ciclo?'<span class="chip bad">topologia com laço</span>':
        (fora?'<span class="chip bad">'+fora+" trecho"+(fora>1?"s":"")+" acima do limite</span>":
         (r.trechos.length?'<span class="chip ok">dentro do limite · pior '+num(pior,2)+"%</span>":"")))+
      (semCoef?' <span class="chip warn">'+semCoef+" sem coeficiente de cabo</span>":"")+
      (foraI&&!verTC?' <span class="chip bad">corrente acima do cabo em '+foraI+" trecho"+(foraI>1?"s":"")+"</span>":"")+
      (r.trechos.length?' <button class="btn ghost sm" data-imp-trafo="'+esc(tr.id)+'" title="Imprime a folha deste transformador; escolha Salvar como PDF">Imprimir</button>':"")+"</div></div>";

    /* Cabeçalho igual ao do formulário da concessionária. */
    h+='<div class="panel-b grid g4" style="gap:10px;border-bottom:1px solid var(--line-2)">'+
      [["Consumidores",num(d.totais.consT1+d.totais.consT2)],
       ["Luminárias",num(d.totais.lumT1+d.totais.lumT2)],
       ["kWh por lote",kwhDoTrafo(ctx,d.totais.consT1,d.totais.consT2,false)],
       ["Demanda por lote",num(d.kvas,4)+" kVA"],
       ["Primária",ctx.tensaoPrim?num(ctx.tensaoPrim,1)+" kV":"—"],
       ["Secundária",ctx.tensaoNominal?num(ctx.tensaoNominal,0)+" / "+num(ctx.tensaoFN,0)+" V":"—"],
       ["Potência do trafo",tr.potencia?num(tr.potencia,1)+" kVA":"—"],
       ["Carregamento",carr?num(carr.percentual,2)+" % (KVAN × "+num(carr.fator,3)+")":"—"]]
      .map(function(x){ return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(x[0])+
        '</div><div class="mono" style="font-size:15px;margin-top:2px">'+esc(x[1])+"</div></div>"; }).join("")+"</div>";

    if(!r.trechos.length){
      h+='<div class="empty" style="padding:28px"><p>'+
        (r.raiz?"Nenhum trecho sai do ponto "+esc(r.raiz)+".":"Defina o ponto de instalação deste transformador.")+
        "</p></div></div>";
      return;
    }

    /* Colunas na ordem do formulário: trecho, carga, condutor, queda. */
    h+='<div class="tbl-wrap"><table><thead>'+
      '<tr><th colspan="2">Trecho</th><th colspan="3" class="num">Carga (kVA)</th>'+
      '<th>Condutor</th><th colspan="3" class="num">Queda de tensão (%)</th>'+
      (verTC?'<th colspan="2" class="num">Verificação</th>':"")+"</tr>"+
      '<tr><th>Designação</th><th class="num">Compr. (×100 m)</th>'+
      '<th class="num">Distribuída</th><th class="num">Acumulada no fim</th><th class="num">Total (C/2+D)×B</th>'+
      '<th>Bitola</th><th class="num">Unitária</th><th class="num">No trecho</th><th class="num">Total</th>'+
      (verTC?'<th class="num">Tensão (V)</th><th class="num">Corrente (A)</th>':"")+"</tr></thead><tbody>"+
      r.trechos.map(function(t){
        return "<tr"+(t.excedeQueda?' class="fora"':"")+'><td class="mono"><strong>'+esc(t.designacao)+"</strong>"+
          (t.classificacao==="IP"?' <span class="pill">IP</span>':"")+
          '<div style="font-size:11px;color:var(--muted);white-space:normal;max-width:150px;line-height:1.35">postes '+esc((t.pontos||[]).join(", "))+"</div>"+
          '</td><td class="num">'+num(t.comprimento/100,2)+
          '</td><td class="num">'+(t.cargaLocal?num(t.cargaLocal,2):"—")+
          '</td><td class="num">'+num(t.cargaJusante,2)+
          '</td><td class="num">'+num(t.momento,3)+
          "</td><td>"+(t.bitola?esc(t.bitola):'<span class="pill">sem bitola</span>')+
          '</td><td class="num">'+(t.coef===null?'<span class="pill">—</span>':num(t.coef,4))+
          '</td><td class="num">'+(t.queda===null?"—":num(t.queda,ctx.casas))+
          '</td><td class="num"><strong>'+(t.queda===null?"—":num(t.quedaAcumulada,ctx.casas))+"</strong>"+
          (t.excedeQueda?' <span class="chip bad">&gt; '+num(t.limite,1)+"%</span>":"")+"</td>"+
          (verTC?'<td class="num">'+(t.tensao?num(t.tensao,1):"—")+
          '</td><td class="num">'+num(t.corrente,1)+
          (t.excedeCorrente?' <span class="chip bad">&gt; '+num(t.amperagem)+" A</span>":"")+"</td>":"")+"</tr>"; }).join("")+
      "</tbody></table></div>";

    /* Rodapé do formulário. */
    h+='<div class="panel-b grid g3" style="gap:10px;border-top:1px solid var(--line-2)">'+
      [["Demanda projetada",num(d.noturna,2)+" kVA"],
       ["Demanda diurna",num(d.diurna,2)+" kVA"],
       ["Demanda noturna",num(d.noturna,2)+" kVA"+
         (carr?" ("+num(carr.percentual,2)+" %)":"")+(corrente?" · "+num(corrente,4)+" A":"")]]
      .map(function(x){ return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(x[0])+
        '</div><div class="mono" style="font-size:15px;margin-top:2px">'+esc(x[1])+"</div></div>"; }).join("")+
      "</div></div>";
  });

  if(ctx.lotesTotais)
    h+='<p class="note">Empreendimento com '+num(ctx.lotesTotais)+" lote"+(ctx.lotesTotais===1?"":"s")+" no total.</p>";

  h+='<p class="note">O trecho junta os vãos seguidos e termina na derivação, no fim da linha, no ponto de conexão (FT), '+
     'onde muda a bitola ou numa quebra marcada no ponto. A carga distribuída é a dos postes do meio do trecho e entra pela metade; '+
     'a acumulada no fim é a do ponto final mais tudo o que vem depois dele. A carga do poste do transformador entra só na demanda. '+
     'Total do trecho = (carga distribuída ÷ 2 + carga acumulada no fim) × comprimento, com o comprimento em centenas de metros. '+
     'A queda do trecho é esse total multiplicado pela queda unitária do cabo, que sai da GED 3667 Tab. 4.1 pela tensão da rede e pelo fator de potência.</p>';
  return h;
}

/* Relatório de queda no formato da planilha da Elektro (DIS-NOR-012). */
function viewQuedaElk(o,ctx){
  var cel=function(r){ return '<div><div style="font-size:11.5px;color:var(--muted)">'+esc(r[0])+
    '</div><div class="mono" style="font-size:15px;margin-top:2px">'+esc(r[1])+"</div></div>"; };
  var h='<div class="panel" style="margin-bottom:14px"><div class="panel-b grid g4" style="gap:10px">'+
    [["Concessionária","Elektro · DIS-NOR-012"],["Tipo de consumidor",ctx.elkTipo||"—"],
     ["Fator de projeção",ctx.elkFproj?num(ctx.elkFproj,2):"—"],
     ["Q.T. máx. no horizonte",ctx.limiteSec?num(ctx.limiteSec,1)+" %":"—"]].map(cel).join("")+"</div></div>";
  if(!ctx.elkTipo||!ctx.elkFproj)
    h+='<div class="consist bad"><div><strong>Faltam dados na folha</strong><div class="note">Preencha o tipo de consumidor e o fator de projeção em Dados do projeto.</div></div></div>';
  (o.trafos||[]).forEach(function(tr){
    var r=calcularCircuito(o,tr.id), d=demandaTrafo(o,tr.id);
    var lim=elkLimiteDe(tr.potencia);
    var pior=0, fora=0, semCoef=0;
    r.trechos.forEach(function(t){ if(t.quedaAcumulada>pior) pior=t.quedaAcumulada; if(t.excedeQueda) fora++; if(t.semCoeficiente) semCoef++; });
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div>'+
      "<h3>Transformador "+esc(tr.id)+(tr.potencia?" · "+num(tr.potencia,1)+" kVA":"")+"</h3>"+
      '<p class="sub">'+(r.raiz?"Instalado no ponto "+esc(r.raiz)+" · ":"")+r.trechos.length+" trecho"+(r.trechos.length===1?"":"s")+"</p></div>"+
      "<div>"+(r.ciclo?'<span class="chip bad">topologia com laço</span>':
        (fora?'<span class="chip bad">'+fora+" trecho"+(fora>1?"s":"")+" acima do limite</span>":
         (r.trechos.length?'<span class="chip ok">dentro do limite · pior '+num(pior,2)+"%</span>":"")))+
      (semCoef?' <span class="chip warn">'+semCoef+" sem cabo na Tabela 26</span>":"")+
      (r.trechos.length?' <button class="btn ghost sm" data-imp-trafo="'+esc(tr.id)+'" title="Imprime a folha deste transformador; escolha Salvar como PDF">Imprimir</button>':"")+"</div></div>";
    h+='<div class="panel-b grid g4" style="gap:10px;border-bottom:1px solid var(--line-2)">'+
      [["Unidades (Nx)",num(d.n)],["Luminárias",num(d.totais.lumT1+d.totais.lumT2)+" · "+num(d.iluminacao,3)+" kVA"],
       ["Carga especial",num(d.totais.cargaEspecial,2)+" kVA"],["Carregamento",num(d.carregamento,4)+" kVA"],
       ["Potência pela Tab. 19",!d.pronto||!d.carregamento?"—":(d.sugerido?num(d.sugerido.potencia,1)+" kVA (potência definida)":"potência excedida")],
       ["Potência escolhida",tr.potencia?num(tr.potencia,1)+" kVA":"—"],
       ["Limite da potência escolhida",lim===null?"—":num(lim,0)+" kVA"+(d.carregamento>lim?" · acima":" · dentro")],
       ["Tensão",(ctx.tensaoPrim?num(ctx.tensaoPrim,1)+" kV · ":"")+(ctx.tensaoNominal?num(ctx.tensaoNominal,0)+" / "+num(ctx.tensaoFN,0)+" V":"—")]]
      .map(cel).join("")+"</div>";
    if(!r.trechos.length){
      h+='<div class="empty" style="padding:28px"><p>'+(r.raiz?"Nenhum trecho sai do ponto "+esc(r.raiz)+".":"Defina o ponto de instalação deste transformador.")+"</p></div></div>";
      return;
    }
    var n2=function(v){ return v?num(v,2):"—"; };
    h+='<div class="tbl-wrap"><table><thead>'+
      '<tr><th colspan="2">Trecho</th><th colspan="3" class="num">No trecho</th><th colspan="3" class="num">A jusante</th>'+
      '<th colspan="3" class="num">Demanda por unidade</th><th colspan="3" class="num">Carga (kVA)</th>'+
      '<th colspan="2">Condutor</th><th colspan="2" class="num">Queda (%)</th></tr>'+
      '<tr><th>Designação</th><th class="num">Compr. (100 m)</th>'+
      '<th class="num" title="Unidades consumidoras nos postes do meio">UCs</th><th class="num">Lum.</th><th class="num" title="Carga especial (kVA)">Esp.</th>'+
      '<th class="num" title="Unidades no ponto final e depois dele">UCs</th><th class="num">Lum.</th><th class="num" title="Carga especial (kVA)">Esp.</th>'+
      '<th class="num" title="UCs no trecho + UCs a jusante">UCt</th><th class="num">Tab. 17</th><th class="num">× Fproj</th>'+
      '<th class="num" title="Distribuída no trecho">C</th><th class="num" title="Acumulada no fim do trecho">D</th><th class="num">(C/2+D)·B</th>'+
      '<th>Bitola</th><th class="num">Unitária</th><th class="num">No trecho</th><th class="num">Total</th></tr></thead><tbody>'+
      r.trechos.map(function(t){ var e=t.elk||{};
        return "<tr"+(t.excedeQueda?' class="fora"':"")+'><td class="mono"><strong>'+esc(t.designacao)+"</strong>"+
          '<div style="font-size:11px;color:var(--muted);white-space:normal;max-width:150px;line-height:1.35">postes '+esc((t.pontos||[]).join(", "))+"</div>"+
          '</td><td class="num">'+num(t.comprimento/100,2)+
          '</td><td class="num">'+(e.uc1?num(e.uc1):"—")+'</td><td class="num">'+(e.lum1?num(e.lum1):"—")+'</td><td class="num">'+n2(e.esp1)+
          '</td><td class="num">'+(e.uc2?num(e.uc2):"—")+'</td><td class="num">'+(e.lum2?num(e.lum2):"—")+'</td><td class="num">'+n2(e.esp2)+
          '</td><td class="num">'+num(e.uct||0)+'</td><td class="num">'+(e.dTab===null||e.dTab===undefined||!e.uct?"—":num(e.dTab,2))+
          '</td><td class="num">'+(e.L?num(e.L,2):"—")+
          '</td><td class="num">'+(t.cargaLocal?num(t.cargaLocal,2):"—")+'</td><td class="num">'+num(t.cargaJusante,2)+
          '</td><td class="num">'+num(t.momento,2)+
          "</td><td>"+(t.bitola?esc(t.bitola):'<span class="pill">sem bitola</span>')+
          '</td><td class="num">'+(t.coef===null?'<span class="pill">—</span>':num(t.coef,4))+
          '</td><td class="num">'+(t.queda===null?"—":num(t.queda,2))+
          '</td><td class="num"><strong>'+(t.queda===null?"—":num(t.quedaAcumulada,2))+"</strong>"+
          (t.excedeQueda?' <span class="chip bad">&gt; '+num(t.limite,1)+"%</span>":"")+"</td></tr>"; }).join("")+
      "</tbody></table></div></div>";
  });
  h+='<p class="note">Como na planilha da Elektro: a demanda por unidade de cada trecho sai da Tabela 17 pela soma das unidades do trecho '+
    '(as dos postes do meio mais as do ponto final e de tudo depois dele) e pelo tipo de consumidor, vezes o fator de projeção, arredondada em 2 casas. '+
    'C = unidades do meio × essa demanda + luminárias + carga especial do meio; D = o mesmo para o ponto final e tudo depois dele, truncado em 2 casas. '+
    'Total = (C ÷ 2 + D) × comprimento em centenas de metros, queda = total × unitária do cabo (Tabela 26) e acumulada = anterior + queda, tudo truncado em 2 casas. '+
    'A carga do poste do transformador entra só no carregamento.</p>';
  return h;
}

/* ==========================================================================
   ESFORÇO MECÂNICO — tela
   ========================================================================== */
function fmtAltura(a){ return a===null||a===undefined?"—":String(a).replace(".",","); }
function fmtAng(a){ return a===null||a===undefined||a===""?"—":num(Number(a),0)+"°"; }

/* Rótulo do vão como aparece no relatório: de onde para onde, com as letras. */
function rotuloVao(obra,pontoId,v){
  var pts={}; (obra.pontos||[]).forEach(function(p){ pts[String(p.id)]=p; });
  var l=function(id){ var p=pts[id]; return p&&p.letra?String(p.letra).toUpperCase():id; };
  return l(String(pontoId))+"–"+l(v.outro);
}

function viewEsforco(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  o.trafos=o.trafos||[]; o.pontos=o.pontos||[]; o.trechos=o.trechos||[];
  var h=cabecalhoObra(o,"Força dos cabos em cada poste, resultante e poste escolhido, pela GED 3648.");
  var calc=calcularEsforcos(o), ctx=calc.ctx;
  var ed=podeEditarObra();

  /* O que a conta precisa e onde corrigir. */
  var faltam=[];
  if(!ctx.uf||!ctx.kv) faltam.push("o município da obra, que define a UF e a classe de tensão");
  if(!ctx.vao) faltam.push("o vão básico entre postes");
  if(faltam.length)
    h+='<div class="consist bad"><div><strong>Faltam dados na folha</strong><div class="note">Preencha '+
       faltam.join(" e ")+" para o cálculo rodar.</div></div></div>";

  /* Parâmetros da obra para o esforço. */
  var cabos=(ctx.uf&&ctx.kv&&ctx.vao)?cabosPrimariosGed(ctx.uf,ctx.kv,ctx.vao):[];
  var daFolha=tagPrimarioDaFolha(o.caboPrimario);
  var opPrim='<option value="">'+(daFolha?"Da folha de dados ("+esc(daFolha)+")":"—")+"</option>"+
    cabos.map(function(x){ return '<option value="'+esc(x.tag)+'"'+(String(o.caboPrimarioMec||"")===String(x.tag)?" selected":"")+">"+
      esc(x.tag+" · "+x.bitola.trim()+" · "+x.tipo.replace(/^\d-/,"").toLowerCase()+" · "+x.tracao+" kgf")+"</option>"; }).join("");
  var opAlt=function(k,lista,padrao){
    return '<select data-mec="'+k+'"'+(ed?"":" disabled")+'><option value="">Padrão ('+fmtAltura(padrao)+" m)</option>"+
      lista.map(function(a){ return '<option value="'+a+'"'+(String(o[k]||"")===String(a)?" selected":"")+">"+fmtAltura(a)+" m</option>"; }).join("")+"</select>";
  };
  var par=(cat("postes")&&cat("postes").parametros)||{};
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Parâmetros do esforço</h3>'+
    '<p class="sub">UF, classe de tensão e vão básico vêm da folha de dados e escolhem a linha da tabela de tração.</p></div></div>'+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c1"><label>UF</label><input value="'+esc(ctx.uf||"—")+'" disabled></div>'+
    '<div class="fld c1"><label>Classe de tensão</label><input value="'+esc(ctx.kv?ctx.kv+" kV":"—")+'" disabled></div>'+
    '<div class="fld c1"><label>Vão básico</label><input value="'+esc(ctx.vao?ctx.vao+" m":"—")+'" disabled></div>'+
    '<div class="fld c3"><label>Cabo primário na GED 3648</label><select data-mec="caboPrimarioMec"'+(ed?"":" disabled")+">"+opPrim+"</select>"+
      '<div class="drv">'+(daFolha?"A folha indica "+esc(o.caboPrimario)+", que existe na tabela.":
        (o.caboPrimario?"A folha indica "+esc(o.caboPrimario)+", que não é uma tag da GED 3648: escolha aqui.":"Escolha o cabo dos vãos primários."))+"</div></div>"+
    '<div class="fld c2"><label>Altura do poste com primário</label>'+opAlt("alturaPostePrim",alturasPoste(true),par.alturaPrimario||11)+"</div>"+
    '<div class="fld c2"><label>Altura do poste só com secundário</label>'+opAlt("alturaPosteSec",alturasPoste(false),par.alturaSecundario||9)+"</div>"+
    '<div class="fld c3"><label>Final da tag do cabo secundário</label><input value="Automático, poste a poste" disabled>'+
      '<div class="drv">0 no fim de linha e no poste de transformador (50, 70, 120…); 1 quando o cabo passa pelo poste (51, 71, 121…).</div></div>'+
    "</div></div></div>";

  if(!o.trechos.length){
    return h+'<div class="panel"><div class="empty"><h4>Nenhum vão lançado</h4>'+
      "<p>O esforço é calculado a partir dos trechos da aba de vãos entre pontos.</p></div></div>";
  }

  /* Grade de postes: o que só o projetista sabe — ângulos, altura, estai. */
  var porId={}; calc.postes.forEach(function(r){ porId[r.id]=r; });
  var opsAlt=function(){ return alturasPoste(false).map(function(a){ return [a,fmtAltura(a)+" m"]; }); };
  var cols=[
    {l:"Poste",w:60,calc:function(r){ return '<strong class="mono">'+esc(r.id)+"</strong>"+(r.letra?' <span class="pill">'+esc(String(r.letra).toUpperCase())+"</span>":""); }},
    {l:"Vãos, na ordem da conta",w:230,calc:function(r){
      var c=porId[String(r.id)]; if(!c) return "—";
      return c.vaos.map(function(v,i){
        return '<div style="white-space:nowrap"><span class="mono" style="color:var(--muted)">'+(i+1)+"</span> "+
          esc(rotuloVao(o,r.id,v))+' <span style="color:var(--muted);font-size:11.5px">'+
          esc([v.prim?v.prim:null,v.sec?"sec "+v.bitola:null,v.tagNeu?"neutro "+v.tagNeu:null].filter(Boolean).join(" + ")||"sem cabo")+"</span></div>"; }).join(""); }},
    {k:"ang12",l:"Âng. vão 1–2 (°)",tipo:"number",min:0,max:360,num:1,w:110,ph:function(r){ var c=porId[String(r.id)]; return c&&c.vaos.length===2?"180":""; }},
    {k:"ang23",l:"Âng. vão 2–3 (°)",tipo:"number",min:0,max:360,num:1,w:110},
    {k:"ang34",l:"Âng. vão 3–4 (°)",tipo:"number",min:0,max:360,num:1,w:110},
    {k:"alturaPoste",l:"Altura",w:110,ops:opsAlt,vazio:"Automática"},
    {k:"estai",l:"Estai",w:120,ops:function(){ return [["ECP","Cruzeta a poste"],["EPP","Poste a poste"]]; },vazio:"Sem estai"},
    {k:"caboEstai",l:"Cabo do estai",w:130,vazio:"Primário da obra",ops:function(){ return cabos.map(function(x){ return [x.tag,x.tag]; }); }},
    {k:"calcEspecifico",l:"Vão real",w:100,ops:function(){ return [["Sim","Sim"]]; },vazio:"Não"},
    {k:"equipamento",l:"Equipamento",w:190,
     vazio:function(r){ var c=porId[String(r.id)]; return c&&c.trafo?"Transformador "+num(c.trafo.potencia)+" kVA":"Nenhum"; },
     ops:function(r){ var c=porId[String(r.id)];
       if(c&&c.trafo){ var pt=String(c.trafo.potencia).replace(".",","); return [["CE"+pt,"CE"+pt+" · transformador em calçada estreita"]]; }
       return equipamentosDisponiveis(); }},
    {k:"elo",l:"Elos e alterações",w:170,vazio:"—",ops:function(r){ var c=porId[String(r.id)]; return elosDisponiveis(c?c.equipamento:(r.equipamento||"")); }},
    {k:"estruturaSecManual",l:"Estrutura secundária",w:150,vazio:"Automática",ops:function(r){
      var c=porId[String(r.id)], auto=c&&c.estruturaSecInfo&&c.estruturaSecInfo.estrutura;
      var l=estruturasSecundariasDisponiveis().map(function(e){ return [e,e+(e===auto?" (a da regra)":"")]; });
      // Escolhida antes de uma troca de nome: continua valendo, com o nome novo.
      var m=r.estruturaSecManual?String(r.estruturaSecManual):"";
      if(m&&nomeEstrutura(m)!==m) l.unshift([m,nomeEstrutura(m)+" (antes "+m+")"]);
      return l; }}
  ];
  cols.pula=function(r){ return !porId[String(r.id)]; };
  h+=grade("Postes","Ângulo entre vãos como na planilha: 180° é linha reta. Com dois vãos e nada digitado vale 180°. "+
    "Vão real usa o comprimento do trecho no lugar do vão básico. Equipamento e Elos e alterações são as colunas F e G da planilha: "+
    "mudam a estrutura primária (chave fusível, chave faca, para-raios, montagem do transformador…) e entram na lista de materiais.","pontos",cols,o.pontos,null);

  /* Relatório por poste, no formato da impressão da planilha. */
  var resumo={}, comAlerta=0;
  calc.postes.forEach(function(r){ if(r.nome) resumo[r.nome]=(resumo[r.nome]||0)+1; if(r.alertas.length) comAlerta++; });
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Esforço por poste</h3>'+
    '<p class="sub">'+calc.postes.length+" poste"+(calc.postes.length===1?"":"s")+" com vãos"+
    (Object.keys(resumo).length?" · "+Object.keys(resumo).sort().map(function(k){ return resumo[k]+"× "+k; }).join(" · "):"")+"</p></div>"+
    "<div>"+(comAlerta?'<span class="chip warn">'+comAlerta+" poste"+(comAlerta>1?"s":"")+" com aviso</span>":
      (calc.postes.length?'<span class="chip ok">sem avisos</span>':""))+
    (calc.postes.length?' <button class="btn ghost sm" id="btnImpEsforco" title="Quadro do esforço no modelo de impressão, com o cabeçalho da obra">Imprimir quadro</button>':"")+"</div></div>";
  var celVao=function(r,i){
    var v=r.vaos[i]; if(!v) return '<td></td><td></td>';
    // A tag sai com o final 0 ou 1 do poste, como se digita na coluna J da planilha.
    var fim=r.estruturaSecInfo&&r.estruturaSecInfo.final, tag=v.sec?(fim?tagComSufixo(v.sec,fim):v.sec):(v.tagNeu||"");
    return '<td class="mono">'+(v.prim?esc(v.prim):"")+'</td><td class="mono">'+esc(tag)+"</td>";
  };
  h+='<div class="tbl-wrap"><table><thead>'+
    '<tr><th rowspan="2">Poste</th><th colspan="2">Vão 01</th><th colspan="2">Vão 02</th><th colspan="2">Vão 03</th><th colspan="2">Vão 04</th>'+
    '<th colspan="3" class="num">Ângulo entre vãos</th><th rowspan="2" class="num">Força resultante (kgf)</th>'+
    '<th rowspan="2">Tipo de poste</th><th rowspan="2">Estrutura primária</th><th rowspan="2">Estrutura secundária</th></tr>'+
    "<tr><th>Prim.</th><th>Sec.</th><th>Prim.</th><th>Sec.</th><th>Prim.</th><th>Sec.</th><th>Prim.</th><th>Sec.</th>"+
    '<th class="num">1–2</th><th class="num">2–3</th><th class="num">3–4</th></tr></thead><tbody>'+
    calc.postes.map(function(r){
      return "<tr"+(r.alertas.length?' class="fora"':"")+'><td class="mono"><strong>'+esc(r.id)+"</strong>"+
        (r.ponto.letra?' <span class="pill">'+esc(String(r.ponto.letra).toUpperCase())+"</span>":"")+"</td>"+
        celVao(r,0)+celVao(r,1)+celVao(r,2)+celVao(r,3)+
        '<td class="num">'+(r.vaos.length===1?"FL":fmtAng(r.angulos[0]))+'</td><td class="num">'+fmtAng(r.angulos[1])+
        '</td><td class="num">'+fmtAng(r.angulos[2])+'</td><td class="num"><strong>'+(r.R===null?"—":num(r.R,1))+"</strong></td>"+
        "<td>"+(r.nome?'<strong class="mono">'+esc(r.nome)+'</strong> <span style="color:var(--muted);font-size:11.5px">'+r.poste+" daN</span>":"—")+"</td>"+
        '<td class="mono">'+esc(r.estruturaPrim||"—")+(r.ponto.equipamento||r.elo?' <span class="pill">'+esc([r.ponto.equipamento,r.elo].filter(Boolean).join(" · "))+"</span>":"")+
        '</td><td class="mono">'+esc(r.estruturaSec||"—")+
        (r.estruturaSecManual?' <span class="pill">manual</span>':"")+"</td></tr>"+
        (r.alertas.length?'<tr class="fora"><td></td><td colspan="15" style="font-size:12px;color:var(--alert)">'+
          r.alertas.map(esc).join("<br>")+"</td></tr>":"");
    }).join("")+"</tbody></table></div></div>";

  /* Conta aberta: cada força e cada resultante, para conferir contra a planilha. */
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Conta aberta</h3>'+
    '<p class="sub">F = tração × altura do cabo ÷ altura livre, em kgf. As colunas são as CU a DJ da planilha.</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Poste</th><th class="num">Altura</th><th class="num">Alt. livre</th>'+
    '<th class="num">Alt. prim.</th><th class="num">Alt. sec.</th>'+
    '<th class="num">F1</th><th class="num">F2</th><th class="num">F3</th><th class="num">F4</th>'+
    '<th class="num">R1</th><th class="num">β</th><th class="num">R2</th><th class="num">γ</th><th class="num">R3</th>'+
    "<th>Regra do poste</th></tr></thead><tbody>"+
    calc.postes.map(function(r){
      var g=r.geo||{};
      var hs=g.secundario!==undefined?(g.secundario-((Number(r.altura)===9&&r.estai)?0.2:0)):null;
      var f=function(x){ return x?num(x,2):"—"; };
      return '<tr><td class="mono"><strong>'+esc(r.id)+'</strong></td><td class="num">'+fmtAltura(r.altura)+
        (r.ponto.alturaPoste?"":' <span style="color:var(--muted);font-size:11px">auto</span>')+
        '</td><td class="num">'+(g.livre!==undefined?num(g.livre,2):"—")+'</td><td class="num">'+(g.primario?num(g.primario,2):"—")+
        '</td><td class="num">'+(hs!==null?num(hs,2):"—")+"</td>"+
        r.F.map(function(x){ return '<td class="num">'+f(x)+"</td>"; }).join("")+
        '<td class="num">'+f(r.res.R1)+'</td><td class="num">'+(r.res.beta?num(r.res.beta,1)+"°":"—")+
        '</td><td class="num">'+f(r.res.R2)+'</td><td class="num">'+(r.res.gama?num(r.res.gama,1)+"°":"—")+
        '</td><td class="num">'+f(r.res.R3)+'</td><td style="font-size:12px">'+esc(r.regra||"—")+
        (r.especifico?' <span class="pill">vão real</span>':"")+(r.estai?' <span class="pill">estai '+esc(r.estai)+"</span>":"")+"</td></tr>";
    }).join("")+"</tbody></table></div></div>";

  h+='<p class="note">O poste é o de menor capacidade nominal cuja capacidade útil comporta a resultante: '+
    capacidadesPoste().map(function(c){ return c.nominal+" daN até "+num(c.util,0)+" kgf"; }).join(", ")+
    ". Valem os mínimos da planilha: 9 m em ângulo acima de "+ctx.angMax9+"° é 9/4, 12 m é no mínimo 400, "+
    "secundário de 120 mm² é no mínimo 400 e a estrutura da rede compacta impõe a capacidade mínima dela.</p>";
  return h;
}

/* ==========================================================================
   CINTAS E SUPORTE — tela
   ========================================================================== */
function viewCintasObra(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  o.trafos=o.trafos||[]; o.pontos=o.pontos||[]; o.trechos=o.trechos||[];
  var h=cabecalhoObra(o,"Cintas de cada poste e suporte de transformador, pela tabela de cintas da planilha.");
  var c=calcularCintas(o);
  var comPoste=c.postes.filter(function(x){ return x.esforco.nome; });
  if(!c.postes.length)
    return h+'<div class="panel"><div class="empty"><h4>Nenhum poste com vãos</h4>'+
      "<p>As cintas saem do tipo de poste e das estruturas calculados na aba de esforço mecânico.</p></div></div>";

  /* Totais por diâmetro: é o que vai para a lista de materiais. */
  var diams=Object.keys(c.porDiametro).map(Number).sort(function(a,b){ return a-b; });
  var sups=Object.keys(c.suportes).map(Number).sort(function(a,b){ return a-b; });
  var totC=diams.reduce(function(s,d){ return s+c.porDiametro[d]; },0);
  var totS=sups.reduce(function(s,d){ return s+c.suportes[d]; },0);
  h+='<div class="grid g2" style="gap:14px;margin-bottom:14px">'+
    '<div class="panel"><div class="panel-h"><div><h3>Cintas por diâmetro</h3><p class="sub">'+totC+" cinta"+(totC===1?"":"s")+" na obra</p></div></div>"+
    (diams.length?'<div class="tbl-wrap"><table><thead><tr><th class="num">Diâmetro da cinta (mm)</th><th class="num">Quantidade</th></tr></thead><tbody>'+
      diams.map(function(d){ return '<tr><td class="num mono">'+d+'</td><td class="num"><strong>'+c.porDiametro[d]+"</strong></td></tr>"; }).join("")+
      '<tr><td class="num"><strong>Total</strong></td><td class="num"><strong>'+totC+"</strong></td></tr></tbody></table></div>":
      '<div class="empty" style="padding:22px"><p>Nenhuma cinta calculada ainda.</p></div>')+"</div>"+
    '<div class="panel"><div class="panel-h"><div><h3>Suporte de transformador</h3><p class="sub">'+totS+" suporte"+(totS===1?"":"s")+" na obra</p></div></div>"+
    (sups.length?'<div class="tbl-wrap"><table><thead><tr><th class="num">Diâmetro do suporte (mm)</th><th class="num">Quantidade</th></tr></thead><tbody>'+
      sups.map(function(d){ return '<tr><td class="num mono">'+d+'</td><td class="num"><strong>'+c.suportes[d]+"</strong></td></tr>"; }).join("")+"</tbody></table></div>":
      '<div class="empty" style="padding:22px"><p>Nenhum poste de transformador com suporte na tabela.</p></div>')+"</div></div>";

  /* Por poste: cada estrutura, com as posições e o diâmetro da cinta em cada uma. */
  var comAviso=c.postes.filter(function(x){ return x.cintas.alertas.length||!x.esforco.nome; }).length;
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Cintas por poste</h3>'+
    '<p class="sub">Posição medida do topo do poste. Diâmetro no ponto = topo + posição × '+num(conicidadePadrao(),2)+".</p></div>"+
    "<div>"+(comAviso?'<span class="chip warn">'+comAviso+" poste"+(comAviso>1?"s":"")+" com aviso</span>":'<span class="chip ok">sem avisos</span>')+"</div></div>"+
    '<div class="tbl-wrap"><table><thead><tr><th>Poste</th><th>Tipo de poste</th><th>Estrutura</th><th>Chave na tabela</th>'+
    '<th class="num">Posição (mm)</th><th class="num">Ø no poste (mm)</th><th class="num">Cinta (mm)</th><th>Suporte</th></tr></thead><tbody>'+
    c.postes.map(function(x){
      var r=x.esforco, k=x.cintas, p=r.ponto;
      var cab='<td class="mono"><strong>'+esc(r.id)+"</strong>"+(p.letra?' <span class="pill">'+esc(String(p.letra).toUpperCase())+"</span>":"")+"</td>";
      if(!r.nome)
        return "<tr"+' class="fora">'+cab+'<td colspan="7" style="font-size:12px">Sem tipo de poste: resolva o esforço mecânico deste poste primeiro.</td></tr>';
      var linhas=[];
      k.chaves.forEach(function(ch){
        var sup=Object.keys(ch.suportes||{}).map(function(d){ return ch.suportes[d]+"× Ø"+d; }).join(", ");
        ch.cintas.forEach(function(ci,j){
          linhas.push("<td>"+(j===0?esc(ch.tipo)+' <span class="mono" style="color:var(--muted)">'+esc(ch.estrutura)+"</span>"+
              (ch.luminaria?' <span style="font-size:11.5px;color:var(--muted)">'+esc(ch.luminaria)+"</span>":""):"")+"</td>"+
            '<td class="mono" style="color:var(--muted);font-size:12px">'+(j===0?esc(ch.chave):"")+"</td>"+
            '<td class="num">'+num(ci.posicao,0)+'</td><td class="num">'+num(ci.diametro,1)+'</td><td class="num"><strong>'+ci.cinta+"</strong></td>"+
            "<td>"+(j===0&&sup?esc(sup):"")+"</td>");
        });
      });
      var n=linhas.length, out="";
      if(!n) out="<tr>"+cab+'<td class="mono">'+esc(r.nome)+'</td><td colspan="6" style="color:var(--muted);font-size:12px">Nenhuma cinta para este poste.</td></tr>';
      linhas.forEach(function(l,i){
        out+="<tr>"+(i===0?cab.replace("<td",'<td rowspan="'+n+'"')+'<td rowspan="'+n+'" class="mono"><strong>'+esc(r.nome)+"</strong></td>":"")+l+"</tr>";
      });
      if(k.alertas.length) out+='<tr class="fora"><td></td><td colspan="7" style="font-size:12px;color:var(--alert)">'+k.alertas.map(esc).join("<br>")+"</td></tr>";
      return out;
    }).join("")+"</tbody></table></div></div>";

  h+='<p class="note">Cada poste gera uma chave por estrutura montada nele, com o tipo de poste na frente: estrutura primária, '+
    "estai, estrutura secundária e braço de iluminação pública (a primeira letra do modelo da luminária). A chave aponta "+
    "as posições de cinta na tabela da planilha, editável em Tabelas normativas, Cintas por estrutura. A cinta é o menor "+
    "múltiplo de 10 mm que acomoda o diâmetro do poste no ponto, arredondando para baixo até 5 mm.</p>";
  return h;
}

/* ==========================================================================
   LISTA DE MATERIAIS — tela
   ========================================================================== */
var SECOES_LISTA=["Rede de distribuição","Iluminação pública","Mergulho primário","Concretagem de postes","Aterramento temporário"];
/* As três primeiras são as da planilha e aparecem sempre; as outras (homologação parte 02)
   só aparecem quando alguma linha da lista usa a seção. */
function secoesVisiveis(linhas,semIP){ return SECOES_LISTA.filter(function(s,i){ if(semIP&&s==="Iluminação pública") return false; return i<3||(linhas||[]).some(function(l){ var x=l.l||l; return x.secao===s; }); }); }
var BITOLAS_SUB=["50","70","95","120","150","185","240","300","400"];
function fmtQtd(v){ if(v===null||v===undefined||v==="") return "—"; var n=Number(v); return Number.isInteger(n)?num(n,0):num(n,2); }
function viewLista(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  o.trafos=o.trafos||[]; o.pontos=o.pontos||[]; o.trechos=o.trechos||[];
  var h=cabecalhoObra(o,"Quantidades de material da obra: as estruturas de cada poste vezes a composição de cada uma, mais cabos, ferragens e equipamentos, como a aba LISTA DE MATERIAIS da planilha.");
  if(!abaNoEscopo(o,"lista")) return h+avisoForaEscopo(o,"lista");
  if(!items("lista_modelo").length||!items("composicao").length)
    return h+'<div class="panel"><div class="empty"><h4>Tabelas da lista não carregadas</h4>'+
      "<p>Faltam a composição das estruturas e as linhas da lista no banco. A carga é feita pelo seed do sistema.</p></div></div>";
  if(!o.trechos.length)
    return h+'<div class="panel"><div class="empty"><h4>Nenhum vão lançado</h4><p>A lista sai dos postes e vãos da obra.</p></div></div>';
  var L=calcularLista(o), ed=podeEditarObra();
  var ver=S.listaVer||"com", CC=calcularCustos(o,L);

  /* Parâmetros da lista. */
  var margens=(cat("lista_modelo")&&cat("lista_modelo").margemCotacao)||{};
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Parâmetros da lista</h3>'+
    '<p class="sub">Classe de tensão e tensão secundária vêm do município e entram nas descrições. Equipamento e elos de cada poste ficam na aba de esforço mecânico.</p></div></div>'+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c1"><label>Classe de tensão</label><input value="'+esc(L.info.classe?L.info.classe+" kV":"—")+'" disabled></div>'+
    '<div class="fld c2"><label>Tensão secundária</label><input value="'+esc(L.info.ff?L.info.ff+" / "+L.info.fn+" V":"—")+'" disabled></div>'+
    '<div class="fld c3"><label>Ligação dos consumidores</label><select data-mec="ligacaoConsumidores"'+(ed?"":" disabled")+">"+
      [[LIGACAO_RABICHO,"Rabichos (padrão da planilha)"],[LIGACAO_CONECTOR,"Conector de 4 derivações"]].map(function(x){
        return '<option value="'+(x[0]===LIGACAO_RABICHO?"":esc(x[0]))+'"'+(L.ligacao===x[0]?" selected":"")+">"+esc(x[1])+"</option>"; }).join("")+"</select>"+
      '<div class="drv">Rabicho: cunha e cabo nos ramais. Conector: 3 conectores de 4 saídas por conjunto de ramal.</div></div>'+
    (ehElektro(o)?'<div class="fld c2"><label>Padrão da lista</label><select data-mec="padraoLista"'+(ed?"":" disabled")+">"+
      '<option value=""'+(o.padraoLista!=="CPFL"?" selected":"")+'>Elektro (materiais e estruturas da Elektro)</option><option value="CPFL"'+(o.padraoLista==="CPFL"?" selected":"")+">Planilha (como a CPFL)</option></select>"+
      '<div class="drv">O cálculo é o mesmo; muda só o material de cada linha.</div></div>'+
      (L.padrao?'<div class="fld c2"><label>Tipo de poste (fichas da Elektro)</label><select data-mec="posteElk"'+(ed?"":" disabled")+">"+
        POSTE_ELK.map(function(x){ return '<option value="'+(x[0]==="circular"?"":x[0])+'"'+(colunaPosteElk(o)===x[0]?" selected":"")+">"+x[1]+"</option>"; }).join("")+"</select>"+
        '<div class="drv">Coluna de quantidade das fichas dos componentes.</div></div>':""):"")+
    '<div class="fld c2"><label>Mostrar</label><select data-ui="listaVer"><option value="com"'+(ver==="com"?" selected":"")+
      ">Só materiais com quantidade</option><option value=\"todos\""+(ver==="todos"?" selected":"")+">Todos os materiais</option></select></div>"+
    "</div>"+'<p class="note" style="margin:10px 0 0">Margem para cotação, por grupo: '+esc(Object.keys(margens).map(function(g){ return g+" "+num(margens[g]*100,0)+"%"; }).join(" · "))+".</p>"+
    "</div></div>";

  /* Avisos. */
  if(L.avisos.length)
    h+='<div class="consist bad"><div><strong>Conferir antes de usar a lista</strong><div class="note">'+L.avisos.map(esc).join("<br>")+"</div></div></div>";

  /* Resumo por seção. */
  var porSec={}; SECOES_LISTA.forEach(function(s){ porSec[s]={itens:0,ajustes:0}; });
  L.linhas.forEach(function(l){ var s=porSec[l.secao]; if(!s) return; if(l.final) s.itens++; if(l.ajuste!==null) s.ajustes++; });
  var cls=["line-70","line-35","line-10","line-70","line-35"];
  h+='<div class="grid g3" style="margin-bottom:14px">'+secoesVisiveis(L.linhas,L.semIP).map(function(s,i){
    return '<div class="stat '+cls[i%cls.length]+'"><div class="k">'+esc(s)+'</div><div class="v">'+porSec[s].itens+'</div><div class="f">'+
      (porSec[s].itens===1?"material":"materiais")+" com quantidade"+(porSec[s].ajustes?" · "+porSec[s].ajustes+" com ajuste manual":"")+"</div></div>"; }).join("")+"</div>";

  /* A lista, por seção, na ordem da planilha. */
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Lista de materiais</h3>'+
    '<p class="sub">Quantidade final = o ajuste, quando digitado; senão a de projeto. Para cotação = final + margem do grupo, para cima. "Origem" mostra de quais postes e estruturas vem cada quantidade. Os preços vêm da cotação, na aba Custos e resultado.</p></div></div>'+
    '<div class="tbl-wrap"><table class="lista-mat"><thead><tr><th class="num">Qtd. p/ cotação</th><th>Grupo</th><th class="num">Qtd. de projeto</th>'+
    '<th class="num" style="min-width:110px">Ajuste</th><th class="num">Qtd. final</th><th>Un.</th><th>Descrição</th><th>Fabricante</th><th>Fornecedor</th><th>'+(L.padrao?"Código Elektro":"GED")+"</th>"+
    '<th class="num">Valor unit.</th><th class="num">Valor total</th><th></th></tr></thead><tbody>';
  secoesVisiveis(L.linhas,L.semIP).forEach(function(sec){
    var ls=L.linhas.map(function(l,i){ return {l:l,i:i}; }).filter(function(x){ return x.l.secao===sec&&(ver==="todos"||x.l.final||x.l.ajuste!==null||x.l.projeto); });
    var n=L.linhas.filter(function(l){ return l.secao===sec&&l.final; }).length;
    h+='<tr class="secao-lista"><td colspan="13"><strong>'+esc(sec)+"</strong></td></tr>";
    if(!ls.length) h+='<tr><td colspan="13" style="color:var(--muted);font-size:12px">Nenhum material nesta seção.</td></tr>';
    ls.forEach(function(x){
      var l=x.l, c=l.cad||{};
      h+="<tr"+(l.ajuste!==null?' class="ajustado"':"")+'><td class="num"><strong>'+fmtQtd(l.cotacao)+'</strong></td><td style="font-size:12px">'+esc(l.grupo||"—")+
        '</td><td class="num">'+fmtQtd(l.projeto)+'</td><td class="num"><input type="number" step="any" min="0" data-ajuste="'+x.i+'" value="'+(l.ajuste===null?"":esc(l.ajuste))+
        '" placeholder="—" style="width:90px;text-align:right"'+(ed?"":" disabled")+'></td><td class="num"><strong>'+fmtQtd(l.final)+"</strong></td><td>"+esc(l.unidade||"")+
        "</td><td>"+esc(l.descricao)+(L.padrao&&!l.elektro?' <span class="chip warn">sem código Elektro</span>':(l.cad?"":' <span class="chip warn">fora do cadastro de materiais</span>'))+(l.mergulho?' <span class="pill">mergulho</span>':"")+
        '</td><td style="font-size:12px">'+esc(c.fabricante||"")+'</td><td style="font-size:12px">'+esc(c.fornecedor||"")+'</td><td class="mono" style="font-size:12px">'+esc(c.ged||"")+
        '</td><td class="num">'+(CC.linhas[x.i].unit?num(CC.linhas[x.i].unit,2):"—")+'</td><td class="num">'+(CC.linhas[x.i].total?num(CC.linhas[x.i].total,2):"—")+
        '</td><td><button class="btn ghost sm" data-origem="'+x.i+'">Origem</button></td></tr>';
    });
    h+='<tr class="subtotal-lista"><td colspan="11">Subtotal '+esc(sec.toLowerCase())+": "+n+" materia"+(n===1?"l":"is")+' com quantidade</td><td class="num"><strong>'+
      brl(CC.subtotais[sec])+"</strong></td><td></td></tr>";
  });
  h+='<tr class="subtotal-lista"><td colspan="11"><strong>Total de materiais</strong>'+(CC.porCotacao?" (quantidade para cotação)":"")+
    '</td><td class="num"><strong>'+brl(CC.materiais)+"</strong></td><td></td></tr>";
  h+="</tbody></table></div></div>";

  /* Padrão Elektro: o que cada estrutura da planilha virou. */
  if(L.padrao){
    var re=L.elektro.estruturas.slice().sort(function(a,b){ return String(a.tag).localeCompare(String(b.tag))||String(a.bitola).localeCompare(String(b.bitola)); });
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Estruturas no padrão Elektro</h3>'+
      '<p class="sub">Cada estrutura que o esforço mecânico escolheu e o componente da Elektro que entrou no lugar, pela tabela de equivalência (no secundário, pela bitola do cabo no poste). Sem equivalência, entra a composição da planilha com os códigos Elektro do cadastro de materiais. Quantidades da coluna '+
      esc(POSTE_ELK.filter(function(x){ return x[0]===L.elektro.coluna; })[0][1].toLowerCase())+" das fichas.</p></div></div>"+
      '<div class="tbl-wrap"><table><thead><tr><th>Estrutura (planilha)</th><th>Bitola</th><th class="num">Quantidade</th><th>Componente Elektro</th><th>Postes</th></tr></thead><tbody>'+
      re.map(function(x){
        var c=x.como==="elektro"?'<span class="mono"><strong>'+esc(x.componentes.map(function(i){ return (i.n>1?i.n+"x":"")+i.comp; }).join(" + "))+"</strong></span> "+
          (x.falta&&x.falta.length?'<span class="chip warn">sem ficha: '+esc(x.falta.join(", "))+"</span>":(x.conferido?'<span class="chip ok">conferido</span>':'<span class="pill">a conferir</span>')):
          (x.como==="cpfl"?'<span class="chip warn">sem equivalência: composição da planilha</span>':'<span class="pill">sem materiais</span>');
        return '<tr><td class="mono"><strong>'+esc(x.tag)+"</strong></td><td>"+esc(x.bitola||"—")+'</td><td class="num">'+x.n+"</td><td>"+c+'</td><td style="font-size:12px">'+esc(x.postes.join(", "))+"</td></tr>"; }).join("")+
      "</tbody></table></div></div>";
  }

  /* Estruturas da obra: a linha 4 da planilha. */
  var nomes=Object.keys(L.cont).sort();
  var naComp={}; items("composicao").forEach(function(e){ naComp[e.estrutura]=1; });
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Estruturas da obra</h3>'+
    '<p class="sub">Quantas vezes cada nome aparece nos postes: tipo de poste, primária, secundária, engastamento, ramal de IP, luminária, aterramento, estai e fly-tap.</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Estrutura</th><th class="num">Quantidade</th><th>Postes</th><th>Composição</th></tr></thead><tbody>'+
    nomes.map(function(k){ var c=L.cont[k], poste=/^\d+(,\d+)?\/\d+$/.test(k);
      return '<tr><td class="mono"><strong>'+esc(k)+'</strong></td><td class="num">'+c.n+'</td><td style="font-size:12px">'+esc(c.postes.join(", "))+"</td><td>"+
        (poste?'<span class="pill">tipo de poste: conta na linha do poste</span>':(naComp[k]?'<span class="chip ok">na tabela</span>':'<span class="pill">sem materiais na tabela</span>'))+"</td></tr>"; }).join("")+
    "</tbody></table></div></div>";

  /* O que cada poste leva para a lista (colunas W a AH do esforço). */
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Postes: o que entra na lista</h3>'+
    '<p class="sub">Colunas W a AH do esforço mecânico. Ramal: conjuntos pelas ligações do ponto (até '+parLista().lig1+" ligações = 1, até "+parLista().lig2+" = 2), IP quando o secundário é só de 35 mm².</p></div></div>"+
    '<div class="tbl-wrap"><table><thead><tr><th>Poste</th><th>Tipo</th><th>Equip.</th><th>Elos e alt.</th><th>Primária</th><th>Secundária</th><th>Cabos J · L · N · P</th>'+
    "<th>Engast.</th><th>Ramal</th><th>Luminária</th><th>Aterramento</th><th>Estai</th></tr></thead><tbody>"+
    L.postes.map(function(P){ var r=P.r;
      return '<tr><td class="mono"><strong>'+esc(P.id)+'</strong></td><td class="mono">'+esc(r.nome||"—")+'</td><td class="mono">'+esc(P.equipamento||"—")+
        '</td><td class="mono">'+esc(P.elo||"—")+'</td><td class="mono">'+esc(r.estruturaPrim||"—")+'</td><td class="mono">'+esc(r.estruturaSec||"—")+
        '</td><td class="mono" style="font-size:12px">'+esc(P.cel.map(function(c){ return c||"–"; }).join(" · "))+'</td><td class="mono">'+esc(P.eng||"—")+
        '</td><td class="mono">'+esc(P.ramal===0?"—":P.ramal)+'</td><td class="mono">'+esc(P.lum||"—")+'</td><td class="mono" title="'+esc(P.atPorque)+'">'+esc(P.at||"—")+
        '</td><td class="mono">'+esc(r.estai||"—")+"</td></tr>"; }).join("")+"</tbody></table></div></div>";

  /* Fly-taps nos pontos de conexão. */
  if(o.pontos.some(ehConexao)){
    var porFT={}; L.flyTaps.forEach(function(f){ porFT[f.id]=f; });
    var cft=[
      {l:"Ponto",w:80,calc:function(r){ return '<strong class="mono">'+esc(r.id)+"</strong>"; }},
      {l:"Vãos",w:200,calc:function(r){ return esc((o.trechos||[]).filter(function(t){ return String(t.de)===String(r.id)||String(t.para)===String(r.id); })
        .map(function(t){ return t.de+"–"+t.para+" ("+(NOME_CLASSE[t.classificacao]||t.classificacao)+")"; }).join(", ")||"—"); }},
      {k:"flyTapPrim",l:"Fly-tap primário",w:170,vazio:function(r){ var f=porFT[String(r.id)]; return "Automático ("+(f&&f.autoPrim?f.autoPrim:"nenhum")+")"; },
       ops:function(){ return [["FTP","FTP · no meio do vão"],["nenhum","Nenhum"]]; }},
      {k:"flyTapSec",l:"Fly-tap secundário",w:210,vazio:function(r){ var f=porFT[String(r.id)]; return "Automático ("+(f&&f.autoSec?f.autoSec:"nenhum")+")"; },
       ops:function(){ return [["FTS","FTS · conectado, fases e neutro"],["FTSS","FTSS · seccionado"],["FTN","FTN · só o neutro"],["nenhum","Nenhum"]]; }}];
    cft.pula=function(r){ return !ehConexao(r); };
    h+=grade("Fly-taps","Cada ponto de conexão (FT) entra como estrutura FTP e FTS/FTSS/FTN, como nas colunas AG e AH da planilha. Sem escolha, vale o automático pelos vãos que chegam.",
      "pontos",cft,o.pontos,null);
  }

  /* Circuitos secundários subterrâneos que saem do transformador. */
  var opsB=function(){ return BITOLAS_SUB.map(function(b){ return [b,b+" mm²"]; }); };
  h+=grade("Circuitos subterrâneos do transformador","Colunas A a E do esforço mecânico: cabo de cobre flexível (fase × 3, neutro × 1) e terminais KL de cada circuito.",
    "circuitosSub",[{k:"nome",l:"Circuito",w:160},{k:"comprimento",l:"Comprimento (m)",tipo:"number",min:0,num:1,w:120},
      {k:"quantidade",l:"Quantidade",tipo:"number",min:0,num:1,w:100},{k:"fase",l:"Bitola da fase",w:130,ops:opsB,vazio:"—"},
      {k:"neutro",l:"Bitola do neutro",w:130,ops:opsB,vazio:"—"}],o.circuitosSub||[],"circuito");

  h+='<p class="note">Mergulho primário: entram as estruturas de entrada de cliente; cabo isolado, terminações, duto e terminais do mergulho dependem dos dados do ramal subterrâneo, que a folha ainda não tem, e ficam zero como na planilha sem esses dados. '+
    "A composição de cada estrutura fica em Tabelas normativas, Composição das estruturas.</p>";
  return h;
}
/* ==========================================================================
   CUSTOS E RESULTADO — tela
   ========================================================================== */
function brl(v){ return (v===null||v===undefined||isNaN(Number(v)))?"—":"R$ "+Number(v).toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2}); }
function pct(v,d){ return (v===null||v===undefined||isNaN(Number(v)))?"—":num(Number(v)*100,d===undefined?2:d)+"%"; }
function inCusto(caminho,valor,opts){
  opts=opts||{}; var ed=podeEditarObra();
  var v=valor===null||valor===undefined?"":(opts.pct?Number((Number(valor)*100).toPrecision(12)):valor);
  return '<input type="number" step="any" '+(opts.min===undefined?'min="0" ':"")+'data-cu="'+esc(caminho)+'"'+(opts.pct?' data-pct="1"':"")+
    ' value="'+esc(v)+'" placeholder="'+esc(opts.ph||"")+'"'+(ed?"":" disabled")+' style="width:'+(opts.w||110)+'px;text-align:right">';
}
function viewCustos(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"Preço de cada material, assessoria na compra, curva ABC, custo por estrutura e por metro de circuito, total de serviços, impostos de cada nota, custos operacionais e resultado líquido.");
  if(!abaNoEscopo(o,"custos")) return h+avisoForaEscopo(o,"custos");
  if(!items("lista_modelo").length)
    return h+'<div class="panel"><div class="empty"><h4>Tabelas da lista não carregadas</h4><p>A carga é feita pelo seed do sistema.</p></div></div>';
  if(!(o.trechos||[]).length)
    return h+'<div class="panel"><div class="empty"><h4>Nenhum vão lançado</h4><p>Os custos saem da lista de materiais da obra.</p></div></div>';
  var C=calcularCustos(o), cu=o.custos||{}, sv=C.servicos, op=C.operacionais, ed=podeEditarObra();
  var ver=S.custosVer||"com";

  /* Resumo. */
  h+='<div class="grid g3" style="margin-bottom:14px">'+
    '<div class="stat line-70"><div class="k">Valor do contrato</div><div class="v" style="font-size:22px">'+brl(C.contrato)+'</div><div class="f">materiais '+brl(C.materiais)+(C.assessoriaMateriais.valor?" + assessoria na compra "+brl(C.assessoriaMateriais.valor):"")+" + serviços "+brl(sv.total)+"</div></div>"+
    '<div class="stat line-35"><div class="k">Resultado líquido</div><div class="v" style="font-size:22px">'+(C.resultado===null?"—":brl(C.resultado))+'</div><div class="f">'+
      (C.resultado===null?"digite o total de serviços":pct(C.margem)+" do total de serviços")+"</div></div>"+
    '<div class="stat line-10"><div class="k">Por poste ('+op.nPostes+")</div><div class=\"v\" style=\"font-size:22px\">"+brl(C.contratoPorPoste)+'</div><div class="f">contrato por poste · serviços '+
      brl(C.servicoPorPoste)+" · resultado "+brl(C.resultadoPorPoste)+"</div></div></div>";
  if(C.semPreco.length)
    h+='<div class="consist warn"><div><strong>'+C.semPreco.length+" materia"+(C.semPreco.length===1?"l":"is")+" com quantidade e sem preço</strong>"+
      '<div class="note">Entram com preço zero no total, como na planilha: '+esc(C.semPreco.slice(0,6).map(function(x){ return x.l.descricao; }).join("; "))+(C.semPreco.length>6?"…":"")+"</div></div></div>";

  /* Preço dos materiais: uma coluna por item (homologação parte 02). */
  var am=C.assessoriaMateriais;
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Preço dos materiais</h3>'+
    '<p class="sub">'+(C.precosAntigos?'Esta obra usa as cotações por grupo de fornecedor digitadas antes desta versão (marcadas <span class="pill">antigo</span>). Para passar aos preços automáticos do cadastro, use o botão ao lado.'
      :'Preço automático: o do cadastro de materiais (<span class="pill">cadastro</span>) ou, sem ele, o de referência da planilha (<span class="pill">ref.</span>). Ao ajustar o preço no cadastro, todas as obras acompanham.')+
    ' Digite um preço só quando esta obra tiver um valor diferente; o valor total do item é a quantidade × o preço.</p></div>'+
    (ed&&C.precosAntigos?'<button class="btn ghost sm" id="btnPrecosAuto" title="Apaga as cotações por grupo desta obra; os preços digitados nesta obra continuam">Usar preços automáticos</button>':"")+"</div>"+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c2"><label>Totalizar pela quantidade</label><select data-cu-sel="totalizarPor"'+(ed?"":" disabled")+'><option value="">De projeto (padrão da planilha)</option><option value="cotacao"'+
      (C.porCotacao?" selected":"")+">Para cotação</option></select></div>"+
    '<div class="fld c2"><label>Mostrar</label><select data-ui="custosVer"><option value="com"'+(ver==="com"?" selected":"")+'>Só materiais com quantidade</option><option value="todos"'+
      (ver==="todos"?" selected":"")+">Todos os materiais</option></select></div>"+
    '<div class="fld c2"><label>Assessoria na compra de materiais (%)</label>'+inCusto("pctAssessoriaMateriais",cu.pctAssessoriaMateriais,{pct:1,w:110,ph:"0"})+
      '<div class="note" style="margin:4px 0 0">'+(am.pct?brl(am.valor)+" sobre "+brl(C.materiais)+", somado ao valor dos materiais":"somado ao valor dos materiais a ser orçado")+"</div></div>"+
    "</div></div>"+
    '<div class="tbl-wrap" style="max-height:620px"><table class="cotacao"><thead><tr><th>Descrição</th><th>Un.</th><th class="num">Qtd.</th><th class="num">Referência</th>'+
    '<th class="num">Preço unitário (R$)</th><th class="num">Valor total</th><th>Grupo de pagamento</th></tr></thead><tbody>';
  secoesVisiveis(C.linhas,C.L&&C.L.semIP).forEach(function(sec){
    var ls=C.linhas.filter(function(x){ return x.l.secao===sec&&(ver==="todos"||x.qtd); });
    h+='<tr class="secao-lista"><td colspan="7"><strong>'+esc(sec)+"</strong></td></tr>";
    var rotOrig={obra:"desta obra",antigo:"antigo",cadastro:"cadastro",ref:"ref."};
    ls.forEach(function(x){
      var v=x.precoNovo!==null?x.precoNovo:"", ph=x.precoAuto!==null&&x.precoAuto!==undefined?String(x.precoAuto).replace(".",","):"";
      h+="<tr"+(x.qtd&&!x.unit?' class="ajustado"':"")+'><td style="min-width:260px">'+esc(x.l.descricao)+'</td><td>'+esc(x.l.unidade||"")+'</td><td class="num">'+fmtQtd(x.qtd)+
        '</td><td class="num" style="color:var(--muted)">'+(x.ref?num(x.ref,2):"—")+"</td>"+
        '<td class="num"><input type="number" step="any" min="0" data-preco="'+esc(x.l.material)+'" value="'+esc(v)+'" placeholder="'+esc(ph)+'"'+(ed?"":" disabled")+' style="width:110px;text-align:right">'+
          (x.origemPreco?' <span class="pill orig"'+(x.origemPreco==="antigo"?' title="Menor cotação antiga ('+esc(x.grupo)+')"':"")+">"+rotOrig[x.origemPreco]+"</span>":"")+"</td>"+
        '<td class="num"><strong>'+(x.total?num(x.total,2):"—")+'</strong></td><td style="font-size:12px">'+esc(x.categoria)+"</td></tr>";
    });
    h+='<tr class="subtotal-lista"><td colspan="5">Subtotal '+esc(sec.toLowerCase())+'</td><td class="num"><strong>'+brl(C.subtotais[sec])+"</strong></td><td></td></tr>";
  });
  h+='<tr class="subtotal-lista"><td colspan="5"><strong>Total de materiais</strong></td><td class="num"><strong>'+brl(C.materiais)+"</strong></td><td></td></tr>";
  if(am.pct) h+='<tr class="subtotal-lista"><td colspan="5">Assessoria na compra de materiais ('+esc(num(am.pct*100,2))+'%)</td><td class="num"><strong>'+brl(am.valor)+"</strong></td><td></td></tr>"+
    '<tr class="subtotal-lista"><td colspan="5"><strong>Valor dos materiais a ser orçado</strong></td><td class="num"><strong>'+brl(C.materiaisOrcados)+"</strong></td><td></td></tr>";
  h+="</tbody></table></div></div>";
  h+=painelAnaliseCustos(C);

  /* Serviços e impostos. */
  var tabImp=function(tit,chave,nf,lista,extra){
    return '<div class="panel"><div class="panel-h"><div><h3>'+esc(tit)+'</h3><p class="sub">Valor da nota: <strong>'+brl(nf)+"</strong></p></div>"+
      (ed?'<button class="btn ghost sm" data-cu-add="'+chave+'">Incluir imposto</button>':"")+"</div>"+
      '<div class="tbl-wrap"><table><thead><tr><th>Imposto</th><th class="num">Alíquota (%)</th><th class="num">Valor</th><th class="num">% do total</th><th></th></tr></thead><tbody>'+
      lista.map(function(x,i){ return '<tr><td><input type="text" data-cu-txt="impostos.'+chave+"."+i+'.imposto" value="'+esc(x.imposto)+'"'+(ed?"":" disabled")+' style="width:120px"></td>'+
        '<td class="num">'+inCusto("impostos."+chave+"."+i+".aliquota",x.aliquota,{pct:1,w:90})+'</td><td class="num">'+num(x.valor,2)+'</td><td class="num">'+(sv.total?pct(x.valor/sv.total,4):"—")+
        '</td><td style="text-align:right">'+(ed?'<button class="btn danger sm" data-cu-del="'+chave+"|"+i+'">Tirar</button>':"")+"</td></tr>"; }).join("")+(extra||"")+
      '<tr class="subtotal-lista"><td colspan="2"><strong>Total</strong></td><td class="num"><strong>'+num(lista.reduce(function(s,x){ return s+x.valor; },0)+(chave==="maoDeObra"?sv.valorInss:0),2)+
      "</strong></td><td colspan=\"2\"></td></tr></tbody></table></div></div>";
  };
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Serviços</h3>'+
    '<p class="sub">O total de serviços se divide nas três notas pelos percentuais. Materiais = 100% − assessoria − mão de obra. A nota de entrada é a compra dos materiais, descontada do resultado.</p></div></div>'+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c2"><label>Total de serviços (R$)</label>'+inCusto("servicos.total",(cu.servicos||{}).total,{w:160})+"</div>"+
    '<div class="fld c1"><label>Assessoria (%)</label>'+inCusto("servicos.pctAssessoria",(cu.servicos||{}).pctAssessoria,{pct:1,w:100})+"</div>"+
    '<div class="fld c1"><label>Mão de obra (%)</label>'+inCusto("servicos.pctMaoDeObra",(cu.servicos||{}).pctMaoDeObra,{pct:1,w:100})+"</div>"+
    '<div class="fld c1"><label>Materiais (%)</label><input value="'+esc(num(sv.pctMateriais*100,2))+'" disabled style="width:100px;text-align:right"></div>'+
    '<div class="fld c2"><label>N.F. de entrada de materiais (R$)</label>'+inCusto("servicos.entradaMateriais",(cu.servicos||{}).entradaMateriais,{w:160})+"</div>"+
    "</div>"+(sv.pctMateriais<-1e-9?'<p class="note" style="color:var(--alert);margin:8px 0 0">Assessoria e mão de obra passam de 100%.</p>':"")+"</div></div>";
  var equip=cu.impostos&&temValor(cu.impostos.equipamentos)?cu.impostos.equipamentos:"";
  var linhaInss='<tr><td>INSS <span class="pill">sobre a mão de obra menos equipamentos</span></td><td class="num">'+inCusto("impostos.inss",sv.inss,{pct:1,w:90})+
    '</td><td class="num">'+num(sv.valorInss,2)+'</td><td class="num">'+(sv.total?pct(sv.valorInss/sv.total,4):"—")+"</td><td></td></tr>"+
    '<tr><td>Equipamentos (%)</td><td class="num">'+inCusto("impostos.equipamentos",equip,{pct:1,w:90,ph:"0"})+'</td><td colspan="3" style="font-size:12px;color:var(--muted)">parte da nota que não paga INSS</td></tr>';
  h+='<div class="grid g3" style="gap:14px;margin-bottom:14px">'+
    tabImp("N.F. projeto / engenharia consultiva","projeto",sv.nfProjeto,sv.impostosProjeto)+
    tabImp("N.F. mão de obra","maoDeObra",sv.nfMaoDeObra,sv.impostosMaoDeObra,linhaInss)+
    tabImp("N.F. revenda de materiais","revenda",sv.nfRevenda,sv.impostosRevenda)+"</div>";
  var ref=custosPadrao().referencia||{};
  if(ref.projeto) h+='<p class="note" style="margin:-4px 0 14px">Referência da planilha (coluna H): projeto '+ref.projeto.map(function(x){ return x.imposto+" "+pct(x.aliquota); }).join(", ")+
    " · mão de obra "+(ref.maoDeObra||[]).map(function(x){ return x.imposto+" "+pct(x.aliquota); }).join(", ")+
    " · entrada de materiais "+(ref.entrada||[]).map(function(x){ return x.imposto+" "+pct(x.aliquota); }).join(", ")+".</p>";

  /* Custos operacionais: equipe, custos rodoviários e estadias (homologação parte 02). */
  var e=op.entradas, oc=cu.operacionais||{}, base=custosPadrao().base||"base";
  var campo=function(k,l,opts){ opts=opts||{}; return '<div class="fld c'+(opts.c||1)+'"><label>'+esc(l)+"</label>"+inCusto("operacionais."+k,oc[k],{w:opts.w||110,pct:opts.pct,ph:opts.ph})+"</div>"; };
  var bloco=function(t,sub,campos){ return '<div class="op-bloco"><h4>'+esc(t)+'</h4><p class="note" style="margin:0 0 8px">'+esc(sub)+'</p><div class="fgrid">'+campos+"</div></div>"; };
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Custos operacionais</h3>'+
    "<p class=\"sub\">Dias e viagens pela regra da planilha: dias = postes ÷ 3, arredondado; viagens = dias ÷ 5 × 2; noites de hotel = postes ÷ 3.</p></div></div>"+
    '<div class="panel-b op-blocos">'+
    bloco("Equipe e projeto","Mão de obra pelo número de postes da lista.",
      campo("valorPoste","Valor por poste (R$)")+campo("funcionarios","Nº de funcionários")+campo("projeto","Projeto (R$)")+campo("trt","T.R.T. (R$)")+campo("engenheiro","Engenheiro (R$)"))+
    bloco("Custos rodoviários","Combustível pelo km rodado: km de cada viagem (ida e volta) × R$ por km × viagens. Manutenção em % do combustível + pedágio.",
      campo("kmViagem","Km por viagem (ida e volta)")+campo("combustivelKm","Combustível por km rodado (R$)")+campo("pedagio","Pedágio por viagem (R$)")+
      campo("manutencaoPct","Manutenção (% do combustível + pedágio)",{pct:1,ph:"0"})+
      (temValor(oc.combustivel)&&!op.porKm?campo("combustivel","Combustível por viagem ("+base+" - "+(o.municipio||"obra")+"), valor antigo",{c:2,w:130}):""))+
    bloco("Despesas de estadia","Refeições por funcionário e por dia; hotel por funcionário e por noite. Aluguel mensal para obra longa.",
      campo("diariaHotel","Hotel, diária (R$)")+campo("cafe","Café da manhã (R$)")+campo("almoco","Almoço (R$)",{ph:temValor(oc.marmitex)?String(oc.marmitex):""})+
      campo("jantar","Jantar (R$)",{ph:temValor(oc.marmitex)?String(oc.marmitex):""})+campo("aluguelMes","Aluguel por mês (R$)")+campo("mesesLocacao","Meses de locação"))+
    "</div>"+
    '<div class="tbl-wrap"><table><thead><tr><th>Item</th><th>Conta</th><th class="num">Valor</th><th class="num">% do total</th></tr></thead><tbody>'+
    [["Nº de postes","postes da lista de materiais",op.nPostes,null],
     ["Dias de obra e viagens","regra da planilha: "+num(op.diasRefeicao,0)+" dias · "+num(op.viagens,1)+" viagens","",null],
     ["Custo da mão de obra","valor por poste × "+op.nPostes+" postes",op.maoDeObra,1],
     ["Projeto, T.R.T. e engenheiro","digitados",e.projeto+e.trt+e.engenheiro,1],
     ["Combustível",op.porKm?num(op.viagens,1)+" viagens × "+num(e.kmViagem,0)+" km × "+num(e.combustivelKm,2)+" R$/km":num(op.viagens,1)+" viagens × valor por viagem",op.combustivel,1],
     ["Pedágio",num(op.viagens,1)+" viagens × "+num(e.pedagio,2),op.pedagio,1],
     ["Manutenção do veículo",num(e.manutencaoPct*100,1)+"% do combustível + pedágio",op.manutencao,1],
     ["Refeições",num(op.diasRefeicao,0)+" dias × (café + almoço + jantar) × "+e.funcionarios+" funcionários",op.refeicao,1],
     ["Hotel",num(op.diasPensao,2)+" noites × diária × "+e.funcionarios+" funcionários",op.hotel,1],
     ["Aluguel","aluguel × meses",op.aluguel,1]]
    .map(function(r){ return "<tr><td>"+esc(r[0])+'</td><td style="font-size:12px;color:var(--muted)">'+esc(r[1])+'</td><td class="num">'+(r[3]?num(r[2],2):esc(String(r[2])))+
      '</td><td class="num">'+(r[3]&&sv.total?pct(r[2]/sv.total):"—")+"</td></tr>"; }).join("")+
    '<tr class="subtotal-lista"><td colspan="2"><strong>Total de custos operacionais</strong></td><td class="num"><strong>'+num(op.total,2)+'</strong></td><td class="num">'+(sv.total?pct(op.total/sv.total):"—")+"</td></tr>"+
    "</tbody></table></div></div>";

  /* Resultado, como as linhas 2 a 14. */
  var amv=C.assessoriaMateriais.valor;
  var lin=[["Total de serviços",sv.total,null],["Assessoria (N.F. projeto)",sv.nfProjeto,sv.pctAssessoria]].concat([["Impostos do projeto",-sv.totalProjeto,null],
    ["Mão de obra (N.F.)",sv.nfMaoDeObra,sv.pctMaoDeObra],["Impostos da mão de obra",-sv.totalMaoDeObra,null],["Materiais (N.F. revenda)",sv.nfRevenda,sv.pctMateriais],
    ["Impostos da revenda",-sv.totalRevenda,null],["N.F. de entrada de materiais",-sv.entradaMateriais,null],["Custos operacionais",-op.total,null]]);
  h+='<div class="panel"><div class="panel-h"><div><h3>Resultado</h3><p class="sub">Resultado líquido = notas − impostos − entrada de materiais − custos operacionais. Fica em branco enquanto o total de serviços não for digitado, como na planilha.</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Item</th><th class="num">Valor</th><th class="num">% do total de serviços</th></tr></thead><tbody>'+
    lin.map(function(r){ var v=r[1]+0; return "<tr><td>"+esc(r[0])+'</td><td class="num">'+num(v,2)+'</td><td class="num">'+(r[2]!==null?pct(r[2]+0):(sv.total?pct(v/sv.total+0):"—"))+"</td></tr>"; }).join("")+
    '<tr class="subtotal-lista"><td><strong>Resultado líquido</strong></td><td class="num"><strong>'+(C.resultado===null?"—":num(C.resultado,2))+'</strong></td><td class="num"><strong>'+pct(C.margem)+"</strong></td></tr>"+
    "<tr><td>Valor médio por poste</td><td class=\"num\">"+(C.servicoPorPoste===null?"—":num(C.servicoPorPoste,2))+'</td><td class="num">resultado por poste '+(C.resultadoPorPoste===null?"—":num(C.resultadoPorPoste,2))+"</td></tr>"+
    "<tr><td>Valor do contrato (materiais"+(amv?" com assessoria na compra":"")+" + serviços)</td><td class=\"num\">"+num(C.contrato,2)+'</td><td class="num">por poste '+(C.contratoPorPoste===null?"—":num(C.contratoPorPoste,2))+"</td></tr>"+
    "</tbody></table></div></div>";
  return h;
}
/* Curva ABC, custo por estrutura e custo por metro de circuito (homologação parte 02).
   Usam os preços acima; material sem preço entra como zero e fica avisado. */
function painelAnaliseCustos(C){
  var abc=C.abc, E=custosEstruturas(C), M=custoPorMetro(C,E), h="";
  var aberto=S.custosAnalise||{};
  var sec=function(id,tit,sub,corpo){ return '<details class="panel analise"'+(aberto[id]?" open":"")+' data-analise="'+id+'" style="margin-bottom:14px"><summary class="panel-h"><div><h3>'+esc(tit)+
    '</h3><p class="sub">'+sub+"</p></div></summary>"+corpo+"</details>"; };
  // Curva ABC
  var cartao=function(cl,cor){ var r=abc.resumo[cl]; return '<div class="stat '+cor+'"><div class="k">Classe '+cl+'</div><div class="v" style="font-size:20px">'+brl(r.valor)+'</div><div class="f">'+
    r.n+" ite"+(r.n===1?"m":"ns")+" · "+(abc.total?pct(r.valor/abc.total,1):"—")+" do valor</div></div>"; };
  h+=sec("abc","Curva ABC dos materiais","Do maior valor para o menor. A: itens até 80% do valor acumulado; B: até 95%; C: o resto. "+abc.itens.length+" itens com preço e quantidade.",
    '<div class="panel-b"><div class="grid g3">'+cartao("A","line-70")+cartao("B","line-35")+cartao("C","line-10")+"</div></div>"+
    '<div class="tbl-wrap" style="max-height:420px"><table><thead><tr><th class="num">Nº</th><th>Material</th><th class="num">Qtd.</th><th class="num">Preço</th><th class="num">Valor</th><th class="num">% do valor</th><th class="num">% acumulado</th><th>Classe</th></tr></thead><tbody>'+
    (abc.itens.length?abc.itens.map(function(y,i){ return '<tr><td class="num">'+(i+1)+"</td><td>"+esc(y.x.l.descricao)+'</td><td class="num">'+fmtQtd(y.x.qtd)+'</td><td class="num">'+num(y.x.unit,2)+
      '</td><td class="num"><strong>'+num(y.x.total,2)+'</strong></td><td class="num">'+pct(y.pct,2)+'</td><td class="num">'+pct(y.acum,2)+'</td><td><span class="chip abc-'+y.classe+'">'+y.classe+"</span></td></tr>"; }).join("")
      :'<tr><td colspan="8" style="color:var(--muted)">Nenhum material com preço.</td></tr>')+"</tbody></table></div>");
  // Custo por estrutura
  var corpoE=E.grupos.map(function(g){
    return '<tr class="secao-lista"><td colspan="6"><strong>'+esc(g.nome)+'</strong></td><td class="num"><strong>'+brl(g.total)+"</strong></td></tr>"+
      (g.itens.length?g.itens.map(function(x){ return '<tr><td class="mono"><strong>'+esc(x.estrutura)+'</strong></td><td style="font-size:12px">'+esc(x.grupo)+'</td><td class="num">'+num(x.n,0)+
        '</td><td style="font-size:12px;color:var(--muted)">'+esc(x.postes.slice(0,8).join(", "))+(x.postes.length>8?"…":"")+'</td><td class="num">'+num(x.unit,2)+'</td><td>'+(x.semPreco?'<span class="chip warn">'+x.semPreco+" sem preço</span>":"")+
        '</td><td class="num">'+num(x.total,2)+"</td></tr>"; }).join("")
        :'<tr><td colspan="7" style="color:var(--muted);font-size:12px">Nenhuma estrutura deste grupo na obra.</td></tr>'); }).join("");
  h+=sec("estruturas","Custo por estrutura","Materiais da composição de cada estrutura × preço, vezes as vezes que ela aparece nos postes. Primárias, secundárias, equipamentos (trafos, chaves, pára-raios, entradas) e as demais.",
    '<div class="tbl-wrap" style="max-height:520px"><table><thead><tr><th>Estrutura</th><th>Grupo da composição</th><th class="num">Qtd. na obra</th><th>Postes</th><th class="num">Custo por estrutura</th><th></th><th class="num">Total</th></tr></thead><tbody>'+
    corpoE+'<tr class="subtotal-lista"><td colspan="6"><strong>Total das estruturas</strong></td><td class="num"><strong>'+brl(E.total)+"</strong></td></tr></tbody></table></div>");
  // Custo por metro
  var lm=function(x){ return "<tr><td><strong>"+esc(x.circuito)+'</strong></td><td class="num">'+(x.metros?num(x.metros,0)+" m":"—")+'</td><td class="num">'+(x.caboM===null?(x.semPreco?'<span class="chip warn">sem preço</span>':"—"):num(x.caboM,2))+
    '</td><td class="num">'+(x.estrM===null?"—":num(x.estrM,2))+'</td><td class="num"><strong>'+(x.totalM===null?"—":num(x.totalM,2))+"</strong></td></tr>"; };
  h+=sec("metro","Custo por metro de circuito","(Cabo com a sobra + estruturas do circuito) ÷ metros. Primário com "+num(M.folgaPrim*100,0)+"% de sobra nas 3 fases; secundário com "+num(M.folgaSec*100,0)+
    "% e as estruturas secundárias divididas pelos "+num(M.metrosSec,0)+" m de rede secundária. As quatro bitolas aparecem mesmo sem uso na obra, para comparar. Só materiais, sem mão de obra.",
    '<div class="tbl-wrap"><table><thead><tr><th>Circuito</th><th class="num">Metros na obra</th><th class="num">Cabo (R$/m)</th><th class="num">Estruturas (R$/m)</th><th class="num">Total (R$/m)</th></tr></thead><tbody>'+
    lm(M.primario)+M.secundario.map(lm).join("")+"</tbody></table></div>");
  return h;
}
/* Grava um valor de custos na obra pelo caminho (servicos.total, impostos.projeto.0.aliquota…).
   As listas de impostos são copiadas do padrão na primeira mudança. */
function gravarCusto(o,caminho,valor){
  o.custos=o.custos||{};
  var partes=caminho.split("."), alvo=o.custos;
  if(partes[0]==="impostos"){
    alvo.impostos=alvo.impostos||{};
    var lista=partes[1];
    if(["projeto","maoDeObra","revenda"].indexOf(lista)>=0&&!alvo.impostos[lista])
      alvo.impostos[lista]=impostosDaNota({},lista).map(function(x){ return {imposto:x.imposto,aliquota:x.aliquota}; });
  }
  for(var i=0;i<partes.length-1;i++){ var k=partes[i]; if(alvo[k]===undefined||alvo[k]===null) alvo[k]=/^\d+$/.test(partes[i+1])?[]:{}; alvo=alvo[k]; }
  var ult=partes[partes.length-1];
  if(valor===null) delete alvo[ult]; else alvo[ult]=valor;
}
function ligarCustos(){
  var o=S.rascunho; if(!o) return;
  document.querySelectorAll("[data-cu]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var v=inp.value===""||isNaN(Number(inp.value))?null:Number(inp.value);
      if(v!==null&&inp.getAttribute("data-pct")) v=Number((v/100).toPrecision(12));
      gravarCusto(o,inp.getAttribute("data-cu"),v); render(); }); });
  document.querySelectorAll("[data-cu-txt]").forEach(function(inp){
    inp.addEventListener("change",function(){ gravarCusto(o,inp.getAttribute("data-cu-txt"),inp.value); render(); }); });
  document.querySelectorAll("[data-cu-sel]").forEach(function(sel){
    sel.addEventListener("change",function(){ gravarCusto(o,sel.getAttribute("data-cu-sel"),sel.value||null); render(); }); });
  document.querySelectorAll("[data-cu-grupo]").forEach(function(cb){
    cb.addEventListener("change",function(){
      o.custos=o.custos||{}; var l=(o.custos.gruposExcluidos||[]).slice(), g=cb.getAttribute("data-cu-grupo");
      l=l.filter(function(x){ return x!==g; }); if(!cb.checked) l.push(g);
      if(l.length) o.custos.gruposExcluidos=l; else delete o.custos.gruposExcluidos;
      render(); }); });
  var garante=function(ch){ o.custos=o.custos||{}; o.custos.impostos=o.custos.impostos||{};
    if(!o.custos.impostos[ch]) o.custos.impostos[ch]=impostosDaNota({},ch).map(function(x){ return {imposto:x.imposto,aliquota:x.aliquota}; });
    return o.custos.impostos[ch]; };
  document.querySelectorAll("[data-cu-add]").forEach(function(b){
    b.addEventListener("click",function(){ garante(b.getAttribute("data-cu-add")).push({imposto:"",aliquota:0}); render(); }); });
  document.querySelectorAll("[data-cu-del]").forEach(function(b){
    b.addEventListener("click",function(){ var p=b.getAttribute("data-cu-del").split("|"); garante(p[0]).splice(Number(p[1]),1); render(); }); });
  document.querySelectorAll("[data-preco]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var m=inp.getAttribute("data-preco"); o.custos=o.custos||{}; o.custos.precos=o.custos.precos||{};
      if(inp.value===""||isNaN(Number(inp.value))||Number(inp.value)<0) delete o.custos.precos[m]; else o.custos.precos[m]=Number(inp.value);
      if(!Object.keys(o.custos.precos).length) delete o.custos.precos;
      renderMantendoFoco(); }); });
  var bpa2=document.getElementById("btnPrecosAuto");
  if(bpa2) bpa2.addEventListener("click",function(){
    // Tira as cotações por grupo (formato antigo); os preços digitados nesta obra continuam.
    if(o.custos){ delete o.custos.cotacoes; delete o.custos.gruposExcluidos; }
    toast("Obra passou para os preços automáticos do cadastro. Confira e salve."); render(); });
  document.querySelectorAll("[data-analise]").forEach(function(d){
    d.addEventListener("toggle",function(){ S.custosAnalise=S.custosAnalise||{}; S.custosAnalise[d.getAttribute("data-analise")]=d.open; }); });
  document.querySelectorAll("[data-cot]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var p=inp.getAttribute("data-cot").split("|"), it=items("lista_modelo")[Number(p[0])], g=gruposCotacao()[Number(p[1])];
      if(!it||!g) return;
      o.custos=o.custos||{}; o.custos.cotacoes=o.custos.cotacoes||{};
      var c=o.custos.cotacoes[it.material]=o.custos.cotacoes[it.material]||{};
      if(inp.value===""||isNaN(Number(inp.value))||Number(inp.value)<=0) delete c[g]; else c[g]=Number(inp.value);
      if(!Object.keys(c).length) delete o.custos.cotacoes[it.material];
      render(); }); });
}

/* ==========================================================================
   TAGs DO PROJETO (aba TAGs PROJETO e colunas ER a EY do esforço)

   Por poste: número, TAG do transformador, TAG do poste, TAG da IP,
   faseamento, esforço mecânico, queda de tensão no fim do circuito e número
   de ligações. As opções K2, L2, M2 e N2 da aba ficam na obra (o.tags).
   O quadro de interligação junta os transformadores pelo nº da interligação.
   ========================================================================== */
var TAGS_IP={separado:"TAG IP faseam.",junto:"TAG IP & faseam.",nao:"Não exibir"};
var TAGS_EM={separado:"E.M. Q.T. LIG.",junto:"E.M.&Q.T.&LIG.",nao:"Não exibir"};
var TAGS_EXIBIR=["E.M. Q.T. LIG.","E.M.","E.M. Q.T.","E.M. LIG."];
function tagsConfig(o){
  var t=(o&&o.tags)||{};
  return {ip:t.ip||"separado", em:t.em||"separado", exibir:TAGS_EXIBIR.indexOf(t.exibir)>=0?t.exibir:"E.M. Q.T. LIG.",
          carga:t.carga===undefined?true:!!t.carga};
}
function numeroTrafo(tr,i){ var n=String((tr&&tr.id)||"").replace(/^\D+/,""); return n||String(i+1); }
/* Número escrito como o Excel em português concatena: vírgula decimal. */
function numTag(v){ var n=Number(Number(v).toPrecision(15)); return String(n).replace(".",","); }
function calcularTags(obra,L){
  L=L||calcularLista(obra);
  var cfg=tagsConfig(obra), info=L.info||{}, par=parLista(), ctx=contextoCalculo(obra);
  var suf=Number(info.classe)===15?"-1":(Number(info.classe)===25?"-2":"");
  var avisos=[];

  // Transformadores: circuito, totais e nº da interligação.
  var trafos=(obra.trafos||[]).map(function(tr,i){
    var c=calcularCircuito(obra,tr.id);
    return {id:tr.id, idx:i, n:numeroTrafo(tr,i), ponto:String(tr.ponto||""), pot:Number(tr.potencia)||0,
            interligacao:Number(tr.interligacao)>0?Number(tr.interligacao):1, circ:c, tot:c.totais, temQueda:c.trechos.length>0};
  });
  var trafoNoPonto={}; trafos.forEach(function(t){ if(t.ponto) trafoNoPonto[t.ponto]=t; });

  // Queda no fim de cada circuito (colunas DO e DP da queda de tensão): o último trecho de cada ramo.
  var qtFim={}, fins=[];
  trafos.forEach(function(t){
    var saem={}; t.circ.trechos.forEach(function(g){ saem[String(g.de)]=1; });
    t.circ.trechos.forEach(function(g){
      if(saem[String(g.para)]||g.motivo==="laço") return;
      if(g.quedaAcumulada===null||g.quedaAcumulada===undefined||!Number(g.quedaAcumulada)) return;
      (qtFim[String(g.para)]=qtFim[String(g.para)]||[]).push(g.quedaAcumulada);
      fins.push({trafo:t.n, poste:String(g.para), qt:g.quedaAcumulada, designacao:g.designacao});
    });
  });

  var exQT=cfg.exibir==="E.M. Q.T."||cfg.exibir==="E.M. Q.T. LIG.";
  var exLIG=cfg.exibir==="E.M. LIG."||cfg.exibir==="E.M. Q.T. LIG.";
  var prevIP="", prevFase="";
  var linhas=L.postes.map(function(P){
    var r=P.r, id=String(P.id), eq=String(P.equipamento||""), temAltura=!!r.altura;
    var x={id:id, numero:"", trafo:"", poste:"", ip:"", fase:"", em:"", qt:"", lig:"", V:Number(r.R)||0};
    x.numero=temAltura&&r.nome?id:"";

    // TAGTrafo (ES).
    if(temAltura&&ehPotenciaTrafo(eq)){
      var t=trafoNoPonto[id], potTxt=eq.replace(/^CE/,"");
      if(!t||!t.temQueda){ x.trafo="FAZER CÁLCULO QT"; avisos.push("Poste "+id+": transformador sem cálculo de queda de tensão (TAG \"FAZER CÁLCULO QT\")."); }
      else {
        var elo=eloDoTrafo(potenciaDoEquip(eq),info.tensao);
        if(!elo){ x.trafo=""; avisos.push("Poste "+id+": transformador de "+potTxt+" kVA sem elo na tabela; a TAG do transformador fica em branco."); }
        else {
          x.trafo="TR-"+t.n+"; "+potTxt+"kVA; ELO "+elo;
          if(cfg.carga){
            if(t.tot.consT1) x.trafo+=" [Cons.TP1="+numTag(t.tot.consT1)+"]";
            if(t.tot.consT2) x.trafo+=" [Cons.TP2="+numTag(t.tot.consT2)+"]";
            if(t.tot.cargaEspecial) x.trafo+=" [Carga Esp="+numTag(t.tot.cargaEspecial)+"kVA]";
          }
        }
      }
    }

    // TAGPoste (ET).
    if(temAltura){
      var Y=String(r.estruturaSec||"");
      if(!Y){ x.poste="DIGITE A ESTRUTURA SECUNDÁRIA"; avisos.push("Poste "+id+": sem estrutura secundária (TAG do poste pede a estrutura)."); }
      else {
        var s="";
        if(r.nome) s+=r.nome+"; ";
        if(r.estruturaPrim) s+=r.estruturaPrim+suf+(/BF$/.test(eq)?" [ELO "+(P.elo||"")+"K]":"")+"; ";
        s+=(/[012C]$/.test(Y)?Y.slice(0,-2):Y)+"; ";
        if(P.eng) s+=String(P.eng).slice(0,2);
        x.poste=s;
      }
    }

    // TAGIP (EU) e faseamento (EV).
    var lum=P.lum||"";
    if(cfg.ip!=="nao"&&lum&&temAltura){
      if(cfg.ip==="junto"){
        var f=(!prevIP||/bc$/.test(prevIP))?"ab":(/ab$/.test(prevIP)?"ac":(/ac$/.test(prevIP)?"bc":"ab"));
        x.ip=lum+" "+f;
      } else x.ip=lum;
    }
    if(cfg.ip==="separado"&&lum){
      x.fase=!prevFase?"ab":({ab:"bc",bc:"ac",ac:"ab"}[prevFase]||"ab");
    }
    prevIP=x.ip; prevFase=x.fase;

    // Esforço, queda e ligações (EW, EX, EY).
    var V=Number(r.R)||0, em=V?"["+arredExcel(V,0)+"kgf]":"";
    var qts=qtFim[id]||[], qt=qts.length?qts.map(function(q){ return "[QT="+numTag(q)+"%]"; }).join(" "):"";
    var semCj=P.ramal===0&&P.ligacoes>par.lig2;
    var lig=(!semCj&&P.ligacoes)?"["+numTag(P.ligacoes)+" lig.]":"";
    if(cfg.em==="separado"){
      x.em=em;
      if(x.numero&&exQT) x.qt=qt;
      if(x.numero&&exLIG) x.lig=lig;
    } else if(cfg.em==="junto"){
      x.em=(em?em+" ":"")+(x.numero&&exQT&&qt?qt+" ":"")+(x.numero&&exLIG?lig:"");
    }
    return x;
  });

  // Quadro de interligação (colunas P e Q da aba).
  var inter={};
  trafos.forEach(function(t){
    var q=inter[t.interligacao]=inter[t.interligacao]||{n:t.interligacao, trafos:[], cons1:0, cons2:0, carga:0};
    q.trafos.push(t); q.cons1+=Number(t.tot.consT1)||0; q.cons2+=Number(t.tot.consT2)||0; q.carga+=t.pot;
  });
  var lig1=obra.ligacaoT1?nomeLigacao(obra.ligacaoT1).toLowerCase():"", lig2=obra.ligacaoT2?nomeLigacao(obra.ligacaoT2).toLowerCase():"";
  var quadros=Object.keys(inter).map(Number).sort(function(a,b){ return a-b; }).map(function(k){
    var q=inter[k], l=["À CARGO DA CONCESSIONÁRIA - PONTO DE INTERLIGAÇÃO "+k, "a) Consumo:"];
    if(q.cons1&&ctx.kwh1) l.push("Tipo 1: "+numTag(ctx.kwh1)+"kWh");
    if(q.cons2&&ctx.kwh2) l.push("Tipo 2: "+numTag(ctx.kwh2)+"kWh");
    l.push("b) Ligação:");
    if(q.cons1&&ctx.kwh1) l.push("Tipo 1: "+lig1);
    if(q.cons2&&ctx.kwh2) l.push("Tipo 2: "+lig2);
    l.push("c) Total de Consumidores:");
    if(q.cons1) l.push("Tipo 1: "+numTag(q.cons1));
    if(q.cons2) l.push("Tipo 2: "+numTag(q.cons2));
    if(q.carga){
      l.push("d) Total de Carga Instalada: "+num(q.carga,1)+"kVA");
      l.push(q.trafos.map(function(t){ return "TR"+t.n+" "+numTag(t.pot)+"kVA"; }).join("; "));
    }
    return {n:k, trafos:q.trafos.map(function(t){ return t.n; }), cons1:q.cons1, cons2:q.cons2, carga:q.carga, linhas:l};
  });
  return {cfg:cfg, linhas:linhas, quadros:quadros, fins:fins, trafos:trafos, avisos:avisos};
}
/* Texto como a coluna C da aba: 8 linhas por poste, na ordem dos TAGs. */
function textoTags(T){
  var out=[];
  T.linhas.forEach(function(x){ if(!x.numero) return; out.push(x.numero,x.trafo,x.poste,x.ip,x.fase,x.em,x.qt,x.lig); });
  return out.join("\n");
}
function viewTags(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"TAGs de cada poste para o desenho (transformador, poste, IP, faseamento, esforço, queda e ligações) e o quadro do ponto de interligação, como a aba TAGs PROJETO da planilha.");
  if(!(o.trechos||[]).length)
    return h+'<div class="panel"><div class="empty"><h4>Nenhum vão lançado</h4><p>Os TAGs saem do esforço mecânico e da lista de materiais.</p></div></div>';
  var T=calcularTags(o), cfg=T.cfg, ed=podeEditarObra(), dis=ed?"":" disabled";
  var opc=function(mapa,atual){ return Object.keys(mapa).map(function(k){ return '<option value="'+k+'"'+(k===atual?" selected":"")+">"+esc(mapa[k])+"</option>"; }).join(""); };
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Forma de exibição</h3><p class="sub">Células K2, L2, M2 e N2 da aba TAGs PROJETO.</p></div>'+
    '<div style="display:flex;gap:8px"><button class="btn ghost sm" id="btnCopiarTags">Copiar TAGs</button></div></div>'+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c2"><label>TAG da IP e faseamento</label><select data-tg="ip"'+dis+">"+opc(TAGS_IP,cfg.ip)+"</select></div>"+
    '<div class="fld c2"><label>Forma dos TAGs de E.M., Q.T. e LIG.</label><select data-tg="em"'+dis+">"+opc(TAGS_EM,cfg.em)+"</select></div>"+
    '<div class="fld c2"><label>TAGs exibidos</label><select data-tg="exibir"'+dis+">"+TAGS_EXIBIR.map(function(k){ return '<option'+(k===cfg.exibir?" selected":"")+">"+esc(k)+"</option>"; }).join("")+"</select></div>"+
    '<div class="fld c2"><label>TAG do transformador</label><select data-tg="carga"'+dis+'><option value="1"'+(cfg.carga?" selected":"")+'>Com dados de carga</option><option value="0"'+(cfg.carga?"":" selected")+">Sem dados de carga</option></select></div>"+
    "</div></div></div>";
  if(T.avisos.length)
    h+='<div class="consist warn"><div><strong>'+T.avisos.length+" aviso"+(T.avisos.length===1?"":"s")+'</strong><div class="note">'+esc(T.avisos.slice(0,6).join(" "))+(T.avisos.length>6?"…":"")+"</div></div></div>";
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>TAGs por poste</h3><p class="sub">Colunas ER a EY do esforço mecânico. A queda entra no poste onde termina cada circuito.</p></div></div>'+
    '<div class="tbl-wrap" style="max-height:640px"><table class="tags"><thead><tr><th>Poste</th><th>TAG do transformador</th><th>TAG do poste</th><th>TAG da IP</th><th>Faseam.</th><th>E.M.</th><th>Q.T.</th><th>Lig.</th></tr></thead><tbody>'+
    T.linhas.map(function(x){
      var d=function(v,cl){ return '<td class="mono'+(cl?" "+cl:"")+'" style="font-size:12.5px">'+(v?esc(v):'<span style="color:var(--muted)">—</span>')+"</td>"; };
      return "<tr><td><strong>"+esc(x.id)+"</strong></td>"+d(x.trafo,/FAZER/.test(x.trafo)?"bad":"")+d(x.poste,/DIGITE/.test(x.poste)?"bad":"")+d(x.ip)+d(x.fase)+d(x.em)+d(x.qt)+d(x.lig)+"</tr>"; }).join("")+
    "</tbody></table></div></div>";

  // Interligação.
  h+='<div class="grid g2" style="gap:14px;margin-bottom:14px"><div class="panel"><div class="panel-h"><div><h3>Nº da interligação de cada transformador</h3>'+
    '<p class="sub">Transformadores com o mesmo número entram no mesmo quadro (coluna I dos vãos na planilha).</p></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Transformador</th><th>Ponto</th><th class="num">Potência</th><th class="num">Consumidores</th><th class="num">Interligação</th></tr></thead><tbody>'+
    T.trafos.map(function(t){ return "<tr><td>TR-"+esc(t.n)+'</td><td>'+esc(t.ponto)+'</td><td class="num">'+num(t.pot,1)+' kVA</td><td class="num">'+num((t.tot.consT1||0)+(t.tot.consT2||0),0)+
      '</td><td class="num"><input type="number" min="1" step="1" data-tg-int="'+t.idx+'" value="'+t.interligacao+'"'+dis+' style="width:70px;text-align:right"></td></tr>'; }).join("")+
    "</tbody></table></div></div>"+
    '<div class="panel"><div class="panel-h"><div><h3>Quadro do ponto de interligação</h3><p class="sub">Consumo e ligação da folha de dados (Anexo 1), consumidores e carga instalada por interligação.</p></div></div><div class="panel-b">'+
    (T.quadros.length?T.quadros.map(function(q){ return '<div class="quadro-int">'+q.linhas.map(function(l,i){ return i===0?"<strong>"+esc(l)+"</strong>":(/^[a-d]\)/.test(l)?'<div style="margin-top:6px">'+esc(l)+"</div>":'<div style="padding-left:14px">'+esc(l)+"</div>"); }).join("")+"</div>"; }).join('<hr style="border:0;border-top:1px solid var(--line);margin:12px 0">')
      :'<p class="note">Nenhum transformador na obra.</p>')+
    "</div></div></div>";
  return h;
}
function ligarTags(){
  var o=S.rascunho; if(!o) return;
  document.querySelectorAll("[data-tg]").forEach(function(sel){
    sel.addEventListener("change",function(){
      var k=sel.getAttribute("data-tg"); o.tags=o.tags||{};
      o.tags[k]=k==="carga"?sel.value==="1":sel.value; render(); }); });
  document.querySelectorAll("[data-tg-int]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var t=(o.trafos||[])[Number(inp.getAttribute("data-tg-int"))]; if(!t) return;
      var v=Math.round(Number(inp.value)); if(v>1) t.interligacao=v; else delete t.interligacao; render(); }); });
  var b=document.getElementById("btnCopiarTags");
  if(b) b.addEventListener("click",function(){
    var txt=textoTags(calcularTags(o));
    var ok=function(){ toast("TAGs copiados (8 linhas por poste)"); };
    if(navigator.clipboard&&navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(ok,function(){ toast("Não foi possível copiar"); });
    else toast("Não foi possível copiar");
  });
}

/* ==========================================================================
   DOCUMENTOS (memorial, termos, cartas, laudos e planilhas de custos)

   Os modelos ficam no cadastro "documentos" (texto das abas MEMORIAL
   DESCRITIVO TÉCNICO, TERMOS DE RESPONSABILIDADE e ANEXOS - CARTAS - LAUDOS).
   {campo} recebe o dado da obra; {?condição}…{/?} só entra quando a condição
   vale; {!condição}…{/!} quando não vale. Tabelas e assinaturas saem das
   contas da obra. Por obra ficam só os ajustes: texto editado de um bloco,
   observações e as medições dos laudos (o.docs).
   ========================================================================== */
/* ART (CREA), RRT (CAU) ou TRT (CFT): o escolhido na folha ou o do conselho. */
function docRespPadrao(o){ var c=(o&&(o.conselhoRT||o.conselhoEmp))||"CREA"; return c==="CFT"?"TRT":(c==="CAU"?"RRT":"ART"); }
function docResp(o){ return (o&&o.tipoResp)||docRespPadrao(o); }
var MESES_EXT=["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
function dataBR(v){ if(!v) return ""; var m=String(v).match(/^(\d{4})-(\d{2})-(\d{2})/); return m?m[3]+"/"+m[2]+"/"+m[1]:String(v); }
function dataExtenso(d){ d=d||new Date(); return ("0"+d.getDate()).slice(-2)+" de "+MESES_EXT[d.getMonth()]+" de "+d.getFullYear(); }
function nomeMunicipio(v){ return String(v||"").replace(/ \/ [A-Z]{2}$/,""); }
/* Modelo do Anexo 3 da GED 15132 (memorial de iluminação pública, homologação 11/12).
   Obra reaberta ou concluída usa os modelos da data em que foi concluída, que não têm
   este documento; então ele entra também por aqui quando não vier do banco (16/12). */
var MODELO_ANEXO3_IP={"id": "anexo3_ip", "titulo": "Anexo 3 (GED 15132) - Memorial descritivo de iluminação pública", "grupo": "Cartas", "aba": "ANEXO 3 DA GED 15132", "blocos": [{"t": "logoTitulo", "x": "PREFEITURA MUNICIPAL DE {municipioMaiusc}"}, {"t": "titulo", "x": "ANEXO 3: Memorial Descritivo"}, {"t": "data", "x": "{cidadeEmp}, {hoje}."}, {"t": "linhas", "x": ["SOLICITAÇÃO: ILUMINAÇÃO INTERNA {tipoEmpMaiusc}", "Local: {enderecoObra}.", "{empreendimento}"]}, {"t": "h2", "x": "Empresa responsável pelo projeto e pela execução"}, {"t": "linhas", "x": ["Nome: {empreiteira}", "CNPJ: {cnpjEmp}", "Registro {rotConselhoEmp}: {registroEmp}", "Telefone: {telEmp}", "E-mail: {emailEmp}"]}, {"t": "h2", "x": "Responsável Técnico Projeto e Execução:"}, {"t": "linhas", "x": ["{respTecnico}", "{rotArt}: {art}", "{rotConselhoRT}: {registroRT}", "Telefone: {telEmp}", "E-mail: {emailEmp}"]}, {"t": "h2", "x": "Anexos que acompanham esse memorial"}, {"t": "linhas", "x": ["1) Documento de responsabilidade técnica do projeto", "2) Documento de responsabilidade técnica da execução"]}, {"t": "p", "x": "Em cumprimento à Resolução 1000 da ANEEL, de 07/12/2021, segue o Memorial Descritivo, para a solicitação informada acima, referente as instalações dos pontos de iluminação pública."}, {"t": "h", "x": "1. Objetivo"}, {"t": "p", "x": "Requer a atualização do cadastro de iluminação pública, na base georreferenciada da distribuidora, conforme Tabela 1, que não incidiu em obra na rede secundaria da distribuidora, sem medição da distribuidora, conforme item 6.4 da Norma Tecnica 15132, decorrente de aumento de carga proveniente de mudança de tecnologia de luz."}, {"t": "h2", "x": "Tabela 1 (***) – Detalhe do Projeto a Ser Realizado"}, {"t": "tabela", "fonte": "lumIP"}, {"t": "linhas", "x": ["LED = Light Emitting Diode (diodo emissor de luz)", "*** Esta Tabela 1 tem caráter demonstrativo, para um projeto de instalação."]}, {"t": "h", "x": "2. Disposições Gerais"}, {"t": "h2", "x": "2.1. Fornecimento de Energia Elétrica"}, {"t": "p", "x": "O ponto de IP deverá ser alimentado pela rede elétrica de distribuição da distribuidora local {concessionariaMaiusc}, na tensão secundária de {tensaoSec} V.", "recuo": true}, {"t": "h2", "x": "2.2. Ponto de Entrega"}, {"t": "p", "x": "O ponto de entrega é nas conexões da rede elétrica da distribuidora com as instalações elétricas de iluminação pública.", "recuo": true}, {"t": "h", "x": "3. Procedimentos Técnicos"}, {"t": "p", "x": "O projeto /execução dos serviços a serem realizados na rede elétrica de distribuição, bem como todo material a ser utilizado, atendem a Norma Técnica (NT) 15132 - Fornecimento de Energia Elétrica para a Instalação de Conjuntos de Iluminação Pública e a Orientação Técnica (OT) 15384 - Diretrizes de segurança e saúde do trabalho para aproximação ou intervenção nas redes das distribuidoras e as leis vigentes."}, {"t": "h2", "x": "Notas:"}, {"t": "linhas", "x": ["1) No caso de instalação/substituição com luminárias LED, se o poder público municipal ou distrital, por questão de exigência contratual de garantia de determinados fabricantes de tecnologia de luz, decidir em realizar aterramento das tecnologias, fica ciente de que o aterramento tem que ser independente, ou seja, não pode ser conectado no neutro da distribuidora eis que este é um condutor da rede de distribuição secundária e por ele passa corrente de carga.", "2) No caso de circuito exclusivo, indicar onde será a conexão com a rede secundária da distribuidora."]}, {"t": "h", "x": "4. Documentos Complementares"}, {"t": "p", "x": "No caso de tecnologia de luz LED, deve ser apresentado, juntamente com este memorial descritivo das intervenções realizadas, relatório realizado em laboratório acreditado pelo INMETRO com os ensaios e informações a seguir listados, com os valores dos resultados medidos."}, {"t": "tabela", "fonte": "docsIP"}, {"t": "assinatura", "quem": ["prefeitura", "projetista"]}]};
function modelosDocumentos(){
  var ms=items("documentos").map(migrarModeloDoc);
  if(ms.length&&!ms.some(function(m){ return m.id==="anexo3_ip"; })){
    var i=-1; ms.forEach(function(m,k){ if(m.id==="anexo3") i=k; });
    ms.splice(i>=0?i+1:ms.length,0,JSON.parse(JSON.stringify(MODELO_ANEXO3_IP)));
  }
  return ms;
}
/* Homologação parte 02 (memorial): endereço com rua e complemento, proteção só
   com os transformadores projetados e as bases fusíveis do esforço, texto do
   termo de IP quando não há ofício, demanda só das luminárias projetadas,
   normas num parágrafo, sem 6.2, e assinatura do RT e do empreendedor no fim.
   A troca é feita bloco a bloco, no mesmo lugar, porque o texto ajustado em
   cada obra fica guardado pela posição do bloco; bloco retirado vira "vazio".
   Só muda o que ainda está igual ao modelo original, então vale tanto para o
   modelo do banco quanto para um já salvo depois desta versão. */
var TXT_IP_SEM_OFICIO_ANTIGO="Informamos que a Prefeitura se comprometeu a emitir o ofício assumindo os custos de consumo e manutenção das luminárias, após o término da construção da rede de iluminação, mediante inspeção da obra executada. Este documento será enviado à CPFL no momento da assinatura do contrato de incorporação .";
var TXT_IP_SEM_OFICIO="Segue em anexo o Termo de Compromisso de Pagamento de Manutenção e Consumo de Iluminação Pública, assinado pelo empreendedor.";
var TXT_NORMAS="O projeto foi elaborado em conformidade com as normas vigentes para redes de distribuição aérea, disponíveis no site da {siteNormas}.";
/* Carta de viabilidade (Anexo 1) refeita no modelo que o João mandou (PEDIDO DE VIABILIDADE.docx). */
var MODELO_ANEXO1_V2=[
  {t:"timbre"},
  {t:"data",x:"{cidadeCarta}, {hoje}."},
  {t:"linhas",x:["Anexo 1","Solicitação de viabilidade para ligação de {tipoEmp}"]},
  {t:"linhas",x:["À {concessionaria}"]},
  {t:"linhas",x:["Assunto:","Viabilidade para ligação do {tipoEmp}."]},
  {t:"p",x:"Venho através desta solicitar a V. Sa. a viabilização do fornecimento de energia elétrica do “{empreendimento}”, localizado {localCarta}, bem como {?variosPontos}os pontos de interligação{/?}{!variosPontos}o ponto de interligação{/!} na rede primária."},
  {t:"p",x:"Por oportuno informamos as características do empreendimento{?caracteristicasEmp} {caracteristicasEmp}{/?}, com um total de {lotesCarta} lotes."},
  {t:"tabela",fonte:"pontosCarta"},
  {t:"p",x:"Segue em anexo uma planta do projeto do {tipoEmp} a ser eletrificado, incluindo um detalhe para localização elétrica{?cartaLocalizacoes}, com as localizações elétricas: {cartaLocalizacoes}{/?}."},
  {t:"p",x:"Sem mais para o momento,"},
  {t:"assinatura",quem:["empreiteiraRt"]},
  {t:"assinatura",quem:["deAcordo"],rot:"de acordo:"}];
var LINHAS_TOTAL_DEMANDA=["Para o cálculo de demanda foi considerado fator de potência igual a 1, logo:",
  "Dem = (num.lotes X dem.diversif. + num.lum X pot.lum) / 1 = {demandaTotal}kVA."];
var LINHA_TOTAL_DEMANDA_RE=/^\s*(Dem\s*=\s*\(\s*num\.\s*lotes|Para o cálculo de demanda foi considerado fator de potência igual a 1, logo:\s*$)/i;
function migrarModeloDoc(m){
  // Memorial sem o total da demanda (homologação 11/12), também na versão de obra reaberta ou concluída.
  if(m&&m.id==="memorial"&&Array.isArray(m.blocos)&&m.blocos.some(function(b){ return b.t==="linhas"&&Array.isArray(b.x)&&b.x.some(function(l){ return LINHAS_TOTAL_DEMANDA.indexOf(String(l).trim())>=0; }); }))
    m=Object.assign({},m,{blocos:m.blocos.map(function(b){ return b.t==="linhas"&&Array.isArray(b.x)?Object.assign({},b,{x:b.x.filter(function(l){ return LINHAS_TOTAL_DEMANDA.indexOf(String(l).trim())<0; })}):b; })});
  if(m&&m.id==="anexo1"&&Array.isArray(m.blocos)&&!(Number(m.versaoGPO)>=2))
    return Object.assign({},m,{titulo:"Anexo 1 - Solicitação de viabilidade",blocos:JSON.parse(JSON.stringify(MODELO_ANEXO1_V2)),versaoGPO:2,chaveTextos:"anexo1v2"});
  if(!m||m.id!=="memorial"||!Array.isArray(m.blocos)||Number(m.versaoGPO)>=2) return m;
  var b=JSON.parse(JSON.stringify(m.blocos)), acha=function(t,x){ var r=-1; b.forEach(function(y,i){ if(r<0&&y.t===t&&String(y.x||"").trim()===x) r=i; }); return r; };
  b.forEach(function(x){
    if(x.t==="linhas"&&Array.isArray(x.x)) x.x=x.x.map(function(l){
      if(l==="1.2 - LOCAL: Bairro {bairroObra}, {municipio} - {uf}") return "1.2 - LOCAL: {ruaObra}{?complementoObra}, {complementoObra}{/?}, Bairro {bairroObra}, {municipio} - {uf}";
      if(/^Demanda para luminária LED 80W = 0,080kVA, 100W/.test(l)) return "{?demandaLum}Demanda para luminária {demandaLum}{/?}";
      return l; });
    if(x.t==="tabela"&&x.fonte==="elos") x.fonte="protecao";
    if(x.t==="p"&&typeof x.x==="string"&&x.x.indexOf(TXT_IP_SEM_OFICIO_ANTIGO)>=0) x.x=x.x.replace(TXT_IP_SEM_OFICIO_ANTIGO,TXT_IP_SEM_OFICIO);
  });
  var i61=acha("h2","6.1 - NORMAS TÉCNICAS:"), i62=acha("h2","6.2 - PADRÕES DE INSTALAÇÃO:");
  if(i61>=0){ b[i61]={t:"p",x:TXT_NORMAS}; if(b[i61+1]&&b[i61+1].t==="linhas") b[i61+1]={t:"vazio"}; }
  if(i62>=0){ b[i62]={t:"vazio"}; if(b[i62+1]&&b[i62+1].t==="linhas") b[i62+1]={t:"vazio"}; }
  var iA=-1; b.forEach(function(x,i){ if(x.t==="assinatura"&&JSON.stringify(x.quem)==='["rt"]') iA=i; });
  if(iA>=0){ b[iA]={t:"vazio"}; b.push({t:"assinatura",quem:["rt","empreendedor"]}); }
  return Object.assign({},m,{blocos:b,versaoGPO:2});
}
/* Endereço completo da obra: rua, complemento, bairro, município e UF. */
function enderecoObra(o){
  var mi=municipioInfo(o.municipio);
  return [String(o.ruaObra||"").trim(),String(o.complementoObra||"").trim(),o.bairroObra?"Bairro "+o.bairroObra:"",
    [nomeMunicipio(o.municipio),o.uf||(mi&&mi.uf)].filter(Boolean).join(" - ")].filter(Boolean).join(", ");
}
/* Demanda das luminárias que a obra usa ("LED 80W = 0,080kVA"), pelo cadastro de luminárias. */
function demandaLuminariasObra(o){
  var n1=0, n2=0; (o.pontos||[]).forEach(function(p){ n1+=Number(p.lumT1)||0; n2+=Number(p.lumT2)||0; });
  var catLum={}; items("luminarias").forEach(function(x){ catLum[x.modelo]=x; });
  var txt=function(mod){ var x=catLum[mod], c=x?Number(x.consumo):0; if(!(c>0)) return null;
    return ((x.tipo||mod)+" "+Math.round(c*1000)+"W").trim()+" = "+num(c,3)+"kVA"; };
  var l=[]; [[n1,o.luminaria],[n2,o.luminaria2]].forEach(function(p){ if(!p[0]||!p[1]) return; var t=txt(p[1]); if(t&&l.indexOf(t)<0) l.push(t); });
  return l.join(", ");
}
function siteNormas(conc){ var c=String(conc||"").trim(); return /cpfl/i.test(c)?"CPFL Energia":c; }
/* Carta de viabilidade (Anexo 1) no modelo do João: um bloco por ponto de interligação, com
   os lotes de cada tipo (consumo, quantidade e ligação) e as outras informações, e os lotes
   atendidos pela rede existente. Sem lotes por ponto na folha, todos ficam no ponto 01. */
function pontosCarta(o){
  var num0=function(v){ return temValor(v)?Math.max(0,Number(v)||0):null; };
  var linhasObs=function(v){ return String(v||"").split(/\r?\n/).map(function(x){ return x.trim().replace(/^[-•·]\s*/,""); }).filter(Boolean); };
  var algumNum=[1,2,3].some(function(i){ return temValor(o["cartaP"+i+"T1"])||temValor(o["cartaP"+i+"T2"]); });
  var pts=[];
  [1,2,3].forEach(function(i){
    var poste=String(o["pontoInterligacao"+i]||"").trim(), obs=linhasObs(o["cartaP"+i+"Obs"]);
    var t1=num0(o["cartaP"+i+"T1"]), t2=num0(o["cartaP"+i+"T2"]);
    if(i===1&&!algumNum){ t1=Number(o.qtdT1)||0; t2=Number(o.qtdT2)||0; }
    if(i>1&&!poste&&!obs.length&&!t1&&!t2) return;
    pts.push({n:i, poste:poste, t1:t1||0, t2:t2||0, lotes:(t1||0)+(t2||0), obs:obs});
  });
  var r1=num0(o.cartaRedeT1)||0, r2=num0(o.cartaRedeT2)||0, rt=String(o.cartaRedeTexto||"").trim();
  var rede=(r1||r2||rt)?{t1:r1,t2:r2,lotes:r1+r2,texto:rt}:null;
  return {pontos:pts, rede:rede, lotes:pts.reduce(function(s,p){ return s+p.lotes; },0)+(rede?rede.lotes:0)};
}
function tabelaPontosCarta(D){
  var o=D.o, c=D.campos, P=pontosCarta(o), h="";
  var conc=String(c.concessionaria||""), concCurta=/cpfl/i.test(conc)?"CPFL":(conc||"concessionária");
  var tipo=function(j){ return {kwh:j===1?D.ctx.kwh1:D.ctx.kwh2, ativ:String(j===1?o.atividadeT1:o.atividadeT2||"").trim(), lig:String(j===1?c.ligacao1:c.ligacao2||"").trim()}; };
  var grupo=function(j,n,quem){ var t=tipo(j), l=[];
    l.push("Consumo (kWh) estimado por lote: "+(t.kwh?num(t.kwh,0)+" kWh":'<span class="doc-falta">consumo do tipo '+j+'</span>')+(t.ativ?", "+esc(t.ativ.charAt(0).toLowerCase()+t.ativ.slice(1)):"")+".");
    l.push("Número de lotes: "+num(n,0)+" lote"+(n===1?"":"s")+" a ser"+(n===1?"":"em")+" atendido"+(n===1?"":"s")+" "+quem+".");
    if(t.lig) l.push("Tipo de ligação: "+esc(t.lig.toLowerCase())+".");
    return '<ul class="doc-lista">'+l.map(function(x){ return "<li>"+x+"</li>"; }).join("")+"</ul>"; };
  P.pontos.forEach(function(p,i){
    h+='<p class="doc-carta-h">'+(i+1)+")- Ponto de interligação "+pad2(p.n)+": ("+(p.poste?esc(p.poste):'<span class="doc-falta">poste do ponto '+pad2(p.n)+'</span>')+") - ("+num(p.lotes,0)+" lote"+(p.lotes===1?"":"s")+")</p>";
    if(p.t1) h+=grupo(1,p.t1,"pelo projeto particular");
    if(p.t2) h+=grupo(2,p.t2,"pelo projeto particular");
    if(p.obs.length) h+='<ul class="doc-lista">'+p.obs.map(function(x){ return "<li>"+esc(x)+"</li>"; }).join("")+"</ul>";
  });
  if(P.rede){
    h+='<p class="doc-carta-h">'+(P.pontos.length+1)+")- Lotes atendidos pela rede "+esc(concCurta)+": ("+num(P.rede.lotes,0)+" lote"+(P.rede.lotes===1?"":"s")+")</p>";
    if(P.rede.texto) h+='<p class="doc-p">'+esc(P.rede.texto)+"</p>";
    if(P.rede.t1) h+=grupo(1,P.rede.t1,"pela "+concCurta);
    if(P.rede.t2) h+=grupo(2,P.rede.t2,"pela "+concCurta);
  }
  var esp=String(o.consumidoresEspeciais||"").trim();
  if(esp) h+='<p class="doc-p">Cargas especiais previstas: '+esc(esp)+"</p>";
  return h;
}
/* Equipamento de chave fusível (base fusível): pelo código (…BF) ou pela descrição do cadastro. */
function descricaoEquipamento(eq){
  var r=""; items("estruturas_rc").some(function(x){ if(String(x.equipamento)===String(eq)){ r=String(x.descricao||""); return true; } return false; });
  return r;
}
function ehChaveFusivel(eq){ var e=String(eq||""); return !!e&&(/BF$/.test(e)||/CHAVE FUS/i.test(descricaoEquipamento(e))); }
function modeloDocumento(id){ var r=null; modelosDocumentos().forEach(function(d){ if(d.id===id) r=d; }); return r; }
/* Campos que os modelos usam: [chave, descrição]. */
var CAMPOS_DOC=[
  ["cliente","Cliente"],["rotDocCliente","CNPJ ou CPF (rótulo)"],["docCliente","CNPJ ou CPF do cliente"],["rua","Rua do cliente"],["numero","Nº do cliente"],
  ["bairro","Bairro do cliente"],["municipioCli","Município do cliente"],["ufCli","UF do cliente"],["cepCli","CEP do cliente"],
  ["respConcess","Responsável pelo cliente junto à concessionária"],["cpfResp","CPF do responsável"],["rep1","Representante legal 1"],["rg1","RG do representante 1"],
  ["cpf1","CPF do representante 1"],["empreendimento","Nome do empreendimento"],["bairroObra","Bairro da obra"],["municipio","Município da obra"],["uf","UF da obra"],
  ["tipoEmp","Tipo de empreendimento (em minúsculas)"],["tipoProjeto","Tipo de projeto (em minúsculas)"],["dataEnergizacao","Data prevista para energização"],
  ["numAtividade","Número da atividade"],["viabilidade","Viabilidade aprovada em"],["refEletricas","Referências elétricas"],["numeroProjeto","Número do projeto"],
  ["art","Número da ART/RRT/TRT"],["rotArt","ART, RRT ou TRT (o escolhido na folha ou o do conselho)"],
  ["pontosInterligacao","Pontos de interligação 01 a 03"],["concessionaria","Concessionária do município"],
  ["ruaObra","Rua da obra"],["complementoObra","Complemento do endereço da obra"],["enderecoObra","Endereço completo da obra"],
  ["demandaLum","Demanda das luminárias projetadas"],["siteNormas","Onde estão as normas da concessionária"],
  ["localCarta","Local da obra na carta (na rua, bairro, município)"],["lotesCarta","Total de lotes da carta"],["cidadeCarta","Cidade da carta"],
  ["caracteristicasEmp","Características do empreendimento"],["cartaLocalizacoes","Localizações elétricas"],
  ["tensaoPrim","Tensão primária (kV)"],["tensaoSec","Tensão secundária entre fases (V)"],["tensaoFN","Tensão secundária fase-neutro (V)"],["classe","Classe de tensão (15 ou 25 kV)"],
  ["paraRaios","Tensão do pára-raios (kV)"],["extPrim","Extensão da rede primária (m)"],["extSec","Extensão da rede secundária (m)"],["qtMaxSec","Q.T. máxima secundária (%)"],
  ["qtMaxIP","Q.T. máxima IP (%)"],["vaoBasico","Vão básico (m)"],["nTrafos","Nº de transformadores"],["nLum","Nº de luminárias"],["tipoLum","Tipo da luminária (LED…)"],
  ["demandaTotal","Demanda total dos transformadores (kVA)"],["kwh1","Consumo do consumidor tipo 1 (kWh)"],["kwh2","Consumo do consumidor tipo 2 (kWh)"],
  ["qtd1","Consumidores tipo 1"],["qtd2","Consumidores tipo 2"],["lotesT1","Área média dos lotes tipo 1 (m²)"],["atividadeT1","Classe do consumidor tipo 1"],
  ["ligacao1","Ligação do consumidor tipo 1"],["ligacao2","Ligação do consumidor tipo 2"],["consEspeciais","Consumidores especiais"],["mergulhos","Trechos de mergulho (ramais 01 a 04)"],
  ["respTecnico","Responsável técnico"],["rotConselhoRT","Conselho do responsável técnico"],["registroRT","Registro do responsável técnico"],
  ["empreiteira","Empreiteira"],["cnpjEmp","CNPJ da empreiteira"],["rotConselhoEmp","Conselho da empreiteira"],["registroEmp","Registro da empreiteira"],
  ["contatoEmp","Contato da empreiteira"],["cpfContato","CPF do contato"],["telEmp","Telefone da empreiteira"],["emailEmp","E-mail da empreiteira"],
  ["responsavelEmp","Responsável pela empreiteira"],["hoje","Data de hoje por extenso"],
  ["cidadeEmp","Município da empreiteira (ou da obra)"],["municipioMaiusc","Município da obra em maiúsculas"],["tipoEmpMaiusc","Tipo de empreendimento em maiúsculas"],
  ["concessionariaMaiusc","Concessionária em maiúsculas"]];
var CONDICOES_DOC=[["tem2","Há consumidor tipo 2"],["ligConector","Ligação por conector de 4 derivações"],["ligRabicho","Ligação por rabichos"],["temMergulho","Há mergulho (ramal subterrâneo)"],
  ["ipPrefOficio","IP da prefeitura, com ofício"],["ipPrefSemOficio","IP da prefeitura, sem ofício"],["ipCondominio","IP do condomínio"],["ehLoteamento","Loteamento"],["ehNucleo","Núcleo habitacional"],
  ["consEsp","Há consumidores especiais"]];
function contextoDocumento(o){
  var L=calcularLista(o), C=calcularCustos(o,L), ctx=contextoCalculo(o), mi=municipioInfo(o.municipio), X=L.extras||{}, par=parLista();
  var pf=o.tipoPessoa==="Física";
  var t=function(v){ return v===null||v===undefined?"":String(v); };
  var lum=0; L.linhas.forEach(function(l){ if(/^Lumin/i.test(l.material)) lum+=Number(l.final)||0; });
  var lumCat=null; items("luminarias").forEach(function(x){ if(x.modelo===o.luminaria) lumCat=x; });
  var dem=0, temDem=false; (o.trafos||[]).forEach(function(tr){ var d=demandaTrafo(o,tr.id); if(d&&Number(d.demanda)){ dem+=Number(d.demanda); temDem=true; } });
  var classe=mi?Number(mi.classe15_25):null, ff=mi?Number(mi.tensaoSecFF):null;
  var conselho=o.conselhoRT||"";
  var ramais=[o.ramal1,o.ramal2,o.ramal3,o.ramal4].filter(function(x){ return x&&String(x).trim(); });
  var a1=null; items("anexo1").forEach(function(x){ if(x.tipo===o.atividadeT1) a1=x; });
  var extPrim=X.primario&&X.primario.v?Math.floor(Number((X.primario.v/3/(1+par.folgaPrim)).toPrecision(12))):0;
  var extSec=["120","70","50","35"].reduce(function(s,b){ return s+(X["cabo"+b]?Number(X["cabo"+b].v)||0:0); },0);
  var c={
    cliente:t(o.cliente), rotDocCliente:pf?"CPF":"CNPJ", docCliente:t(pf?o.cpfCliente:o.cnpj), rua:t(o.rua), numero:t(o.numero), bairro:t(o.bairro),
    municipioCli:nomeMunicipio(o.municipioCli), ufCli:t(o.ufCli), cepCli:t(o.cepCli), respConcess:t(o.respConcess), cpfResp:t(o.cpfResp),
    rep1:t(o.rep1), rg1:t(o.rg1), cpf1:t(o.cpf1), empreendimento:t(o.empreendimento), bairroObra:t(o.bairroObra), municipio:nomeMunicipio(o.municipio), uf:t(o.uf||(mi&&mi.uf)),
    tipoEmp:t(o.tipoEmpreendimento).toLowerCase(), tipoProjeto:t(o.tipoProjeto).toLowerCase(), dataEnergizacao:dataBR(o.dataEnergizacao), numAtividade:t(o.numAtividade),
    viabilidade:dataBR(o.viabilidade), refEletricas:t(o.refEletricas), numeroProjeto:t(o.numeroProjeto), art:t(o.trt),
    rotArt:docResp(o), concessionaria:t((mi&&mi.concessionaria)||o.concessionaria),
    tensaoPrim:mi&&mi.tensaoPrimNominal?numTag(mi.tensaoPrimNominal):"", tensaoSec:ff?numTag(ff):"", tensaoFN:ff?String(Math.round(ff/1.73)):"",
    classe:classe?String(classe):"", paraRaios:classe===25?"21":(classe===15?"12":""), extPrim:extPrim?String(extPrim):"", extSec:extSec?String(Math.round(extSec)):"",
    qtMaxSec:o.qtMaxSec!==undefined&&o.qtMaxSec!==null&&o.qtMaxSec!==""?numTag(o.qtMaxSec):"", qtMaxIP:o.qtMaxIP!==undefined&&o.qtMaxIP!==null&&o.qtMaxIP!==""?numTag(o.qtMaxIP):"",
    vaoBasico:o.vaoBasico?numTag(o.vaoBasico):"", nTrafos:String(L.trafos.length), nLum:lum?String(lum):"", tipoLum:lumCat&&lumCat.tipo?lumCat.tipo:"",
    demandaTotal:temDem?num(dem,2):"", kwh1:ctx.kwh1?numTag(ctx.kwh1):"", kwh2:ctx.kwh2?numTag(ctx.kwh2):"", qtd1:t(o.qtdT1), qtd2:t(o.qtdT2),
    lotesT1:o.lotesT1?numTag(o.lotesT1):"", atividadeT1:a1&&a1.classe?a1.classe:t(o.atividadeT1),
    ligacao1:o.ligacaoT1?nomeLigacao(o.ligacaoT1).toLowerCase():"", ligacao2:o.ligacaoT2?nomeLigacao(o.ligacaoT2).toLowerCase():"",
    consEspeciais:t(o.consumidoresEspeciais).trim().replace(/\.$/,""), mergulhos:ramais.map(function(x){ return String(x).split("=")[0].trim(); }).join("; "),
    respTecnico:t(o.respTecnico), rotConselhoRT:conselho||"CREA", registroRT:t(o.registroRT), empreiteira:t(o.empreiteira), cnpjEmp:t(o.cnpjEmp),
    rotConselhoEmp:o.conselhoEmp||"CREA", registroEmp:t(o.registroEmp), contatoEmp:t(o.contatoEmp), cpfContato:t(o.cpfContato), telEmp:t(o.telEmp), emailEmp:t(o.emailEmp),
    responsavelEmp:t(o.responsavelEmp), hoje:dataExtenso(),
    pontosInterligacao:[o.pontoInterligacao1,o.pontoInterligacao2,o.pontoInterligacao3].filter(function(x){ return x&&String(x).trim(); }).join("; "),
    ruaObra:t(o.ruaObra).trim(), complementoObra:t(o.complementoObra).trim(), enderecoObra:enderecoObra(o),
    demandaLum:demandaLuminariasObra(o), siteNormas:siteNormas((mi&&mi.concessionaria)||o.concessionaria),
    // Carta de viabilidade
    localCarta:[o.ruaObra?"na "+String(o.ruaObra).trim():"",o.bairroObra?"Bairro "+o.bairroObra:"",
      "no município de "+[nomeMunicipio(o.municipio),o.uf||(mi&&mi.uf)].filter(Boolean).join("-")].filter(Boolean).join(", "),
    lotesCarta:(function(){ var n=pontosCarta(o).lotes; return n>0?num(n,0):(Number(o.lotesTotais)>0?num(Number(o.lotesTotais),0):""); })(),
    variosPontos:pontosCarta(o).pontos.length>1?"sim":"",
    cidadeCarta:nomeMunicipio(o.municipio)||"",
    caracteristicasEmp:t(o.caracteristicasEmp).trim().replace(/[.,;]\s*$/,""),
    cartaLocalizacoes:t(o.cartaLocalizacoes).trim().replace(/\.\s*$/,""),
    // Anexo 3 da GED 15132 (memorial de IP, homologação 11/12)
    cidadeEmp:nomeMunicipio(o.munEmp)||nomeMunicipio(o.municipio)||"", municipioMaiusc:String(nomeMunicipio(o.municipio)||"").toUpperCase(),
    tipoEmpMaiusc:t(o.tipoEmpreendimento).toUpperCase(), concessionariaMaiusc:t((mi&&mi.concessionaria)||o.concessionaria).toUpperCase()
  };
  var lig=ligacaoConsumidores(o);
  var f={tem2:Number(o.qtdT2)>0, ligConector:lig===LIGACAO_CONECTOR, ligRabicho:lig===LIGACAO_RABICHO, temMergulho:ramais.length>0,
    ipPrefOficio:o.respIP==="Prefeitura"&&o.oficioPrefeitura==="Sim", ipPrefSemOficio:o.respIP==="Prefeitura"&&o.oficioPrefeitura==="Não",
    ipCondominio:o.respIP==="Condomínio", ehLoteamento:/^loteamento$/i.test(o.tipoEmpreendimento||""), ehNucleo:/núcleo/i.test(o.tipoEmpreendimento||""),
    consEsp:!!c.consEspeciais};
  return {o:o, L:L, C:C, ctx:ctx, mi:mi, campos:c, flags:f, ramais:ramais};
}
var ROTULO_CAMPO={}; CAMPOS_DOC.forEach(function(x){ ROTULO_CAMPO[x[0]]=x[1]; });
/* Texto do modelo com os dados da obra. Campo sem dado vira ⟦rótulo⟧ e entra na lista de faltas. */
function aplicarModelo(txt,D,faltas){
  var s=String(txt||""), re=/\{([?!])(\w+)\}((?:(?!\{[?!]\w+\})[\s\S])*?)\{\/\1\}/, m, n=0;
  var vale=function(k){ if(D.flags[k]!==undefined) return !!D.flags[k]; return !!D.campos[k]; };
  while((m=s.match(re))&&n++<500){ var ok=vale(m[2]); if(m[1]==="!") ok=!ok; s=s.slice(0,m.index)+(ok?m[3]:"")+s.slice(m.index+m[0].length); }
  return s.replace(/\{(\w+)\}/g,function(_,k){
    var v=D.campos[k];
    if(v===undefined) return "{"+k+"}";
    if(v===""||v===null){ var r=(ROTULO_CAMPO[k]||k).replace(/ \(em minúsculas\)$/,""); if(faltas&&faltas.indexOf(r)<0) faltas.push(r); return "⟦"+r+"⟧"; }
    return v; });
}
function htmlTextoDoc(s){ return esc(s).replace(/⟦([^⟧]*)⟧/g,'<span class="doc-falta">$1</span>').replace(/\n/g,"<br>"); }
/* Tabelas montadas pelas contas da obra. */
function tabelaDocumento(fonte,D,faltas){
  var o=D.o, L=D.L, c=D.campos, h="";
  var linhaKV=function(rot,v){ return "<tr><td>"+esc(rot)+'</td><td class="num"><strong>'+(v===""||v===null||v===undefined?'<span class="doc-falta">sem dado</span>':esc(v))+"</strong></td></tr>"; };
  if(fonte==="trafosPotencia"){
    var g={}; L.trafos.forEach(function(t){ g[t.pot]=(g[t.pot]||0)+1; });
    var ks=Object.keys(g).map(Number).sort(function(a,b){ return a-b; });
    if(!ks.length) return '<p class="doc-nota">Nenhum transformador na lista de materiais.</p>';
    return '<table class="doc-tab doc-curta"><tbody>'+ks.map(function(k){ return '<tr><td class="num">'+g[k]+"</td><td>transformador(es) de</td><td>"+esc(numTag(k))+" kVA</td></tr>"; }).join("")+"</tbody></table>";
  }
  if(fonte==="elos"){
    var ten=D.mi?Number(D.mi.tensaoPrimNominal):null;
    return '<table class="doc-tab doc-curta"><tbody>'+(tabLista().elosTrafo||[]).map(function(x){ var e=eloDoTrafo(x.potencia,ten);
      return "<tr><td><strong>"+esc(e||"—")+"</strong></td><td>para transformador(es) de</td><td>"+esc(numTag(x.potencia))+" kVA</td></tr>"; }).join("")+"</tbody></table>";
  }
  if(fonte==="pontosCarta") return tabelaPontosCarta(D);
  if(fonte==="protecao"){
    // Uma tabela só, na ordem dos postes (homologação, 07/12/2026): os transformadores
    // projetados, com o elo da tabela, e as bases fusíveis do esforço mecânico, com o elo.
    var tp=D.mi?Number(D.mi.tensaoPrimNominal):null, lin=[];
    var falta=function(t){ return '<span class="doc-falta">'+esc(t)+"</span>"; };
    (o.trafos||[]).forEach(function(tr,i){
      var n=numeroTrafo(tr,i), e=tr.potencia?eloDoTrafo(tr.potencia,tp):null;
      lin.push({poste:tr.ponto, eq:"Transformador "+(/^\d+$/.test(n)?pad2(n):n), pot:tr.potencia?esc(numTag(tr.potencia))+" kVA":falta("potência"),
        elo:e?esc(e):falta(tr.potencia?"elo":"potência")}); });
    (L.postes||[]).filter(function(P){ return ehChaveFusivel(P.equipamento); }).forEach(function(P){
      var g=String(P.elo||"").trim();
      lin.push({poste:P.id, eq:"Base Fusível", pot:"—", elo:g?esc(eloNumerico(g)?g.replace(".",",")+"K":g):falta("sem elo")}); });
    if(!lin.length) return '<p class="doc-nota">Nenhum transformador nem base fusível na obra.</p>';
    var chave=function(x){ var v=String(x.poste===undefined||x.poste===null?"":x.poste); return /^\d+$/.test(v)?[0,Number(v),""]:[1,0,v]; };
    lin.sort(function(a,b){ var ka=chave(a), kb=chave(b); return ka[0]-kb[0]||ka[1]-kb[1]||(ka[2]<kb[2]?-1:ka[2]>kb[2]?1:0); });
    // Potência do transformador antes do elo (homologação 11/12); na base fusível fica "—".
    return '<table class="doc-tab"><thead><tr><th>Postes</th><th>Equipamentos</th><th>Potência</th><th>Elos</th></tr></thead><tbody>'+lin.map(function(x){
      var v=String(x.poste===undefined||x.poste===null?"":x.poste);
      return "<tr><td>"+(v?esc(/^\d+$/.test(v)?pad2(v):v):falta("ponto"))+"</td><td>"+esc(x.eq)+"</td><td>"+x.pot+"</td><td>"+x.elo+"</td></tr>"; }).join("")+"</tbody></table>";
  }
  /* Anexo 3 da GED 15132 (memorial de IP, homologação 11/12). Tabela 1: as luminárias
     projetadas, pelo cadastro de luminárias (tecnologia, potência e braço) e pelos pontos (qtde). */
  if(fonte==="lumIP"||fonte==="docsIP"){
    var catL={}; items("luminarias").forEach(function(x){ catL[x.modelo]=x; });
    var nL=[0,0]; (o.pontos||[]).forEach(function(p){ nL[0]+=Number(p.lumT1)||0; nL[1]+=Number(p.lumT2)||0; });
    var tipos=[[1,o.luminaria,nL[0]],[2,o.luminaria2,nL[1]]].filter(function(x){ return x[1]&&x[2]>0; });
    var ft=function(t){ if(faltas&&faltas.indexOf(t)<0) faltas.push(t); return '<span class="doc-falta">'+esc(t)+"</span>"; };
    if(!tipos.length) return '<p class="doc-nota">Nenhuma luminária lançada nos pontos.</p>';
    if(fonte==="lumIP")
      return '<table class="doc-tab doc-lum-ip"><thead><tr><th colspan="4">Instalar – Sistema Proposto</th></tr><tr><th colspan="4">Conjunto de Iluminação Pública</th></tr>'+
        '<tr><th colspan="2">Tecnologia de luz</th><th rowspan="2">Tipo de Braço</th><th rowspan="2" class="num">Qtde</th></tr><tr><th>Tipo</th><th class="num">Potência (W)</th></tr></thead><tbody>'+
        tipos.map(function(x){ var l=catL[x[1]]||{}, w=Number(l.consumo)>0?Math.round(Number(l.consumo)*1000):null;
          return "<tr><td>"+esc(l.tipo||x[1])+'</td><td class="num">'+(w?w:"—")+"</td><td>"+esc(l.braco||"—")+'</td><td class="num">'+num(x[2])+"</td></tr>"; }).join("")+"</tbody></table>";
    return tipos.map(function(x){
      var n=x[0], l=catL[x[1]]||{}, w=Number(l.consumo)>0?Math.round(Number(l.consumo)*1000):null, sfx=tipos.length>1||n>1?" (tipo "+n+")":"";
      var fab=o["lumFab"+n], pm=o["lumPotMed"+n], tm=o["lumTensaoMed"+n], fe=o["lumFigEnsaio"+n], fc=o["lumFigCert"+n];
      var img=function(u,rot,k){ var figs=figurasDe(u), pdf=!!o[k+"Pdf"];
        if(!figs.length) return '<p class="doc-nota">'+ft(rot+sfx)+"</p>";
        return figs.map(function(f,i){ return '<div class="doc-fig'+(pdf?" doc-fig-pdf":"")+'"><img src="'+esc(f)+'" alt="'+esc(rot+(figs.length>1?" "+(i+1):""))+'"></div>'; }).join(""); };
      return '<table class="doc-tab doc-docs-ip"><tbody>'+
        "<tr><td>Nome do Fabricante/ Modelo da Luminária: <strong>"+(fab?esc(fab):ft("Fabricante e modelo da luminária"+sfx))+"</strong></td></tr>"+
        "<tr><td>Potência declarada pelo fabricante (W): <strong>"+(w?w+" W":ft("Potência da luminária no cadastro"+sfx))+"</strong></td></tr>"+
        "<tr><td>Potência total medida (W): <strong>"+(temValor(pm)?esc(num(Number(pm),2).replace(/,00$/,""))+" W":ft("Potência total medida"+sfx))+"</strong></td></tr>"+
        "<tr><td>Tensão de alimentação medida (V): <strong>"+(temValor(tm)?esc(num(Number(tm),1).replace(/,0$/,""))+" V":ft("Tensão de alimentação medida"+sfx))+"</strong></td></tr>"+
        "<tr><td>Foto da luminária com: Certificação de Conformidade INMETRO, em cumprimento a Portaria 20 e Etiqueta ENCE.</td></tr></tbody></table>"+
        img(fe,"Figura do relatório de ensaio","lumFigEnsaio"+n)+img(fc,"Foto da certificação INMETRO e etiqueta ENCE","lumFigCert"+n); }).join("");
  }
  if(fonte==="luminarias"){
    var ls=L.linhas.filter(function(l){ return /^Lumin/i.test(l.material)&&Number(l.final); });
    if(!ls.length) return '<p class="doc-nota">Nenhuma luminária na lista de materiais.</p>';
    return '<table class="doc-tab doc-curta"><tbody>'+ls.map(function(l){ return '<tr><td class="num"><strong>'+esc(fmtQtd(l.final))+"</strong></td><td>"+esc(l.descricao)+"</td></tr>"; }).join("")+"</tbody></table>";
  }
  if(fonte==="demanda51"){
    // Sem as linhas "kVAS = A x kWh B" (homologação parte 02): a demanda por consumidor está na 5.3.
    var A=D.ctx.constA, B=D.ctx.constB;
    return '<table class="doc-tab doc-kv"><tbody>'+linhaKV("Nome do Município =",c.municipio)+linhaKV("Tensão Primária =",c.tensaoPrim)+
      linhaKV("Tensão Secundária =",c.tensaoSec?c.tensaoSec+"/"+c.tensaoFN+"V":"")+linhaKV("Concessionária =",c.concessionaria)+
      linhaKV("Constante A =",A?numTag(A):"")+linhaKV("Constante B =",B?numTag(B):"")+linhaKV("kWh Lotes Tipo 1 =",numTag(D.ctx.kwh1||0))+
      linhaKV("kWh Lotes Tipo 2 =",numTag(D.ctx.kwh2||0))+"</tbody></table>";
  }
  if(fonte==="consumo52"){
    var q1=Number(o.qtdT1)||0, q2=Number(o.qtdT2)||0, k1=D.ctx.kwh1||0, k2=D.ctx.kwh2||0;
    return '<table class="doc-tab doc-kv"><tbody>'+linhaKV("Qtde. de consumidores tipo 1 atendidos =",numTag(q1))+linhaKV("Qtde. de consumidores tipo 2 atendidos =",numTag(q2))+
      linhaKV("Consumo por consumidor tipo 1 =",numTag(k1))+linhaKV("Consumo por consumidor tipo 2 =",numTag(k2))+linhaKV("kWh (loteamento) =",numTag(q1*k1+q2*k2))+"</tbody></table>";
  }
  if(fonte==="demandaTrafos"){
    if(!(o.trafos||[]).length) return '<p class="doc-nota">Nenhum transformador cadastrado.</p>';
    return '<table class="doc-tab doc-peq"><thead><tr><th>Trafo</th><th class="num">Consum.</th><th class="num">kWh</th><th class="num">kVAS trafo</th><th class="num">kVAS cons.</th>'+
      '<th class="num">Lumin. kVA</th><th class="num">Carga esp. kVA</th><th class="num">Demanda kVA</th><th class="num">Potência kVA</th><th class="num">Carreg.</th></tr></thead><tbody>'+
      o.trafos.map(function(tr,i){ var d=demandaTrafo(o,tr.id)||{}, g=d.grupo||{}, pot=Number(tr.potencia)||0, dm=Number(d.demanda)||0;
        // Carregamento igual ao da queda de tensão: demanda ÷ (potência × fator de carregamento).
        var car=carregamentoTrafo(d.noturna,tr.potencia,D.ctx.fatorCarreg);
        return "<tr><td>TR-"+esc(numeroTrafo(tr,i))+'</td><td class="num">'+num(g.nx,0)+'</td><td class="num">'+num(g.kwhTotal,0)+'</td><td class="num">'+num(g.total,2)+
          '</td><td class="num">'+num(d.kvas,4)+'</td><td class="num">'+num(d.iluminacao,3)+'</td><td class="num">'+num(d.totais?d.totais.cargaEspecial:0,2)+
          '</td><td class="num"><strong>'+num(dm,2)+'</strong></td><td class="num">'+num(pot,1)+'</td><td class="num">'+(car?num(car.percentual,2)+"%":"—")+"</td></tr>"; }).join("")+"</tbody></table>";
  }
  if(fonte==="isolacao"){
    var iso=(o.docs&&o.docs.isolacao)||{}, kv=D.mi&&Number(D.mi.classe15_25)===15?"23kV":"43kV";
    if(!D.ramais.length){ if(faltas.indexOf("Ramais subterrâneos 01 a 04")<0) faltas.push("Ramais subterrâneos 01 a 04");
      return '<p class="doc-nota"><span class="doc-falta">Nenhum ramal subterrâneo na folha de dados (Ramal subterrâneo 01 a 04)</span></p>'; }
    return [o.ramal1,o.ramal2,o.ramal3,o.ramal4].map(function(r,i){ if(!r||!String(r).trim()) return "";
      return '<p class="doc-p"><strong>Ramal subterrâneo localizado entre os postes '+esc(r)+"</strong></p>"+["A","B","C"].map(function(f){
        var v=(iso[i+1]||{})[f]; if(!v&&faltas.indexOf("Resultado do ensaio de isolação")<0) faltas.push("Resultado do ensaio de isolação");
        return '<p class="doc-p doc-linha">Fase '+f+": Tensão aplicada nos cabos e muflas: "+kv+"; Tempo de aplicação: 15minutos; Resultado: "+(v?esc(v):'<span class="doc-falta">resultado</span>')+".</p>"; }).join(""); }).join("");
  }
  if(fonte==="aterramento"){
    var at=(o.docs&&o.docs.aterramento)||{}, ps=L.postes.filter(function(P){ return P.at; });
    if(!ps.length) return '<p class="doc-nota">Nenhum poste com aterramento na lista de materiais.</p>';
    var falta=ps.some(function(P){ return !at[P.id]&&at[P.id]!==0; });
    if(falta&&faltas.indexOf("Resistência medida no aterramento")<0) faltas.push("Resistência medida no aterramento");
    var cel=ps.map(function(P){ var v=at[P.id]; return "<td><strong>"+esc(P.id)+'</strong></td><td class="num">'+(v||v===0?esc(numTag(v))+" Ω":'<span class="doc-falta">medir</span>')+"</td>"; });
    var linhas=[]; for(var i=0;i<cel.length;i+=4) linhas.push("<tr>"+cel.slice(i,i+4).join("")+(i+4>cel.length?new Array(i+4-cel.length+1).join("<td></td><td></td>"):"")+"</tr>");
    return '<table class="doc-tab doc-ater"><thead><tr>'+new Array(5).join('<th>Nº DO POSTE</th><th class="num">RESISTÊNCIA</th>')+"</tr></thead><tbody>"+linhas.join("")+"</tbody></table>";
  }
  if(/^anexo2:/.test(fonte)){
    var sec=fonte.slice(7), A2=anexo2Secao(D,sec);
    var fab={}; items("precos_referencia").forEach(function(x){ fab[x.material]=x.fabricante||""; });
    return '<table class="doc-tab doc-anexo2"><colgroup><col style="width:8%"><col style="width:6%"><col style="width:44%"><col style="width:14%"><col style="width:13%"><col style="width:15%"></colgroup><thead><tr><th class="num">QTD.</th><th>UN.</th><th>DESCRIÇÃO</th><th>FABRIC.</th><th class="num">UNIT.</th><th class="num">TOTAL</th></tr></thead><tbody>'+
      (A2.linhas.length?A2.linhas.map(function(x){ return '<tr><td class="num">'+esc(fmtQtd(x.l.final))+"</td><td>"+esc(x.l.unidade||"")+"</td><td>"+esc(x.l.descricao)+"</td><td>"+esc(fab[x.l.material]||"")+
        '</td><td class="num">'+(x.unit?num(x.unit,2):"—")+'</td><td class="num">'+(x.unit?num(x.qtdTotal*x.unit,2):"—")+"</td></tr>"; }).join("")
        :'<tr><td colspan="6" style="text-align:center;color:#666">Nenhum material nesta seção.</td></tr>')+
      // Os totais saem numa tabela à parte, no fim, junto com as assinaturas na última página.
      // No rodapé (tfoot) o navegador repetia os totais em toda folha impressa (homologação 11/12).
      "</tbody></table>"+A2_FIM+'<table class="doc-tab doc-anexo2 doc-a2-totais"><colgroup><col style="width:85%"><col style="width:15%"></colgroup><tbody>'+
      '<tr><td>1 - VALOR TOTAL DOS MATERIAIS</td><td class="num">'+brl(A2.materiais)+'</td></tr><tr><td>2 - VALOR TOTAL DE MÃO DE OBRA <span class="doc-nota">('+esc(A2.regra)+')</span></td><td class="num">'+brl(A2.maoDeObra)+
      '</td></tr><tr><td><strong>3 - VALOR TOTAL DOS SERVIÇOS (1+2)</strong></td><td class="num"><strong>'+brl(A2.total)+"</strong></td></tr></tbody></table>";
  }
  return '<p class="doc-nota">Tabela '+esc(fonte)+" não encontrada.</p>";
}
/* Anexo 2: materiais com quantidade de projeto da seção, preço da cotação e mão de obra
   pelo número de postes, de braços de IP ou de caixas de mergulho. */
var A2_FIM="<!--a2-fim-->";
function anexo2Secao(D,sec){
  var cp=custosPadrao().anexo2||{}, C=D.C;
  // A concretagem dos postes é material da rede (como era na planilha); o aterramento temporário,
  // ferramenta da obra, não vai para o Anexo 2.
  var secs=sec==="Rede de distribuição"?[sec,"Concretagem de postes"]:[sec];
  var ls=C.linhas.filter(function(x){ return secs.indexOf(x.l.secao)>=0&&Number(x.l.final); }).map(function(x){ return Object.assign({},x,{qtdTotal:C.porCotacao?x.l.cotacao:x.l.final}); });
  var mat=ls.reduce(function(s,x){ return s+x.qtdTotal*(x.unit||0); },0);
  var conta=function(re){ return C.linhas.filter(function(x){ return re.test(x.l.material); }).reduce(function(s,x){ return s+(Number(x.l.final)||0); },0); };
  var mo=0, regra="";
  if(sec==="Rede de distribuição"){ var np=conta(/^Poste de concreto/), v=Number(cp.maoDeObraPoste)||0; mo=np*v; regra=np+" postes × "+brl(v); }
  else if(sec==="Iluminação pública"){ var nb=conta(/^Braço p\/ ilumin/), vb=Number(cp.maoDeObraBracoIP)||0; mo=nb*vb; regra=nb+" braços × "+brl(vb); }
  else { var nc=conta(/^Caixa de concreto/), vc=Number(cp.maoDeObraCaixaMergulho)||0; mo=nc/2*vc; regra=numTag(nc)+" caixas ÷ 2 × "+brl(vc); }
  return {linhas:ls, materiais:mat, maoDeObra:mo, total:mat+mo, regra:regra};
}
function assinaturaDocumento(quem,D,faltas){
  var c=D.campos, f=function(rot,v,falta){ if(!v&&faltas&&falta&&faltas.indexOf(falta)<0) faltas.push(falta);
    return esc(rot)+(v?esc(v):'<span class="doc-falta">sem dado</span>'); };
  var bloco=function(nome,linhas){ return '<div class="doc-ass"><div class="doc-ass-linha"></div>'+(nome?'<div class="doc-ass-nome">'+esc(nome)+"</div>":"")+linhas.map(function(l){ return "<div>"+l+"</div>"; }).join("")+"</div>"; };
  var R=ROTULO_CAMPO;
  if(quem==="cliente") return bloco(c.rep1,[f("CLIENTE: ",c.cliente,R.cliente),f(c.rotDocCliente+": ",c.docCliente,R.docCliente)]);
  if(quem==="clienteResp") return bloco("",[f("CLIENTE: ",c.cliente,R.cliente),f(c.rotDocCliente+": ",c.docCliente,R.docCliente),f("RESP.: ",c.respConcess,R.respConcess)+"&nbsp;&nbsp;&nbsp;"+f("CPF: ",c.cpfResp,R.cpfResp)]);
  if(quem==="rt") return bloco("",[f("RESPONSÁVEL TÉCNICO: ",c.respTecnico,R.respTecnico),f(c.rotConselhoRT+": ",c.registroRT,R.registroRT)]);
  // Carta de viabilidade: empreiteira e responsável técnico; "de acordo" do cliente, um bloco por representante.
  if(quem==="empreiteiraRt") return bloco("",[f("",c.empreiteira,R.empreiteira),f("",c.respTecnico,R.respTecnico),f(c.rotConselhoRT+": ",c.registroRT,R.registroRT)]);
  if(quem==="deAcordo"){
    var oo=D.o;
    if(c.rotDocCliente!=="CNPJ") return bloco("",[f("",c.cliente,R.cliente),f("CPF: ",c.docCliente,R.docCliente)].concat(oo.rgCliente?["RG: "+esc(oo.rgCliente)]:[]));
    var reps=[[oo.rep1,oo.cpf1,oo.rg1],[oo.rep2,oo.cpf2,oo.rg2]].filter(function(r,i){ return i===0||r[0]; });
    return reps.map(function(r){ return bloco("",[f("",c.cliente,R.cliente),f("CNPJ: ",c.docCliente,R.docCliente),f("",r[0],"Representante legal 1"),
      "CPF: "+(r[1]?esc(r[1]):'<span class="doc-falta">sem dado</span>')].concat(r[2]?["RG: "+esc(r[2])]:[])); }).join("");
  }
  if(quem==="empreendedor") return bloco(c.rotDocCliente==="CNPJ"?c.rep1:"",[f("EMPREENDEDOR: ",c.cliente,R.cliente),f(c.rotDocCliente+": ",c.docCliente,R.docCliente)]);
  if(quem==="instaladora") return bloco("",[f("INSTALADORA: ",c.empreiteira,R.empreiteira),f("CNPJ: ",c.cnpjEmp,R.cnpjEmp),f("RESP.: ",c.responsavelEmp,R.responsavelEmp)+"&nbsp;&nbsp;&nbsp;"+f("CPF: ",c.cpfContato,R.cpfContato)]);
  if(quem==="rtEmpreiteira") return bloco("",[f("RESPONSÁVEL TÉCNICO: ",c.respTecnico,R.respTecnico),f(c.rotConselhoEmp+": ",c.registroEmp,R.registroEmp),f("CPF: ",c.cpfContato,R.cpfContato)]);
  // Anexo 3 da GED 15132: prefeitura e projetista / executor.
  if(quem==="prefeitura") return bloco("",["Representante da Prefeitura Municipal"]);
  if(quem==="projetista"){ var ufc=(D.o&&D.o.ufEmp)||c.uf||"SP";
    return bloco("",[f("",c.respTecnico,R.respTecnico),f(c.rotConselhoRT+"/"+ufc+" ",c.registroRT,R.registroRT),"Projetista / Executor"]); }
  return "";
}
/* Documento pronto em HTML. edit=true põe os botões de ajuste por bloco. */
function montarDocumento(id,D,edit){
  var m=modeloDocumento(id), o=D.o; if(!m) return {html:'<p class="doc-nota">Modelo não encontrado.</p>',faltas:[]};
  var ajustes=(o.docs&&o.docs.textos)||{}, livres=(o.docs&&o.docs.livre&&o.docs.livre[id])||{}, faltas=[], h="", c=D.campos;
  var editar=function(k,html){ if(!edit) return html;
    return '<div class="doc-ed'+(ajustes[k]!==undefined?" doc-ajustado":"")+'" data-doc-bloco="'+esc(k)+'">'+html+'<div class="doc-ed-bar"><button class="btn ghost sm" data-doc-editar="'+esc(k)+'">Editar texto</button>'+
      (ajustes[k]!==undefined?'<button class="btn ghost sm" data-doc-modelo="'+esc(k)+'">Voltar ao modelo</button><span class="pill">texto desta obra</span>':"")+"</div></div>"; };
  var fimA2="";
  (m.blocos||[]).forEach(function(b,i){
    // Modelo refeito por inteiro (a carta nova) usa outra chave, para texto ajustado no modelo antigo não cair em bloco errado.
    var k=(m.chaveTextos||id)+":"+i, txt=function(x){ return ajustes[k]!==undefined?ajustes[k]:aplicarModelo(x,D,faltas); };
    switch(b.t){
      case "timbre": h+=timbreEmpreiteira(o); break;
      // Cabeçalho do Anexo 3 da GED 15132: logo da empresa e o texto (PREFEITURA MUNICIPAL DE ...).
      case "logoTitulo":
        var lg=/^data:image\//.test(o.logoEmp||"")?o.logoEmp:"";
        if(!lg&&faltas.indexOf("Logo da empresa")<0) faltas.push("Logo da empresa");
        h+='<table class="doc-logo-tit"><tbody><tr><td class="doc-lt-logo">'+(lg?'<img src="'+esc(lg)+'" alt="Logo">':'<span class="doc-falta">logo da empresa</span>')+
          '</td><td class="doc-lt-txt">'+htmlTextoDoc(txt(b.x||""))+"</td></tr></tbody></table>"; break;
      case "titulo": h+=editar(k,'<h1 class="doc-titulo">'+htmlTextoDoc(txt(b.x))+"</h1>"); break;
      case "h": h+=editar(k,'<h2 class="doc-h">'+htmlTextoDoc(txt(b.x))+"</h2>"); break;
      case "h2": h+=editar(k,'<h3 class="doc-h2">'+htmlTextoDoc(txt(b.x))+"</h3>"); break;
      case "p": h+=editar(k,'<p class="doc-p'+(b.recuo?" doc-recuo":"")+(b.forte?" doc-forte":"")+'">'+htmlTextoDoc(txt(b.x))+"</p>"); break;
      case "linhas":
        var ls=ajustes[k]!==undefined?String(ajustes[k]).split("\n"):(b.x||[]).map(function(x){ return aplicarModelo(x,D,faltas); });
        // O total da demanda saiu do memorial (homologação 11/12): também do texto ajustado na obra, que guardou a linha já com o número.
        if(id==="memorial") ls=ls.filter(function(x){ return !LINHA_TOTAL_DEMANDA_RE.test(String(x)); });
        h+=editar(k,'<div class="doc-linhas">'+ls.filter(function(x){ return String(x).trim(); }).map(function(x){ return '<div class="doc-linha">'+htmlTextoDoc(x)+"</div>"; }).join("")+"</div>"); break;
      case "dados":
        h+='<table class="doc-dados"><tbody>'+(b.x||[]).map(function(p){ return "<tr><td>"+esc(p[0])+"</td><td><strong>"+htmlTextoDoc(aplicarModelo(p[1],D,faltas))+"</strong></td></tr>"; }).join("")+"</tbody></table>"; break;
      case "data": h+=b.x?editar(k,'<p class="doc-p doc-direita">'+htmlTextoDoc(txt(b.x))+"</p>")
        :'<p class="doc-p doc-direita">'+htmlTextoDoc(aplicarModelo("{municipio}, {hoje}",D,faltas))+"</p>"; break;
      case "tabela":
        var tb=tabelaDocumento(b.fonte,D,faltas), cf=tb.indexOf(A2_FIM);
        if(cf>=0){ fimA2+=tb.slice(cf+A2_FIM.length); tb=tb.slice(0,cf); }
        h+='<div class="doc-tabela">'+tb+"</div>"; break;
      case "assinatura":
        var ass='<div class="doc-assinaturas">'+(b.rot?'<div class="doc-assin-rot">'+esc(b.rot)+"</div>":"")+(b.quem||[]).map(function(q){ return assinaturaDocumento(q,D,faltas); }).join("")+"</div>";
        if(fimA2){ h+='<div class="doc-a2-fim">'+fimA2+ass+"</div>"; fimA2=""; } else h+=ass;
        break;
      case "livre":
        var v=livres[b.id]||"";
        if(edit) h+='<div class="doc-livre-ed"><label>'+esc(b.rot||"Texto livre")+'</label><textarea data-doc-livre="'+esc(id)+"|"+esc(b.id)+'" rows="3"'+(podeEditarObra()?"":" disabled")+">"+esc(v)+"</textarea></div>";
        else if(v) h+='<p class="doc-p">'+htmlTextoDoc(v)+"</p>";
        break;
      case "quebra": h+='<div class="doc-quebra"></div>'; break;
    }
  });
  if(fimA2) h+='<div class="doc-a2-fim">'+fimA2+"</div>";
  return {html:h, faltas:faltas, modelo:m};
}
var CSS_DOC="body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0}"+
  ".doc-pagina{max-width:180mm;margin:0 auto;padding:12mm 0;font-size:11pt;line-height:1.45}"+
  ".doc-timbre{text-align:center;border-bottom:1px solid #444;padding-bottom:6px;margin-bottom:14px;font-size:9.5pt}.doc-timbre strong{font-size:12pt;display:block}"+
  ".doc-timbre.com-logo{display:flex;align-items:center;gap:12px}.doc-timbre-logo{max-height:16mm;max-width:45mm;object-fit:contain;flex:none}.doc-timbre.com-logo .doc-timbre-txt{flex:1}"+
  ".doc-titulo{text-align:center;font-size:13pt;letter-spacing:.06em;margin:6px 0 18px;text-transform:none}"+
  ".doc-h{font-size:11.5pt;margin:16px 0 6px}.doc-h2{font-size:11pt;margin:12px 0 4px 18px}"+
  ".doc-p{text-align:justify;margin:6px 0}.doc-recuo{text-indent:2.5em}.doc-forte{font-weight:700}.doc-direita{text-align:right}"+
  ".doc-carta-h{font-weight:700;font-style:italic;text-decoration:underline;margin:12px 0 4px}.doc-lista{margin:4px 0 8px 22px;padding:0}.doc-lista li{margin:1px 0}"+
  ".doc-linhas{margin:6px 0}.doc-linha{margin:2px 0;white-space:pre-wrap}"+
  ".doc-tab{border-collapse:collapse;width:100%;margin:8px 0;font-size:10pt}.doc-tab th,.doc-tab td{border:1px solid #888;padding:3px 6px;vertical-align:top}.doc-tab th{background:#eee}"+
  ".doc-tab .num{text-align:right;white-space:nowrap}.doc-curta{width:auto}.doc-curta td{border:0;padding:2px 8px}.doc-kv td{border:0;padding:2px 8px}.doc-kv{width:auto}"+
  ".doc-dados{margin:6px 0 12px}.doc-dados td{padding:2px 10px 2px 0}"+
  ".doc-assinaturas{display:flex;flex-wrap:wrap;gap:30px 40px;margin:46px 0 18px;page-break-inside:avoid}.doc-assin-rot{flex-basis:100%;margin-bottom:16px}"+
  ".doc-ass{min-width:240px;flex:1;font-size:10pt}.doc-ass-linha{border-top:1px solid #111;margin-bottom:4px}.doc-ass-nome{font-weight:700}"+
  ".doc-nota{color:#555;font-size:9.5pt}.doc-falta{background:#fde8c8;color:#7a4a00;border-radius:3px;padding:0 3px;font-size:.92em}"+
  ".doc-quebra{page-break-after:always;height:0}.doc-anexo2 tfoot td,.doc-a2-totais td{font-weight:600;background:#f6f6f6}.doc-a2-totais{margin-top:-1px}.doc-a2-fim{break-inside:avoid;page-break-inside:avoid}.doc-logo-tit{width:100%;border-collapse:collapse;margin:0 0 4mm}.doc-logo-tit td{border:1px solid #000;padding:3mm;vertical-align:middle}.doc-lt-logo{width:30%;text-align:center}.doc-lt-logo img{max-width:100%;max-height:22mm;object-fit:contain}.doc-lt-txt{text-align:center;font-weight:700;font-size:13pt}.doc-lum-ip th{text-align:center}.doc-docs-ip{margin-bottom:3mm}.doc-fig{text-align:center;margin:2mm 0 4mm;break-inside:avoid;page-break-inside:avoid}.doc-fig img{max-width:100%;max-height:120mm;object-fit:contain;border:1px solid #ccc}.doc-fig-pdf{margin:0 0 3mm}.doc-fig-pdf img{max-height:250mm}.doc-tab th{white-space:normal}.doc-peq{font-size:8.5pt}.doc-peq td,.doc-peq th{padding:2px 4px}"+
  ".doc-tab tr{page-break-inside:avoid}.doc-tab thead{display:table-header-group}"+
  "@media print{.doc-pagina{padding:0}.doc-falta{background:none;color:transparent;border-bottom:1px solid #111;font-size:0;padding:0 0 0 30mm}@page{size:A4;margin:16mm 14mm}}";
/* Abre o HTML numa janela própria e chama a impressão (Salvar como PDF no navegador). */
function imprimirHTML(titulo,corpo,cssExtra){
  var w=window.open("","_blank");
  if(!w){ toast("O navegador bloqueou a janela de impressão. Libere pop-ups deste site."); return; }
  w.document.open();
  w.document.write('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>'+esc(titulo)+"</title><style>"+CSS_DOC+(cssExtra||"")+"</style></head><body>"+corpo+
    "<script>window.onload=function(){setTimeout(function(){window.print();},250);};<\/script></body></html>");
  w.document.close();
}
var DOCS_SEM_VAOS=["anexo1"];
function viewDocumentos(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"Memorial descritivo, termos de responsabilidade, cartas, laudos e planilhas de custos do Anexo 2, com os dados da obra. Imprima ou salve em PDF.");
  var ms=modelosDocumentos();
  if(!ms.length) return h+'<div class="panel"><div class="empty"><h4>Modelos de documentos não carregados</h4><p>A carga é feita pelo seed do sistema (cadastro documentos).</p></div></div>';
  var semVaos=!(o.trechos||[]).length;
  if(semVaos){ ms=ms.filter(function(m){ return DOCS_SEM_VAOS.indexOf(m.id)>=0; });
    h+='<div class="consist warn"><div><strong>Obra sem vãos lançados</strong><div class="note">Antes do projeto só a carta de viabilidade (Anexo 1) pode ser impressa. Os demais documentos aparecem depois de lançar os vãos, porque usam a lista de materiais e os cálculos.</div></div></div>';
    if(!ms.length) return h; }
  var id=S.docSel&&modeloDocumento(S.docSel)&&ms.some(function(m){ return m.id===S.docSel; })?S.docSel:ms[0].id, edit=!!S.docEditar&&podeEditarObra();
  S.docAtual=id;
  var D=contextoDocumento(o), R=montarDocumento(id,D,edit), grupos=[];
  ms.forEach(function(m){ if(grupos.indexOf(m.grupo)<0) grupos.push(m.grupo); });
  h+='<div class="doc-layout"><div class="panel doc-menu"><div class="panel-b">'+grupos.map(function(g){
      return '<div class="doc-grupo">'+esc(g)+"</div>"+ms.filter(function(m){ return m.grupo===g; }).map(function(m){
        return '<button class="doc-item'+(m.id===id?" on":"")+'" data-doc-sel="'+esc(m.id)+'">'+esc(m.titulo)+"</button>"; }).join(""); }).join("")+
    (semVaos?"":'<div class="doc-grupo">Todos</div><button class="doc-item" id="btnImprimirTodos">Imprimir todos os documentos</button>')+"</div></div><div>";
  h+='<div class="panel" style="margin-bottom:12px"><div class="panel-h"><div><h3>'+esc(R.modelo.titulo)+'</h3><p class="sub">Modelo da aba '+esc(R.modelo.aba||"")+
    ". O texto vem do cadastro Modelos de documentos; os ajustes feitos aqui valem só para esta obra.</p></div>"+
    '<div style="display:flex;gap:8px;flex-wrap:wrap">'+(podeEditarObra()?'<button class="btn ghost sm" id="btnDocEditar">'+(edit?"Concluir ajustes":"Ajustar textos desta obra")+"</button>":"")+
    '<button class="btn primary sm" id="btnDocImprimir">Imprimir ou salvar PDF</button></div></div>';
  if(R.faltas.length) h+='<div class="consist warn" style="margin:0 16px 12px"><div><strong>'+R.faltas.length+" dado"+(R.faltas.length===1?"":"s")+' sem preenchimento</strong><div class="note">'+
    esc(R.faltas.join(", "))+'. Os campos da obra ficam na Folha de dados; medições dos laudos ficam logo abaixo.</div></div></div>';
  // Medições dos laudos.
  var dis=podeEditarObra()?"":" disabled", dd=o.docs||{};
  if(id==="laudo_aterramento"){
    var ps=D.L.postes.filter(function(P){ return P.at; }), at=dd.aterramento||{};
    h+='<div class="panel-b" style="border-top:1px solid var(--line)"><p class="note" style="margin:0 0 8px">Resistência de aterramento medida em campo em cada poste com aterramento (Ω). O laudo só fica completo com todas as medições.</p>'+
      '<div class="doc-medidas">'+ps.map(function(P){ return '<label><span>Poste '+esc(P.id)+' <em>'+esc(P.at)+'</em></span><input type="number" step="any" min="0" data-doc-ater="'+esc(P.id)+'" value="'+(at[P.id]===undefined?"":esc(at[P.id]))+'"'+dis+"></label>"; }).join("")+"</div></div>";
  }
  if(id==="laudo_isolacao"){
    var iso=dd.isolacao||{};
    h+='<div class="panel-b" style="border-top:1px solid var(--line)"><p class="note" style="margin:0 0 8px">Resultado do ensaio de isolação em cada fase dos ramais subterrâneos (Ramal subterrâneo 01 a 04 da folha de dados).</p>'+
      ([o.ramal1,o.ramal2,o.ramal3,o.ramal4].map(function(r,i){ if(!r||!String(r).trim()) return "";
        return '<div class="doc-medidas"><strong style="grid-column:1/-1">Ramal '+esc(r)+"</strong>"+["A","B","C"].map(function(f){ var v=(iso[i+1]||{})[f]||"";
          return '<label><span>Fase '+f+'</span><input type="text" data-doc-iso="'+(i+1)+"|"+f+'" value="'+esc(v)+'" placeholder="ex.: OK"'+dis+"></label>"; }).join("")+"</div>"; }).join("")||'<p class="note">Nenhum ramal subterrâneo na folha de dados.</p>')+"</div>";
  }
  h+="</div>";
  h+='<div class="doc-folha"><div class="doc-pagina">'+R.html+"</div></div></div></div>";
  return h;
}
/* Redesenha depois que o foco já foi para o próximo campo (Tab) e devolve o foco a ele,
   para digitar uma série de valores sem clicar campo a campo. */
var ATRS_FOCO=["data-doc-ater","data-doc-iso","data-cr-item","data-cr-marco","data-cr","data-tg-int"];
function renderMantendoFoco(){
  setTimeout(function(){
    var a=document.activeElement, sel=null;
    if(a) ATRS_FOCO.some(function(k){ if(a.hasAttribute&&a.hasAttribute(k)){ sel="["+k+'="'+String(a.getAttribute(k)).replace(/"/g,'\\"')+'"]'; return true; } return false; });
    render();
    if(sel){ var n=document.querySelector(sel); if(n){ n.focus(); if(n.select&&n.type!=="date") try{ n.select(); }catch(e){} } }
  },0);
}
function ligarDocumentos(){
  var o=S.rascunho; if(!o) return;
  var docs=function(){ o.docs=o.docs||{}; return o.docs; };
  document.querySelectorAll("[data-doc-sel]").forEach(function(b){ b.addEventListener("click",function(){ S.docSel=b.getAttribute("data-doc-sel"); render(); }); });
  var be=document.getElementById("btnDocEditar"); if(be) be.addEventListener("click",function(){ S.docEditar=!S.docEditar; render(); });
  var bi=document.getElementById("btnDocImprimir"); if(bi) bi.addEventListener("click",function(){
    var id=S.docAtual||modelosDocumentos()[0].id, D=contextoDocumento(o), R=montarDocumento(id,D,false);
    imprimirHTML(R.modelo.titulo+" - "+(o.empreendimento||""),'<div class="doc-pagina">'+R.html+"</div>"); });
  var bt=document.getElementById("btnImprimirTodos"); if(bt) bt.addEventListener("click",function(){
    var D=contextoDocumento(o);
    imprimirHTML("Documentos - "+(o.empreendimento||""),modelosDocumentos().map(function(m){ return '<div class="doc-pagina">'+montarDocumento(m.id,D,false).html+"</div>"; }).join('<div class="doc-quebra"></div>')); });
  document.querySelectorAll("[data-doc-editar]").forEach(function(b){ b.addEventListener("click",function(){
    var k=b.getAttribute("data-doc-editar"), box=document.querySelector('[data-doc-bloco="'+k+'"]'); if(!box) return;
    var p=k.split(":"), m=modeloDocumento(p[0])||modelosDocumentos().filter(function(x){ return x.chaveTextos===p[0]; })[0], bl=m&&m.blocos[Number(p[1])]; if(!bl) return;
    var aj=(o.docs&&o.docs.textos)||{}, D=contextoDocumento(o);
    var atual=aj[k]!==undefined?aj[k]:(bl.t==="linhas"?(bl.x||[]).map(function(x){ return aplicarModelo(x,D,[]); }).filter(function(x){ return String(x).trim(); }).join("\n"):aplicarModelo(bl.x,D,[]));
    atual=String(atual).replace(/⟦([^⟧]*)⟧/g,"[$1]");
    box.innerHTML='<textarea class="doc-ta" rows="'+Math.min(14,Math.max(3,Math.ceil(atual.length/90)+atual.split("\n").length))+'">'+esc(atual)+'</textarea>'+
      '<div class="doc-ed-bar"><button class="btn primary sm" data-doc-salvar>Usar este texto nesta obra</button><button class="btn ghost sm" data-doc-cancelar>Cancelar</button></div>';
    box.querySelector("[data-doc-salvar]").addEventListener("click",function(){ var d=docs(); d.textos=d.textos||{}; d.textos[k]=box.querySelector("textarea").value; render(); });
    box.querySelector("[data-doc-cancelar]").addEventListener("click",function(){ render(); });
  }); });
  document.querySelectorAll("[data-doc-modelo]").forEach(function(b){ b.addEventListener("click",function(){
    var d=docs(); if(d.textos){ delete d.textos[b.getAttribute("data-doc-modelo")]; if(!Object.keys(d.textos).length) delete d.textos; } render(); }); });
  document.querySelectorAll("[data-doc-livre]").forEach(function(t){ t.addEventListener("change",function(){
    var p=t.getAttribute("data-doc-livre").split("|"), d=docs(); d.livre=d.livre||{}; d.livre[p[0]]=d.livre[p[0]]||{};
    if(t.value.trim()) d.livre[p[0]][p[1]]=t.value; else delete d.livre[p[0]][p[1]]; render(); }); });
  document.querySelectorAll("[data-doc-ater]").forEach(function(inp){ inp.addEventListener("change",function(){
    var d=docs(); d.aterramento=d.aterramento||{}; var k=inp.getAttribute("data-doc-ater");
    if(inp.value===""||isNaN(Number(inp.value))) delete d.aterramento[k]; else d.aterramento[k]=Number(inp.value); renderMantendoFoco(); }); });
  document.querySelectorAll("[data-doc-iso]").forEach(function(inp){ inp.addEventListener("change",function(){
    var p=inp.getAttribute("data-doc-iso").split("|"), d=docs(); d.isolacao=d.isolacao||{}; d.isolacao[p[0]]=d.isolacao[p[0]]||{};
    if(inp.value.trim()) d.isolacao[p[0]][p[1]]=inp.value.trim(); else delete d.isolacao[p[0]][p[1]]; renderMantendoFoco(); }); });
}
/* Cadastro dos modelos: o texto de cada bloco, com a lista de campos e condições. */
function viewModelosDocumentos(){
  var ms=modelosDocumentos(), ed=can("cad.edit");
  var h='<div class="phead"><div><h2>Modelos de documentos</h2><p class="desc">Texto do memorial, dos termos, das cartas, dos laudos e das planilhas de custos. Vale para as obras que não ajustaram o bloco.</p></div></div>';
  if(!ms.length) return h+'<div class="panel"><div class="empty"><h4>Modelos não carregados</h4><p>Rode o seed do cadastro documentos.</p></div></div>';
  var id=S.modeloSel&&modeloDocumento(S.modeloSel)?S.modeloSel:ms[0].id, m=modeloDocumento(id);
  h+='<div class="doc-layout"><div class="panel doc-menu"><div class="panel-b">'+ms.map(function(x){ return '<button class="doc-item'+(x.id===id?" on":"")+'" data-modelo-sel="'+esc(x.id)+'">'+esc(x.titulo)+"</button>"; }).join("")+"</div></div>";
  h+='<div><div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>'+esc(m.titulo)+'</h3><p class="sub">Aba '+esc(m.aba||"")+". Use {campo} para os dados da obra e {?condição}…{/?} para trechos que só entram em certos casos.</p></div>"+
    (ed?'<button class="btn primary sm" id="btnSalvarModelo">Salvar modelo</button>':"")+'</div><div class="panel-b">';
  var NOMES={timbre:"Cabeçalho da empreiteira (folha timbrada)",tabela:"Tabela calculada",assinatura:"Assinaturas",data:"Local e data",livre:"Texto livre da obra",quebra:"Quebra de página",dados:"Dados da obra"};
  (m.blocos||[]).forEach(function(b,i){
    if(b.t==="vazio") return;
    if(b.t==="p"||b.t==="titulo"||b.t==="h"||b.t==="h2"||b.t==="linhas"||b.t==="data"||b.t==="logoTitulo"){
      var v=b.t==="linhas"?(b.x||[]).join("\n"):b.x;
      h+='<div class="fld" style="margin-bottom:10px"><label>'+({p:"Parágrafo",titulo:"Título",h:"Seção",h2:"Subseção",linhas:"Linhas (uma por linha)",data:"Local e data",logoTitulo:"Cabeçalho: logo da empresa e este texto ao lado"}[b.t])+'</label><textarea data-modelo-bloco="'+i+'" rows="'+
        Math.min(12,Math.max(b.t==="p"?3:1,Math.ceil(String(v).length/110)+String(v).split("\n").length-1))+'"'+(ed?"":" disabled")+">"+esc(v)+"</textarea></div>";
    } else h+='<div class="note" style="margin:0 0 10px;padding:6px 10px;border:1px dashed var(--line);border-radius:6px">'+esc(NOMES[b.t]||b.t)+(b.fonte?" · "+esc(b.fonte):"")+(b.quem?" · "+esc(b.quem.join(", ")):"")+"</div>";
  });
  h+="</div></div>";
  h+='<div class="grid g2" style="gap:14px"><div class="panel"><div class="panel-h"><div><h3>Campos</h3></div></div><div class="tbl-wrap" style="max-height:420px"><table><tbody>'+
    CAMPOS_DOC.map(function(c){ return '<tr><td class="mono">{'+esc(c[0])+"}</td><td>"+esc(c[1])+"</td></tr>"; }).join("")+"</tbody></table></div></div>"+
    '<div class="panel"><div class="panel-h"><div><h3>Condições</h3></div></div><div class="tbl-wrap"><table><tbody>'+
    CONDICOES_DOC.map(function(c){ return '<tr><td class="mono">{?'+esc(c[0])+"}…{/?}</td><td>"+esc(c[1])+"</td></tr>"; }).join("")+
    '<tr><td colspan="2" class="note">Qualquer campo também serve de condição: {?numAtividade}…{/?} só entra quando a obra tem o número da atividade. {!…}…{/!} é o contrário.</td></tr></tbody></table></div></div></div>';
  return h+"</div></div>";
}
async function salvarModeloDocumento(){
  var ms=corpoDados(versaoMaisNova(S.cat.documentos||{items:[]})), id=S.modeloSel&&modeloDocumento(S.modeloSel)?S.modeloSel:(ms.items[0]||{}).id, m=null;
  // A tela mostra o modelo já migrado; grava a partir dele para cada texto cair no seu bloco.
  ms.items=(ms.items||[]).map(function(x){ return JSON.parse(JSON.stringify(migrarModeloDoc(x))); });
  ms.items.forEach(function(x){ if(x.id===id) m=x; }); if(!m) return;
  document.querySelectorAll("[data-modelo-bloco]").forEach(function(t){ var b=m.blocos[Number(t.getAttribute("data-modelo-bloco"))]; if(!b) return;
    b.x=b.t==="linhas"?t.value.split("\n"):t.value; });
  try{
    S.cat.documentos=S.cat.documentos||{items:[]};
    S.cat.documentos.revisao=Object.assign({},S.cat.documentos.revisao||{},{atualizadoEm:new Date().toISOString(),atualizadoPor:S.sess?S.sess.nome||S.sess.login||"":""});
    await gravarCadastro("documentos",function(d){ d.items=ms.items; });
    await Store.registrar("Alterou","Modelos de documentos",m.titulo); toast("Modelo salvo"); render(); }
  catch(e){ toast("Não foi possível salvar: "+e.message); }
}
function ligarModelosDocumentos(){
  document.querySelectorAll("[data-modelo-sel]").forEach(function(b){ b.addEventListener("click",function(){ S.modeloSel=b.getAttribute("data-modelo-sel"); render(); }); });
  var b=document.getElementById("btnSalvarModelo"); if(b) b.addEventListener("click",salvarModeloDocumento);
}

/* ==========================================================================
   CRONOGRAMA FÍSICO-FINANCEIRO (aba CRONOGRAMA FIN. FIS.)

   Itens: serviços (total de serviços dos custos) e cada grupo vencedor da
   cotação, com o total dos materiais do grupo truncado em 2 casas e o
   fornecedor do primeiro material do grupo. Cada item paga valor ÷ parcelas
   do mês da 1ª parcela até o último mês. Parcela contratual = contrato ÷ nº
   de meses com gasto. Datas: pedidos + 14 dias + 30 por mês (a parcela de
   entrada antecipa 30 dias).
   ========================================================================== */
var CRONO_MESES=12;
function cronogramaPadrao(){ return custosPadrao().cronograma||{}; }
function calcularCronograma(o,C){
  C=C||calcularCustos(o);
  var cr=o.cronograma||{}, cp=cronogramaPadrao(), cfgItens=cr.itens||{};
  var entrada=cr.entrada===undefined?(cp.entrada!==false):!!cr.entrada;
  var marcos=(cr.marcos||cp.marcos||[]).slice(0,CRONO_MESES); while(marcos.length<CRONO_MESES) marcos.push("");
  var forn={}; items("precos_referencia").forEach(function(x){ if(x.fornecedor) forn[x.material]=x.fornecedor; });
  // Homologação parte 02: os pedidos saem pelos grupos de pagamento do João (ferragens,
  // postes, trafos, luminárias, cabos primários e secundários, pré-formados, proteção e
  // diversos), não mais pelos grupos de fornecedor da cotação.
  var grupos={};
  C.linhas.forEach(function(x){
    if(!Number(x.l.final)) return;
    var g=x.categoria||categoriaMaterial(x.l.material);
    if(!grupos[g]) grupos[g]={soma:0, fornecedor:forn[x.l.material]||""};
    grupos[g].soma+=x.total;
  });
  var ordem=CATEGORIAS_CRONO.filter(function(g){ return grupos[g]; });
  var it=[{chave:"__servicos", item:"SERVIÇOS", fornecedorPadrao:"REDE ELÉTRICA", valor:C.servicos.total||0}].concat(ordem.map(function(g){
    var v=trunc2(grupos[g].soma); return {chave:g, item:g, nota:NOTA_CATEGORIA[g]||"", fornecedorPadrao:grupos[g].fornecedor, valor:v}; }));
  if(C.assessoriaMateriais&&C.assessoriaMateriais.valor>0)
    it.push({chave:"__assessoria", item:"ASSESSORIA NA COMPRA", nota:num(C.assessoriaMateriais.pct*100,2)+"% dos materiais", fornecedorPadrao:"", valor:C.assessoriaMateriais.valor});
  var mesTot=[]; for(var m=0;m<CRONO_MESES;m++) mesTot.push(0);
  it.forEach(function(x){
    var c=cfgItens[x.chave]||{};
    x.fornecedor=c.fornecedor!==undefined&&c.fornecedor!==null?c.fornecedor:x.fornecedorPadrao;
    x.faturamento=temValor(c.faturamento)?Number(c.faturamento):null;
    x.prazo=temValor(c.prazo)?Number(c.prazo):null;
    x.parcelas=Number(c.parcelas)>0?Math.round(Number(c.parcelas)):null;
    x.inicio=Number(c.inicio)>0?Math.round(Number(c.inicio)):null;
    x.ultimo=x.parcelas&&x.inicio?x.parcelas+x.inicio-1:null;
    x.sugestao=x.parcelas?trunc2(x.valor/x.parcelas):null;
    x.meses=mesTot.map(function(_,i){ var mm=i+1; return (x.ultimo&&mm>=x.inicio&&mm<=x.ultimo)?x.sugestao:0; });
    x.gasto=trunc2(x.meses.reduce(function(s,v){ return s+v; },0));
    x.saldo=x.valor-x.gasto;
    if(x.ultimo&&x.ultimo>CRONO_MESES) x.aviso="As parcelas passam do mês "+CRONO_MESES+".";
    x.meses.forEach(function(v,i){ mesTot[i]+=v; });
  });
  mesTot=mesTot.map(trunc2);
  var contrato=it.reduce(function(s,x){ return s+x.valor; },0);
  var seguidos=0; for(var i=0;i<CRONO_MESES;i++){ if(mesTot[i]) seguidos=i+1; else break; }
  var maxUlt=it.reduce(function(s,x){ return Math.max(s,x.ultimo||0); },0);
  var nParcelas=Math.max(seguidos,Math.min(maxUlt,CRONO_MESES));
  var parcela=nParcelas?trunc2(contrato/nParcelas):0;
  var ativo=mesTot.map(function(v,i){ return !!v&&(!!marcos[i]||nParcelas>=i+1); });
  var base=cr.dataPedidos?new Date(cr.dataPedidos+"T12:00:00"):null;
  var datas=mesTot.map(function(_,i){ if(!base||isNaN(base)) return null; var d=new Date(base.getTime()); d.setDate(d.getDate()+14+30*(i+1)-(entrada?30:0)); return d; });
  return {itens:it, mesTot:mesTot, saldoMes:mesTot.map(function(v,i){ return ativo[i]?trunc2(parcela-v):0; }), pctMes:mesTot.map(function(v){ return parcela?v/parcela:0; }),
    contrato:contrato, nParcelas:nParcelas, parcela:parcela, gastoTotal:trunc2(it.reduce(function(s,x){ return s+x.gasto; },0)),
    saldoContrato:contrato-mesTot.reduce(function(s,v){ return s+v; },0), marcos:marcos, datas:datas, entrada:entrada, ativo:ativo};
}
var MES_CURTO=["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
function mesAno(d){ return d?MES_CURTO[d.getMonth()]+"-"+String(d.getFullYear()).slice(-2):"—"; }
function viewCronograma(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"Pedidos de compra por grupo de pagamento (serviços, ferragens, postes, trafos, luminárias, cabos, pré-formados, proteção e diversos), distribuídos em parcelas mês a mês, com gasto e saldo do contrato. O grupo de cada material vem do cadastro de materiais.");
  if(!(o.trechos||[]).length) return h+'<div class="panel"><div class="empty"><h4>Nenhum vão lançado</h4><p>O cronograma sai da lista de materiais e dos custos.</p></div></div>';
  var K=calcularCronograma(o), cr=o.cronograma||{}, ed=podeEditarObra(), dis=ed?"":" disabled";
  h+='<div class="grid g3" style="margin-bottom:14px">'+
    '<div class="stat line-70"><div class="k">Contrato (materiais'+(K.itens.some(function(x){ return x.chave==="__assessoria"; })?", assessoria":"")+' e serviços)</div><div class="v" style="font-size:22px">'+brl(K.contrato)+'</div><div class="f">soma dos itens abaixo</div></div>'+
    '<div class="stat line-35"><div class="k">Parcela contratual</div><div class="v" style="font-size:22px">'+(K.nParcelas?brl(K.parcela):"—")+'</div><div class="f">'+(K.nParcelas?K.nParcelas+" parcela"+(K.nParcelas===1?"":"s"):"digite parcelas e mês da 1ª parcela")+"</div></div>"+
    '<div class="stat line-10"><div class="k">Saldo do contrato</div><div class="v" style="font-size:22px">'+brl(K.saldoContrato)+'</div><div class="f">gasto programado '+brl(K.gastoTotal)+"</div></div></div>";
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Datas e etapas</h3><p class="sub">Data dos pedidos de compras e parcela de entrada (células G4 e G5). A linha de etapas é a linha 7 da aba.</p></div></div>'+
    '<div class="panel-b"><div class="fgrid">'+
    '<div class="fld c2"><label>Data dos pedidos de compras</label><input type="date" data-cr="dataPedidos" value="'+esc(cr.dataPedidos||"")+'"'+dis+"></div>"+
    '<div class="fld c2"><label>Parcela de entrada</label><select data-cr="entrada"'+dis+'><option value="1"'+(K.entrada?" selected":"")+'>Sim</option><option value="0"'+(K.entrada?"":" selected")+">Não</option></select></div>"+
    "</div></div></div>";
  var mes=function(i){ return '<th class="num crono-mes">'+(i+1)+'<div class="crono-data">'+mesAno(K.datas[i])+"</div></th>"; };
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Cronograma</h3><p class="sub">Digite nº de parcelas e o mês da 1ª parcela de cada item. Cada mês recebe valor ÷ parcelas, truncado em 2 casas.</p></div></div>'+
    '<div class="tbl-wrap" style="max-height:none"><table class="crono"><thead>'+
    '<tr class="crono-marcos"><th colspan="8" style="text-align:right">Etapa do mês</th>'+K.marcos.map(function(m,i){ return '<th><input type="text" data-cr-marco="'+i+'" value="'+esc(m)+'"'+dis+"></th>"; }).join("")+"<th></th><th></th></tr>"+
    "<tr><th>Item</th><th>Fornecedor</th><th class=\"num\">Faturam. mínimo (R$)</th><th class=\"num\">Prazo de entrega (dias)</th><th class=\"num\">Valor do pedido</th><th class=\"num\">Nº de parcelas</th><th class=\"num\">1ª parcela (mês)</th><th class=\"num\">Sugestão de parcela</th>"+
    K.mesTot.map(function(_,i){ return mes(i); }).join("")+'<th class="num">Gasto</th><th class="num">Saldo</th></tr></thead><tbody>'+
    K.itens.map(function(x){ var k=esc(x.chave);
      var n=function(campo,v,w){ return '<input type="number" step="any" min="0" data-cr-item="'+k+"|"+campo+'" value="'+(v===null||v===undefined?"":esc(v))+'"'+dis+' style="width:'+(w||80)+'px;text-align:right">'; };
      return "<tr"+(x.aviso?' class="ajustado"':"")+"><td><strong>"+esc(x.item)+'</strong>'+(x.nota?'<div class="note" style="margin:0;font-size:11px">'+esc(x.nota)+"</div>":"")+(x.aviso?'<div class="note" style="color:var(--alert)">'+esc(x.aviso)+"</div>":"")+'</td><td><input type="text" data-cr-item="'+k+'|fornecedor" value="'+esc(x.fornecedor)+'"'+dis+' style="width:130px"></td>'+
        '<td class="num">'+n("faturamento",x.faturamento,100)+'</td><td class="num">'+n("prazo",x.prazo,64)+'</td><td class="num"><strong>'+num(x.valor,2)+'</strong></td><td class="num">'+n("parcelas",x.parcelas,56)+
        '</td><td class="num"><select data-cr-item="'+k+'|inicio"'+dis+'><option value=""></option>'+K.mesTot.map(function(_,i){ return '<option value="'+(i+1)+'"'+(x.inicio===i+1?" selected":"")+">"+(i+1)+"</option>"; }).join("")+"</select></td>"+
        '<td class="num">'+(x.sugestao===null?"—":num(x.sugestao,2))+"</td>"+x.meses.map(function(v){ return '<td class="num'+(v?" crono-on":"")+'">'+(v?num(v,2):"")+"</td>"; }).join("")+
        '<td class="num">'+num(x.gasto,2)+'</td><td class="num">'+num(x.saldo,2)+"</td></tr>"; }).join("")+
    '</tbody><tfoot><tr class="subtotal-lista"><td colspan="8">Gasto mensal das parcelas (R$)</td>'+K.mesTot.map(function(v){ return '<td class="num">'+(v?num(v,2):"")+"</td>"; }).join("")+'<td class="num">'+num(K.gastoTotal,2)+'</td><td class="num">'+num(K.saldoContrato,2)+"</td></tr>"+
    '<tr><td colspan="8">Saldo mensal em relação à parcela contratual (R$)</td>'+K.saldoMes.map(function(v,i){ return '<td class="num">'+(K.ativo[i]?num(v,2):"")+"</td>"; }).join("")+"<td></td><td></td></tr>"+
    '<tr><td colspan="8">Gasto mensal sobre a parcela contratual (%)</td>'+K.pctMes.map(function(v){ return '<td class="num">'+(v?pct(v,1):"")+"</td>"; }).join("")+"<td></td><td></td></tr></tfoot></table></div></div>";
  return h;
}
function ligarCronograma(){
  var o=S.rascunho; if(!o) return;
  var cr=function(){ o.cronograma=o.cronograma||{}; return o.cronograma; };
  document.querySelectorAll("[data-cr]").forEach(function(inp){ inp.addEventListener("change",function(){
    var k=inp.getAttribute("data-cr"), c=cr();
    if(k==="entrada") c.entrada=inp.value==="1"; else if(inp.value) c[k]=inp.value; else delete c[k]; render(); }); });
  document.querySelectorAll("[data-cr-marco]").forEach(function(inp){ inp.addEventListener("change",function(){
    var c=cr(), K=calcularCronograma(o); c.marcos=K.marcos.slice(); c.marcos[Number(inp.getAttribute("data-cr-marco"))]=inp.value; renderMantendoFoco(); }); });
  document.querySelectorAll("[data-cr-item]").forEach(function(inp){ inp.addEventListener("change",function(){
    var p=inp.getAttribute("data-cr-item").split("|"), c=cr(); c.itens=c.itens||{}; var it=c.itens[p[0]]=c.itens[p[0]]||{};
    if(p[1]==="fornecedor") it.fornecedor=inp.value;
    else if(inp.value===""||isNaN(Number(inp.value))) delete it[p[1]]; else it[p[1]]=Number(inp.value);
    if(!Object.keys(it).length) delete c.itens[p[0]];
    renderMantendoFoco(); }); });
}

/* ==========================================================================
   EXPORTAÇÃO: Excel (.xlsx) com as abas da obra e PDF de cada aba

   O .xlsx é montado aqui mesmo (zip sem compressão), sem biblioteca externa.
   O PDF sai pela impressão do navegador ("Salvar como PDF").
   ========================================================================== */
var CRC_TAB=null;
function crc32(b){
  if(!CRC_TAB){ CRC_TAB=[]; for(var n=0;n<256;n++){ var c=n; for(var k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; CRC_TAB[n]=c>>>0; } }
  var crc=0xFFFFFFFF; for(var i=0;i<b.length;i++) crc=CRC_TAB[(crc^b[i])&0xFF]^(crc>>>8); return (crc^0xFFFFFFFF)>>>0;
}
function zipSemCompressao(arquivos,tipo){
  var enc=new TextEncoder(), partes=[], central=[], off=0;
  arquivos.forEach(function(f){
    var nome=enc.encode(f.nome), d=typeof f.dados==="string"?enc.encode(f.dados):f.dados, crc=crc32(d);
    var lh=new DataView(new ArrayBuffer(30));
    lh.setUint32(0,0x04034b50,true); lh.setUint16(4,20,true); lh.setUint16(6,0x0800,true); lh.setUint16(8,0,true); lh.setUint16(10,0,true); lh.setUint16(12,0x21,true);
    lh.setUint32(14,crc,true); lh.setUint32(18,d.length,true); lh.setUint32(22,d.length,true); lh.setUint16(26,nome.length,true); lh.setUint16(28,0,true);
    partes.push(new Uint8Array(lh.buffer),nome,d);
    var ch=new DataView(new ArrayBuffer(46));
    ch.setUint32(0,0x02014b50,true); ch.setUint16(4,20,true); ch.setUint16(6,20,true); ch.setUint16(8,0x0800,true); ch.setUint16(10,0,true); ch.setUint16(12,0,true); ch.setUint16(14,0x21,true);
    ch.setUint32(16,crc,true); ch.setUint32(20,d.length,true); ch.setUint32(24,d.length,true); ch.setUint16(28,nome.length,true);
    ch.setUint16(30,0,true); ch.setUint16(32,0,true); ch.setUint16(34,0,true); ch.setUint16(36,0,true); ch.setUint32(38,0,true); ch.setUint32(42,off,true);
    central.push(new Uint8Array(ch.buffer),nome);
    off+=30+nome.length+d.length;
  });
  var tamC=central.reduce(function(s,x){ return s+x.length; },0);
  var fim=new DataView(new ArrayBuffer(22));
  fim.setUint32(0,0x06054b50,true); fim.setUint16(8,arquivos.length,true); fim.setUint16(10,arquivos.length,true); fim.setUint32(12,tamC,true); fim.setUint32(16,off,true);
  return new Blob(partes.concat(central,[new Uint8Array(fim.buffer)]),{type:tipo||"application/zip"});
}
function xmlEsc(s){ return String(s).replace(/[&<>"]/g,function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]; }).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,""); }
function colLetra(i){ var s=""; i++; while(i>0){ var m=(i-1)%26; s=String.fromCharCode(65+m)+s; i=Math.floor((i-1)/26); } return s; }
/* aba = {nome, colunas:[{t, w, f:"2"|"0"|"4"}], linhas:[[...]], totais:[[...]]}; linha que começa com {secao:"…"} vira faixa. */
function xlsxPlanilha(aba){
  var cols=aba.colunas, r=1, x=[];
  var cel=function(c,v,s){ var ref=colLetra(c)+r;
    if(v===null||v===undefined||v==="") return s?'<c r="'+ref+'" s="'+s+'"/>':"";
    if(typeof v==="number"&&isFinite(v)) return '<c r="'+ref+'"'+(s?' s="'+s+'"':"")+"><v>"+Number(v.toPrecision(15))+"</v></c>";
    return '<c r="'+ref+'" t="inlineStr"'+(s?' s="'+s+'"':"")+'><is><t xml:space="preserve">'+xmlEsc(v)+"</t></is></c>"; };
  var estilo=function(c,neg){ var f=cols[c]&&cols[c].f; return neg?(f==="2"?5:(f==="0"?6:(f==="4"?7:1))):(f==="2"?2:(f==="0"?3:(f==="4"?4:0))); };
  x.push('<row r="1">'+cols.map(function(c,i){ return cel(i,c.t,1); }).join("")+"</row>");
  (aba.linhas||[]).forEach(function(l){ r++;
    if(l&&l.secao!==undefined){ x.push('<row r="'+r+'">'+cel(0,l.secao,1)+"</row>"); return; }
    x.push('<row r="'+r+'">'+l.map(function(v,i){ return cel(i,v,estilo(i,false)); }).join("")+"</row>"); });
  (aba.totais||[]).forEach(function(l){ r++; x.push('<row r="'+r+'">'+l.map(function(v,i){ return cel(i,v,estilo(i,true)); }).join("")+"</row>"); });
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    "<cols>"+cols.map(function(c,i){ return '<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+(c.w||14)+'" customWidth="1"/>'; }).join("")+"</cols>"+
    "<sheetData>"+x.join("")+"</sheetData></worksheet>";
}
function nomeAbaXlsx(n,usados){ var b=String(n).replace(/[\[\]\*\?\/\\:]/g," ").slice(0,31)||"Aba", s=b, k=2; while(usados[s.toLowerCase()]){ s=b.slice(0,28)+" "+k++; } usados[s.toLowerCase()]=1; return s; }
function gerarXlsx(abas){
  var usados={}, nomes=abas.map(function(a){ return nomeAbaXlsx(a.nome,usados); });
  var arq=[
    {nome:"[Content_Types].xml",dados:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+
      abas.map(function(_,i){ return '<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join("")+"</Types>"},
    {nome:"_rels/.rels",dados:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
    {nome:"xl/workbook.xml",dados:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+
      nomes.map(function(n,i){ return '<sheet name="'+xmlEsc(n)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>'; }).join("")+"</sheets></workbook>"},
    {nome:"xl/_rels/workbook.xml.rels",dados:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+
      abas.map(function(_,i){ return '<Relationship Id="rId'+(i+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>'; }).join("")+
      '<Relationship Id="rId'+(abas.length+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'},
    {nome:"xl/styles.xml",dados:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
      '<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="#,##0.0000"/></numFmts>'+
      '<fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts>'+
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>'+
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
      '<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/>'+
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>'+
      '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="2" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>'+
      '<xf numFmtId="3" fontId="1" fillId="2" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/><xf numFmtId="165" fontId="1" fillId="2" borderId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/></cellXfs>'+
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'}
  ].concat(abas.map(function(a,i){ return {nome:"xl/worksheets/sheet"+(i+1)+".xml",dados:xlsxPlanilha(a)}; }));
  return zipSemCompressao(arq,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}
function baixarArquivo(blob,nome){
  var a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=nome; document.body.appendChild(a); a.click();
  setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); },1500);
}
function nomeArquivoObra(o,sufixo){ return (String(o.empreendimento||"obra").normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/[^A-Za-z0-9]+/g,"-").replace(/^-|-$/g,"")||"obra")+"-"+sufixo; }
/* As abas da obra em tabelas, para o Excel e para o PDF. rota diz de qual aba do sistema cada uma sai. */
function relatoriosObra(o){
  return relatoriosTodos(o).filter(function(r){ return abaNoEscopo(o,r.rota); });
}
function relatoriosTodos(o){
  var R=[], vazio=!(o.trechos||[]).length;
  var fd=[]; FD.forEach(function(sec){ fd.push({secao:sec.titulo}); sec.campos.forEach(function(c){
    if(c.verSe&&!c.verSe(o)) return; var v=o[c.k];
    if(c.tipo==="imagem") v=!figurasDe(v).length?"":(o[c.k+"Pdf"]?"PDF anexado ("+o[c.k+"Pdf"]+")":"imagem anexada");
    if(c.tipo==="ligacao"&&v) v=nomeLigacao(v); if(c.tipo==="date"&&v) v=dataBR(v);
    fd.push([c.l,v===undefined||v===null?"":(typeof v==="number"?v:String(v))]); }); });
  R.push({rota:"folha",nome:"Folha de dados",colunas:[{t:"Campo",w:58},{t:"Valor",w:60}],linhas:fd});
  R.push({rota:"topologia",nome:"Pontos",colunas:[{t:"Ponto",w:10},{t:"Tipo",w:10},{t:"Cons. tipo 1",w:12,f:"0"},{t:"Cons. tipo 2",w:12,f:"0"},{t:"Lum. tipo 1",w:12,f:"0"},{t:"Lum. tipo 2",w:12,f:"0"},{t:"Carga especial (kVA)",w:18,f:"2"}],
    linhas:(o.pontos||[]).map(function(p){ return [String(p.id),p.tipoPonto==="FT"?"FT":"Poste",Number(p.consT1)||0,Number(p.consT2)||0,Number(p.lumT1)||0,Number(p.lumT2)||0,Number(p.cargaEspecial)||0]; })});
  R.push({rota:"topologia",nome:"Vãos",colunas:[{t:"De",w:8},{t:"Para",w:8},{t:"Comprimento (m)",w:16,f:"2"},{t:"Classificação",w:26},{t:"Bitola",w:10},{t:"Transformador",w:14}],
    linhas:(o.trechos||[]).map(function(t,i){ return [String(t.de||""),String(t.para||""),Number(t.comprimento)||0,NOME_CLASSE[t.classificacao]||t.classificacao||"",t.bitola==="auto"?"Automática ("+bitolaVao(o,t,i)+")":(t.bitola?String(t.bitola):""),t.trafo||""]; })});
  if(vazio) return R;
  (o.trafos||[]).forEach(function(tr,i){
    var c=calcularCircuito(o,tr.id);
    R.push({rota:"queda",nome:"Queda TR-"+numeroTrafo(tr,i),colunas:[{t:"Trecho",w:12},{t:"Pontos",w:30},{t:"Comprimento (m)",w:14,f:"2"},{t:"Bitola",w:9},{t:"Carga local (kVA)",w:15,f:"4"},{t:"Carga jusante (kVA)",w:16,f:"4"},
      {t:"Momento (kVA×hm)",w:16,f:"4"},{t:"Coeficiente",w:12,f:"4"},{t:"Queda (%)",w:11,f:"4"},{t:"Queda acumulada (%)",w:18,f:"4"},{t:"Corrente (A)",w:12,f:"2"},{t:"Limite (%)",w:11,f:"2"},{t:"Situação",w:22}],
      linhas:c.trechos.map(function(g){ return [g.designacao,g.pontos.join(" - "),g.comprimento,g.bitola?String(g.bitola):"",g.cargaLocal,g.cargaJusante,g.momento,g.coef,g.queda,g.quedaAcumulada,g.corrente||0,g.limite,
        g.excedeQueda?"queda acima do limite":(g.excedeCorrente?"corrente acima do cabo":"ok")]; })});
  });
  var E=calcularEsforcos(o);
  R.push({rota:"esforco",nome:"Esforço mecânico",colunas:[{t:"Poste",w:8},{t:"Altura (m)",w:10,f:"0"},{t:"Resultante (daN)",w:15,f:"2"},{t:"Poste escolhido",w:14},{t:"Estrutura primária",w:18},{t:"Estrutura secundária",w:18},{t:"Equipamento",w:12},{t:"Elo",w:7},{t:"Faixa",w:7},{t:"Regra",w:60}],
    linhas:E.postes.map(function(r){ return [String(r.id),Number(r.altura)||"",Number(r.R)||0,r.nome||"",r.estruturaPrim||"",r.estruturaSec||"",r.equipamento||"",r.elo||"",r.faixa||"",r.regra||""]; })});
  var CI=calcularCintas(o), cl=[];
  CI.postes.forEach(function(x){ (x.cintas.chaves||[]).forEach(function(k){
    cl.push([String(x.esforco.id),x.cintas.poste||"",k.tipo,k.estrutura||"",(k.cintas||[]).map(function(c){ return c.posicao+" mm: Ø "+c.diametro+" → cinta "+c.cinta; }).join("; "),
      Object.keys(k.suportes||{}).map(function(d){ return k.suportes[d]+"× suporte Ø "+d; }).join("; ")]); });
    (x.cintas.alertas||[]).forEach(function(a){ cl.push([String(x.esforco.id),x.cintas.poste||"","Alerta","",a,""]); }); });
  R.push({rota:"cintasobra",nome:"Cintas e suporte",colunas:[{t:"Poste",w:8},{t:"Tipo",w:9},{t:"Item",w:26},{t:"Estrutura",w:16},{t:"Cintas (posição, diâmetro, cinta)",w:70},{t:"Suportes",w:22}],linhas:cl});
  var L=calcularLista(o), C=calcularCustos(o,L), ll=[];
  SECOES_LISTA.forEach(function(sec){ var ls=C.linhas.filter(function(x){ return x.l.secao===sec&&(Number(x.l.final)||Number(x.l.cotacao)); }); if(!ls.length) return;
    ll.push({secao:sec}); ls.forEach(function(x){ ll.push((L.padrao?[x.l.codigo||""]:[]).concat([x.l.descricao,x.l.unidade||"",Number(x.l.final)||0,Number(x.l.ajuste)||0,Number(x.l.cotacao)||0,x.unit||0,x.categoria||"",x.total||0])); }); });
  // Lista no padrão Elektro: o código da Elektro na primeira coluna.
  var pre=L.padrao?[{t:"Código Elektro",w:14}]:[], vz=L.padrao?[""]:[];
  R.push({rota:"lista",nome:"Lista de materiais",colunas:pre.concat([{t:"Descrição",w:60},{t:"Un.",w:6},{t:"Qtd. de projeto",w:14,f:"q"},{t:"Ajuste",w:9,f:"q"},{t:"Qtd. p/ cotação",w:14,f:"q"},{t:"Valor unit. (R$)",w:14,f:"2"},{t:"Grupo de pagamento",w:18},{t:"Valor total (R$)",w:16,f:"2"}]),
    linhas:ll,totais:secoesVisiveis(C.linhas,C.L&&C.L.semIP).map(function(s){ return vz.concat(["Subtotal "+s.toLowerCase(),"","","","","","",C.subtotais[s]||0]); }).concat([vz.concat(["Total de materiais","","","","","","",C.materiais])])});
  var sv=C.servicos, op=C.operacionais;
  R.push({rota:"custos",nome:"Custos e resultado",colunas:[{t:"Item",w:48},{t:"Valor (R$)",w:18,f:"2"},{t:"% do total de serviços",w:22}],
    linhas:[["Total de materiais",C.materiais,""]].concat(C.assessoriaMateriais.valor?[["Assessoria na compra de materiais",C.assessoriaMateriais.valor,num(C.assessoriaMateriais.pct*100,2)+"% dos materiais"]]:[]).concat([["Total de serviços",sv.total||0,""],["Valor do contrato",C.contrato,""],
      ["N.F. projeto",sv.nfProjeto,pct(sv.pctAssessoria)],["Impostos do projeto",-sv.totalProjeto,""],["N.F. mão de obra",sv.nfMaoDeObra,pct(sv.pctMaoDeObra)],["Impostos da mão de obra (com INSS)",-sv.totalMaoDeObra,""],
      ["N.F. revenda de materiais",sv.nfRevenda,pct(sv.pctMateriais)],["Impostos da revenda",-sv.totalRevenda,""],["N.F. de entrada de materiais",-(sv.entradaMateriais||0),""],
      ["Custos operacionais",-op.total,""],["  Mão de obra ("+op.nPostes+" postes)",op.maoDeObra,""],["  Combustível",op.combustivel,""],["  Pedágio",op.pedagio,""],["  Manutenção do veículo",op.manutencao,""],
      ["  Refeições",op.refeicao,""],["  Hotel",op.hotel,""],["  Aluguel",op.aluguel,""]]),
    totais:[["Resultado líquido",C.resultado===null?"":C.resultado,C.margem===null||C.margem===undefined?"":pct(C.margem)],["Valor do contrato por poste",C.contratoPorPoste===null?"":C.contratoPorPoste,""]]});
  // Análises da homologação parte 02: curva ABC, custo por estrutura e custo por metro de circuito.
  R.push({rota:"custos",nome:"Curva ABC",colunas:[{t:"Nº",w:6,f:"0"},{t:"Material",w:58},{t:"Qtd.",w:10,f:"q"},{t:"Preço (R$)",w:13,f:"2"},{t:"Valor (R$)",w:15,f:"2"},{t:"% do valor",w:11},{t:"% acumulado",w:12},{t:"Classe",w:8}],
    linhas:C.abc.itens.map(function(y,i){ return [i+1,y.x.l.descricao,y.x.qtd,y.x.unit,y.x.total,pct(y.pct,2),pct(y.acum,2),y.classe]; }),
    totais:["A","B","C"].map(function(k){ var r=C.abc.resumo[k]; return ["","Classe "+k+": "+r.n+" itens","","",r.valor,C.abc.total?pct(r.valor/C.abc.total,1):"","",""]; })});
  var Ex=custosEstruturas(C), Mx=custoPorMetro(C,Ex);
  R.push({rota:"custos",nome:"Custo por estrutura",colunas:[{t:"Estrutura",w:20},{t:"Grupo da composição",w:34},{t:"Qtd. na obra",w:12,f:"0"},{t:"Custo por estrutura (R$)",w:20,f:"2"},{t:"Total (R$)",w:16,f:"2"},{t:"Materiais sem preço",w:18,f:"0"}],
    linhas:[].concat.apply([],Ex.grupos.map(function(g){ return [{secao:g.nome+" · "+brl(g.total)}].concat(g.itens.map(function(x){ return [x.estrutura,x.grupo,x.n,x.unit,x.total,x.semPreco]; })); })),
    totais:[["Total das estruturas","","","",Ex.total,""]]});
  R.push({rota:"custos",nome:"Custo por metro",colunas:[{t:"Circuito",w:56},{t:"Metros na obra",w:14,f:"0"},{t:"Cabo (R$/m)",w:14,f:"2"},{t:"Estruturas (R$/m)",w:16,f:"2"},{t:"Total (R$/m)",w:14,f:"2"}],
    linhas:[Mx.primario].concat(Mx.secundario).map(function(x){ return [x.circuito,x.metros,x.caboM===null?"":x.caboM,x.estrM===null?"":x.estrM,x.totalM===null?"":x.totalM]; })});
  var T=calcularTags(o,L);
  R.push({rota:"tags",nome:"TAGs do projeto",colunas:[{t:"Poste",w:8},{t:"TAG do transformador",w:44},{t:"TAG do poste",w:34},{t:"TAG da IP",w:14},{t:"Faseam.",w:9},{t:"E.M.",w:22},{t:"Q.T.",w:12},{t:"Lig.",w:10}],
    linhas:T.linhas.map(function(x){ return [x.id,x.trafo,x.poste,x.ip,x.fase,x.em,x.qt,x.lig]; }).concat(T.quadros.length?[{secao:"Quadro do ponto de interligação"}]:[]).concat(
      [].concat.apply([],T.quadros.map(function(q){ return q.linhas.map(function(l){ return ["",l]; }); })))});
  var K=calcularCronograma(o,C);
  R.push({rota:"cronograma",nome:"Cronograma",colunas:[{t:"Item",w:18},{t:"Fornecedor",w:16},{t:"Faturam. mínimo",w:14,f:"2"},{t:"Prazo (dias)",w:11,f:"0"},{t:"Valor do pedido",w:15,f:"2"},{t:"Parcelas",w:9,f:"0"},{t:"1ª parcela (mês)",w:14,f:"0"}].concat(
      K.mesTot.map(function(_,i){ return {t:"Mês "+(i+1)+" ("+mesAno(K.datas[i])+")"+(K.marcos[i]?" "+K.marcos[i]:""),w:14,f:"2"}; })).concat([{t:"Gasto",w:14,f:"2"},{t:"Saldo",w:14,f:"2"}]),
    linhas:K.itens.map(function(x){ return [x.item,x.fornecedor,x.faturamento===null?"":x.faturamento,x.prazo===null?"":x.prazo,x.valor,x.parcelas||"",x.inicio||""].concat(x.meses.map(function(v){ return v||""; })).concat([x.gasto,x.saldo]); }),
    totais:[["Gasto mensal (R$)","","","",K.contrato,"",""].concat(K.mesTot.map(function(v){ return v||""; })).concat([K.gastoTotal,K.saldoContrato]),
      ["Parcela contratual (R$)","","","",K.parcela||"",K.nParcelas||"",""]]});
  R.push({rota:"validacao",nome:"Validação",colunas:[{t:"Nível",w:9},{t:"Aba",w:20},{t:"Onde",w:30},{t:"O que conferir",w:90}],
    linhas:validarObraCompleta(o).map(function(x){ return [x.nivel,NOME_ABA[x.aba]||x.aba,x.local,x.msg]; })});
  return R;
}
function exportarExcelObra(){
  var o=S.rascunho; if(!o) return;
  try{ baixarArquivo(gerarXlsx(relatoriosObra(o)),nomeArquivoObra(o,"GPO.xlsx")); toast("Planilha gerada"); }
  catch(e){ toast("Não foi possível gerar a planilha: "+e.message); }
}
function htmlRelatorio(a){
  var fmt=function(v,c){ if(v===null||v===undefined||v==="") return ""; if(typeof v==="number") return c&&c.f==="q"?fmtQtd(v):c&&c.f==="0"?num(v,0):(c&&c.f==="4"?num(v,4):(c&&c.f==="2"?num(v,2):num(v))); return esc(v); };
  return '<h2 class="doc-h">'+esc(a.nome)+'</h2><table class="doc-tab"><thead><tr>'+a.colunas.map(function(c){ return "<th"+(c.f?' class="num"':"")+">"+esc(c.t)+"</th>"; }).join("")+"</tr></thead><tbody>"+
    (a.linhas||[]).map(function(l){ if(l&&l.secao!==undefined) return '<tr><td colspan="'+a.colunas.length+'"><strong>'+esc(l.secao)+"</strong></td></tr>";
      return "<tr>"+l.map(function(v,i){ return "<td"+(a.colunas[i]&&a.colunas[i].f?' class="num"':"")+">"+fmt(v,a.colunas[i])+"</td>"; }).join("")+"</tr>"; }).join("")+
    "</tbody>"+((a.totais||[]).length?"<tfoot>"+a.totais.map(function(l){ return "<tr>"+l.map(function(v,i){ return "<td"+(a.colunas[i]&&a.colunas[i].f?' class="num"':"")+"><strong>"+fmt(v,a.colunas[i])+"</strong></td>"; }).join("")+"</tr>"; }).join("")+"</tfoot>":"")+"</table>";
}
function imprimirAbaObra(){
  var o=S.rascunho; if(!o) return;
  if(S.route==="queda") return imprimirQuedaObra(o);
  if(S.route==="esforco") return imprimirEsforcoObra(o);
  var R=relatoriosObra(o), sel=R.filter(function(a){ return a.rota===S.route; });
  if(!sel.length) sel=R;
  var titulo=(o.empreendimento||"Obra")+" - "+(ABAS_OBRA.filter(function(a){ return a.r===S.route; })[0]||{l:""}).l;
  var largo=sel.some(function(a){ return a.colunas.length>8; });
  imprimirHTML(titulo,'<div class="doc-pagina" style="max-width:none"><h1 class="doc-titulo">'+esc(o.empreendimento||"Obra")+'</h1><p class="doc-nota" style="text-align:center">'+esc(nomeMunicipio(o.municipio)+(o.uf?" - "+o.uf:""))+" · emitido em "+esc(new Date().toLocaleDateString("pt-BR"))+"</p>"+
    sel.map(htmlRelatorio).join('<div class="doc-quebra"></div>')+"</div>",largo?"@page{size:A4 landscape;margin:10mm}.doc-tab{font-size:8.5pt}":"");
}

/* ==========================================================================
   IMPRESSÃO DA QUEDA DE TENSÃO E DO ESFORÇO MECÂNICO

   Nos modelos do João (homologação, parte 01): a queda sai uma folha por
   transformador, como o formulário do CAD, com croqui do circuito; o esforço
   sai no quadro colorido por bitola. As duas levam o cabeçalho com os dados
   da obra. Só apresentação: os números são os da tela, saídos de
   calcularCircuito, demandaTrafo e calcularEsforcos, sem conta nova.
   ========================================================================== */
function timbreEmpreiteira(o){
  if(!o||o.impressao!=="Folha timbrada") return "";
  var logo=/^data:image\//.test(o.logoEmp||"")?'<img class="doc-timbre-logo" src="'+esc(o.logoEmp)+'" alt="">':"";
  return '<div class="doc-timbre'+(logo?" com-logo":"")+'">'+logo+'<div class="doc-timbre-txt"><strong>'+esc(o.empreiteira||"")+"</strong><div>"+esc([("Rua "+(o.ruaEmp||"")+" "+(o.numEmp||"")).trim(),o.bairroEmp?"Bairro "+o.bairroEmp:"",
    [nomeMunicipio(o.munEmp),o.ufEmp].filter(Boolean).join("-"),o.cepEmp?"CEP "+o.cepEmp:"",o.emailEmp?"E-mail "+o.emailEmp:"",o.telEmp?"Telefone(s) "+o.telEmp:""].filter(function(x){ return x&&x!=="Rua"; }).join(", "))+"</div></div></div>";
}
/* Figuras do Anexo 3 em PDF (16/12): cada página escolhida vira uma imagem JPEG guardada
   na obra, separadas por quebra de linha no mesmo campo, e o nome do arquivo e as páginas
   ficam em <campo>Pdf. O resto do sistema continua trabalhando com imagem. O PDF.js
   (Mozilla, Apache 2.0) fica em assets/vendor/pdfjs e só carrega quando alguém escolhe um PDF. */
var PDFJS_DIR="/assets/vendor/pdfjs/", PDF_MAX_PAG=4, PDF_LIMITE=2600000;
function figurasDe(v){ return String(v||"").split("\n").filter(function(u){ return /^data:image\//.test(u); }); }
function ehPdf(f){ return /pdf$/i.test(f.type||"")||/\.pdf$/i.test(f.name||""); }
function carregarPdfJs(pronto){
  if(window.pdfjsLib&&window.pdfjsLib.getDocument) return pronto(window.pdfjsLib);
  var s=document.createElement("script"); s.src=PDFJS_DIR+"pdf.min.js";
  s.onload=function(){ var L=window.pdfjsLib; if(!L||!L.getDocument) return pronto(null);
    L.GlobalWorkerOptions.workerSrc=PDFJS_DIR+"pdf.worker.min.js"; pronto(L); };
  s.onerror=function(){ pronto(null); };
  document.head.appendChild(s);
}
function abrirPdf(arquivo,pronto){
  carregarPdfJs(function(L){
    if(!L) return pronto(null,"Não foi possível carregar o leitor de PDF. Atualize a página e tente de novo.");
    var leitor=new FileReader();
    leitor.onerror=function(){ pronto(null,"Não foi possível ler esse PDF."); };
    leitor.onload=function(){
      // isEvalSupported:false: o PDF não executa código ao desenhar as fontes.
      L.getDocument({data:new Uint8Array(leitor.result),isEvalSupported:false}).promise.then(function(doc){ pronto(doc); },
        function(e){ pronto(null,/Password/i.test(e&&e.name||"")?"Esse PDF tem senha. Tire a senha e escolha de novo.":"Não foi possível ler esse PDF."); });
    };
    leitor.readAsArrayBuffer(arquivo);
  });
}
function paginaPdfEmCanvas(doc,n,larg,pronto){
  doc.getPage(n).then(function(pg){
    var v1=pg.getViewport({scale:1}), vp=pg.getViewport({scale:Math.min(4,larg/v1.width)});
    var cv=document.createElement("canvas"); cv.width=Math.max(1,Math.round(vp.width)); cv.height=Math.max(1,Math.round(vp.height));
    var cx=cv.getContext("2d"); cx.fillStyle="#fff"; cx.fillRect(0,0,cv.width,cv.height);
    pg.render({canvasContext:cx,viewport:vp}).promise.then(function(){ pronto(cv); },function(){ pronto(null); });
  },function(){ pronto(null); });
}
/* Página A4 com 1240 px de largura (150 dpi). Se o campo passar de ~2,6 MB, refaz mais leve. */
function paginasPdfEmImagens(doc,paginas,pronto){
  var tent=[[1240,0.82],[1100,0.66],[960,0.55]], t=0;
  (function tentar(){
    var out=[], i=0, larg=tent[t][0], q=tent[t][1];
    (function prox(){
      if(i<paginas.length) return paginaPdfEmCanvas(doc,paginas[i],larg,function(cv){
        if(!cv) return pronto(null,"Não foi possível converter a página "+paginas[i]+" do PDF.");
        out.push(cv.toDataURL("image/jpeg",q)); i++; prox(); });
      if(out.join("").length>PDF_LIMITE){
        if(++t<tent.length) return tentar();
        return pronto(null,"O PDF ficou pesado demais para guardar na obra. Escolha menos páginas.");
      }
      pronto(out);
    })();
  })();
}
/* Com mais de uma página, pergunta quais entram no Anexo 3 (cada uma sai numa folha). */
function escolherPaginasPdf(doc,nome,pronto){
  var n=doc.numPages, mostra=Math.min(n,60), ini=n<=PDF_MAX_PAG;
  if(n===1) return pronto([1]);
  var cel="";
  for(var i=1;i<=mostra;i++)
    cel+='<label style="display:flex;flex-direction:column;align-items:center;gap:6px;cursor:pointer;font-size:12.5px">'+
      '<canvas data-pdf-mini="'+i+'" style="width:110px;border:1px solid var(--line);border-radius:4px;background:#fff"></canvas>'+
      '<span><input type="checkbox" data-pdf-pag="'+i+'"'+(ini||i===1?" checked":"")+'> Página '+i+"</span></label>";
  var bg=modal("Páginas do PDF",'<p class="note" style="margin:0 0 12px">'+esc(nome)+" tem "+n+" páginas. Marque as que entram no Anexo 3, até "+PDF_MAX_PAG+
    ". Cada página sai numa folha do documento."+(n>mostra?" Aparecem as "+mostra+" primeiras.":"")+"</p>"+
    '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:14px;max-height:60vh;overflow:auto;padding:4px">'+cel+"</div>",
    function(b){
      var sel=[].slice.call(b.querySelectorAll("[data-pdf-pag]")).filter(function(x){ return x.checked; }).map(function(x){ return Number(x.getAttribute("data-pdf-pag")); });
      if(!sel.length){ toast("Marque pelo menos uma página."); return false; }
      if(sel.length>PDF_MAX_PAG){ toast("Marque no máximo "+PDF_MAX_PAG+" páginas."); return false; }
      pronto(sel);
    },"Usar as páginas marcadas");
  var cvs=[].slice.call(bg.querySelectorAll("[data-pdf-mini]")), k=0;
  (function mini(){
    if(k>=cvs.length||!document.body.contains(bg)) return;
    var alvo=cvs[k++];
    paginaPdfEmCanvas(doc,Number(alvo.getAttribute("data-pdf-mini")),220,function(cv){
      if(cv){ alvo.width=cv.width; alvo.height=cv.height; alvo.getContext("2d").drawImage(cv,0,0); }
      mini(); });
  })();
}
/* Reduz a imagem escolhida para caber em larg x alt (sem aumentar) e devolve
   em data URL: PNG, que guarda o fundo transparente; JPG se o PNG ficar grande. */
function reduzirImagem(arquivo,larg,alt,pronto,jpeg){
  var leitor=new FileReader();
  leitor.onerror=function(){ pronto(null); };
  leitor.onload=function(){
    var im=new Image();
    im.onerror=function(){ pronto(null); };
    im.onload=function(){
      var w=im.naturalWidth||im.width, h=im.naturalHeight||im.height;
      if(!w||!h) return pronto(null);
      var f=Math.min(1,larg/w,alt/h), cv=document.createElement("canvas");
      cv.width=Math.max(1,Math.round(w*f)); cv.height=Math.max(1,Math.round(h*f));
      var cx=cv.getContext("2d"); cx.drawImage(im,0,0,cv.width,cv.height);
      var url=jpeg?"":cv.toDataURL("image/png");
      if(jpeg||url.length>250000){
        var cv2=document.createElement("canvas"); cv2.width=cv.width; cv2.height=cv.height;
        var c2=cv2.getContext("2d"); c2.fillStyle="#fff"; c2.fillRect(0,0,cv2.width,cv2.height); c2.drawImage(cv,0,0);
        url=cv2.toDataURL("image/jpeg",jpeg?0.8:0.88);
      }
      pronto(url);
    };
    im.src=leitor.result;
  };
  leitor.readAsDataURL(arquivo);
}
/* Cabeçalho com os dados da obra, comum à queda e ao esforço. */
function dadosObraImpressao(o){
  var mi=municipioInfo(o.municipio);
  var rt=[o.respTecnico,o.registroRT?(o.conselhoRT||"CREA")+" "+o.registroRT:""].filter(Boolean).join(" · ");
  return [["Obra",o.empreendimento],["Endereço",enderecoObra(o)],
    ["Cliente",o.cliente],["Concessionária",(mi&&mi.concessionaria)||o.concessionaria],
    ["Nº do projeto",o.numeroProjeto],["Tipo de projeto",o.tipoProjeto],
    ["Responsável técnico",rt],[docResp(o)+" nº",o.trt]];
}
function htmlDadosObra(o,extra){
  var d=dadosObraImpressao(o).concat(extra||[]), h="";
  var cel=function(x){ return x?'<td class="imp-rot">'+esc(x[0])+'</td><td class="imp-val">'+(x[1]!==undefined&&x[1]!==null&&x[1]!==""?esc(x[1]):"")+"</td>":"<td></td><td></td>"; };
  for(var i=0;i<d.length;i+=2) h+="<tr>"+cel(d[i])+cel(d[i+1])+"</tr>";
  return '<table class="imp-dados"><tbody>'+h+"</tbody></table>";
}
function tituloImpressao(titulo,folha,data){
  return '<table class="imp-tit"><tbody><tr><td class="imp-tit-n">'+esc(titulo)+'</td><td class="imp-tit-f">'+
    (folha?"<div><span>Folha</span>"+folha[0]+" <span class=\"imp-de\">de</span> "+folha[1]+"</div>":"")+
    "<div><span>Data</span>"+esc(data)+"</div></td></tr></tbody></table>";
}
function pad2(v){ var s=String(v===undefined||v===null?"":v); return s.length===1?"0"+s:s; }

/* Formação do cabo como no formulário (3x1x70+70); sem cadastro, a bitola. */
var FORMACAO_PADRAO={"35":"3x1x35+35","50":"3x1x50+50","70":"3x1x70+70","120":"3x1x120+70"};
function formacaoCabo(bitola,ctx){
  if(!bitola) return "";
  var b=String(bitola), f=null;
  if(ctx&&ctx.perfil==="Elektro"){ f=elkFormacao(b); if(f) return String(f); }
  items("cabos").forEach(function(x){ var m=String(x.btValor||"").match(/^3X1X(\d+)\+(\d+)$/i); if(!f&&m&&m[1]===b) f=String(x.btValor).toLowerCase(); });
  if(f) return f;
  // Formações da rede multiplexada que não estão no cadastro de cabos (a de 120 é a do modelo do João).
  if(FORMACAO_PADRAO[b]) return FORMACAO_PADRAO[b];
  var u=null; items("cabos_qt").forEach(function(x){ if(String(x.bitola)===b) u=x.unidade; });
  return b+(u?" "+u:"");
}

/* Croqui do circuito do transformador: o tronco mais comprido segue reto e
   cada derivação desce para uma linha nova, então as linhas não se cruzam.
   Mostra o número do ponto, a carga do ponto em kVA, o nome do fim de
   trecho (T, A, B…) e o comprimento de cada vão. */
function diagramaCircuito(o,r){
  if(!r||!r.raiz||!r.filhos) return "";
  var F=r.filhos, cg=r.cargas||{}, nomes=r.nomes||{}, raiz=String(r.raiz), tam={};
  var elk=r.ctx&&r.ctx.perfil==="Elektro", pts={}; (o.pontos||[]).forEach(function(p){ pts[String(p.id)]=p; });
  function conta(k,pil){ if(pil[k]) return 0; pil[k]=1; var n=1; (F[k]||[]).forEach(function(t){ n+=conta(String(t.para),pil); }); tam[k]=n; return n; }
  conta(raiz,{});
  var maior=function(a,b){ return (tam[String(b.para)]||0)-(tam[String(a.para)]||0); };
  var pos={}, ar=[], lin={d:0,e:0}, vis={};
  pos[raiz]={x:0,y:0}; vis[raiz]=1;
  function por(t,lado,row,prof){
    var k=String(t.para); if(vis[k]) return; vis[k]=1;
    pos[k]={x:(lado==="d"?1:-1)*prof,y:row};
    ar.push({a:String(t.de),b:k,m:Number(t.comprimento)||0,ip:t.classificacao==="IP"});
    (F[k]||[]).slice().sort(maior).forEach(function(f,i){ por(f,lado,i===0?row:++lin[lado],prof+1); });
  }
  // As saídas do transformador se dividem entre os dois lados, pelo tamanho.
  var rf=(F[raiz]||[]).slice().sort(maior), nd=0, ne=0, ld=[], le=[];
  rf.forEach(function(t){ var n=tam[String(t.para)]||1; if(nd<=ne){ ld.push(t); nd+=n; } else { le.push(t); ne+=n; } });
  ld.forEach(function(t,i){ por(t,"d",i===0?0:++lin.d,1); });
  le.forEach(function(t,i){ por(t,"e",i===0?0:++lin.e,1); });
  var ks=Object.keys(pos); if(ks.length<2) return "";
  var DX=76, DY=62, x0=Infinity, x1=-Infinity, y1=0;
  ks.forEach(function(k){ x0=Math.min(x0,pos[k].x); x1=Math.max(x1,pos[k].x); y1=Math.max(y1,pos[k].y); });
  var P=function(k){ return {x:(pos[k].x-x0)*DX+34, y:pos[k].y*DY+32}; };
  var W=(x1-x0)*DX+34+78, H=y1*DY+32+42, s="";
  var m1=function(v){ return num(v,Math.abs(v%1)>1e-9?1:0); };
  ar.forEach(function(e){
    var a=P(e.a), b=P(e.b), mx=(a.x+b.x)/2, my=(a.y+b.y)/2;
    var ang=Math.atan2(b.y-a.y,b.x-a.x)*180/Math.PI; if(ang>90) ang-=180; if(ang<-90) ang+=180;
    s+='<line x1="'+a.x+'" y1="'+a.y+'" x2="'+b.x+'" y2="'+b.y+'" stroke="#000" stroke-width="1.3"'+(e.ip?' stroke-dasharray="5 3"':"")+"/>"+
      '<text x="'+mx.toFixed(1)+'" y="'+(my-4).toFixed(1)+'" transform="rotate('+ang.toFixed(1)+" "+mx.toFixed(1)+" "+my.toFixed(1)+')" text-anchor="middle" font-size="11">'+esc(m1(e.m))+"m</text>";
  });
  ks.forEach(function(k){
    var p=P(k), id=String(k), rx=Math.max(8.5,3.5+id.length*3.2);
    if(k===raiz) s+='<polygon points="'+(p.x-7)+","+(p.y+6)+" "+(p.x+7)+","+(p.y+6)+" "+p.x+","+(p.y-7)+'" fill="#d00" stroke="#000" stroke-width="1"/>';
    else s+='<circle cx="'+p.x+'" cy="'+p.y+'" r="4.5" fill="#fff" stroke="#d00" stroke-width="1.4"/>';
    s+='<ellipse cx="'+p.x+'" cy="'+(p.y-18)+'" rx="'+rx+'" ry="8.5" fill="#fff" stroke="#000" stroke-width=".9"/>'+
      '<text x="'+p.x+'" y="'+(p.y-14.6)+'" text-anchor="middle" font-size="10.5" font-weight="700">'+esc(id)+"</text>";
    // Carga do ponto; na Elektro a demanda é por trecho, então sai o número de unidades e luminárias.
    var rot="";
    if(elk){ var pp=pts[k]||{}, uc=(Number(pp.consT1)||0)+(Number(pp.consT2)||0), lu=(Number(pp.lumT1)||0)+(Number(pp.lumT2)||0);
      rot=[uc?uc+" UC":"",lu?lu+" IP":"",Number(pp.cargaEspecial)?num(Number(pp.cargaEspecial),2)+"kVA":""].filter(Boolean).join(" ");
    } else { var c=Number(cg[k])||0; if(c>0) rot=num(c,2)+"kVA"; }
    if(rot) s+='<text x="'+(p.x+7)+'" y="'+(p.y+16)+'" font-size="10" fill="#d00">'+esc(rot)+"</text>";
    var nm=nomes[k]; if(nm!==undefined&&nm!==null&&nm!==""){
      var t=String(nm), rr=Math.max(8,3+t.length*3.1);
      s+='<ellipse cx="'+(p.x-13)+'" cy="'+(p.y+22)+'" rx="'+rr+'" ry="8" fill="#fff" stroke="#000" stroke-width=".9"/>'+
        '<text x="'+(p.x-13)+'" y="'+(p.y+25.4)+'" text-anchor="middle" font-size="10">'+esc(t)+"</text>";
    }
  });
  // O espaço do diagrama é o automático de antes: a altura que o desenho pede, até 92 mm
  // (o João voltou atrás nos 100 mm, 16/12).
  return '<svg class="qt-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+W+" "+H+'" width="'+W+'" style="font-family:Arial,Helvetica,sans-serif">'+s+"</svg>";
}

/* Tensão e corrente na tabela da queda são opcionais (escolha de quem usa). */
function quedaVerTC(){
  if(S.quedaTC===undefined){ try{ S.quedaTC=localStorage.getItem("gpo.quedaTC")==="1"; }catch(e){ S.quedaTC=false; } }
  return !!S.quedaTC;
}
/* Completa a altura da folha com a parte em branco da tabela, como o formulário. */
var SCRIPT_ENCHE_FOLHA='<script>(function(){try{var m=document.createElement("div");m.style.cssText="position:absolute;left:0;top:0;width:1px;height:100mm;visibility:hidden";'+
  'document.body.appendChild(m);var px=m.getBoundingClientRect().height/100;m.parentNode.removeChild(m);var ps=document.querySelectorAll("[data-mm]");'+
  'for(var i=0;i<ps.length;i++){var p=ps[i],f=p.querySelector(".qt-enche");if(!f)continue;var falta=Number(p.getAttribute("data-mm"))*px-p.getBoundingClientRect().height;'+
  'if(falta>1)f.style.height=(f.getBoundingClientRect().height+falta)+"px";}}catch(e){}})();<\/script>';

/* Cabeçalho da folha da queda no modelo da planilha do João (print do WhatsApp,
   homologação parte 02): nome e endereço da obra, tensões, transformador,
   consumidores, luminárias, fatores, bitola mínima, carga especial e Q.T. máxima. */
function cabecalhoQueda(o,x,d,ctx,carr){
  var tr=x.tr, r=x.r, elk=ctx.perfil==="Elektro", tot=d.totais||{};
  var cel=function(rot,v,rs){ var r=rs?' rowspan="'+rs+'"':""; return '<td class="qh-rot"'+r+">"+esc(rot)+'</td><td class="qh-val"'+r+">"+(v===""||v===null||v===undefined?"—":esc(v))+"</td>"; };
  var grupo=function(t){ return '<th colspan="2" class="qh-grp">'+esc(t)+"</th>"; };
  var catLum={}; items("luminarias").forEach(function(l){ catLum[l.modelo]=l; });
  var potLum=function(m){ var l=catLum[m], c=l?Number(l.consumo):0; return c>0?Math.round(c*1000)+"W":(m||""); };
  var lums=[]; if(tot.lumT1&&o.luminaria) lums.push(potLum(o.luminaria)); if(tot.lumT2&&o.luminaria2) lums.push(potLum(o.luminaria2));
  var nCons=elk?(d.n||0):(tot.consT1||0)+(tot.consT2||0);
  var tipoCons=elk?(ctx.elkTipo||""):[tot.consT1?"1":"",tot.consT2?"2":""].filter(Boolean).join(" e ");
  var bits=r.trechos.map(function(t){ return Number(t.bitola); }).filter(function(b){ return b>0; }).sort(function(a,b){ return a-b; });
  var pior=r.trechos.reduce(function(s,t){ return t.queda===null?s:Math.max(s,Number(t.quedaAcumulada)||0); },0);
  var cas=elk?2:ctx.casas;
  var carregamento=elk?num(d.carregamento||0,1)+"kVA":num(d.noturna||0,2)+"kVA"+(carr?" ("+num(carr.percentual,2)+"%)":"");
  var larg=[8,8,9.5,10,9.5,4.5,7,6,11,6.5,10,10];
  var h='<table class="qh"><colgroup>'+larg.map(function(w){ return '<col style="width:'+w+'%">'; }).join("")+"</colgroup><tbody>"+
    '<tr><td class="qh-rot" colspan="2">Nome do projeto:</td><td class="qh-val qh-nome" colspan="10">'+(o.empreendimento?esc(o.empreendimento):"—")+"</td></tr>"+
    '<tr><td class="qh-rot" colspan="2">Endereço (completo):</td><td class="qh-val" colspan="10">'+(enderecoObra(o)?esc(enderecoObra(o)):"—")+"</td></tr>"+
    "<tr>"+grupo("Tensão prim. e secund.")+grupo("Transformador")+grupo("Consumidores")+grupo("Luminárias")+
      (elk?cel("Fator de projeção para horizonte de crescimento",ctx.elkFproj?num(ctx.elkFproj,2):"",2):cel("Demanda por consumidor",d.kvas?num(d.kvas,4)+"kVA":"",2))+
      cel("Bitola mínima secund.",bits.length?formacaoCabo(String(bits[0]),ctx):"")+"</tr>"+
    "<tr>"+cel("Primária",ctx.tensaoPrim?num(ctx.tensaoPrim,1)+"kV":"")+cel("Potência definida",tr.potencia?num(tr.potencia,1)+"kVA":"")+
      cel("Tipo de consumidor",tipoCons)+cel("Potência",lums.join(" / "))+cel("Total carga especial",tot.cargaEspecial?num(tot.cargaEspecial,2)+"kVA":"0")+"</tr>"+
    "<tr>"+cel("Secundário",ctx.tensaoNominal?num(ctx.tensaoNominal,0)+"/"+num(ctx.tensaoFN,0)+"V":"")+cel("Carregamento",carregamento)+
      cel("Qtde",num(nCons,0))+cel("Qtde",num((tot.lumT1||0)+(tot.lumT2||0),0))+cel("Fator de potência",num(elk?(ctx.fatorPotencia||1):(ctx.fpCabos||1),2))+
      cel(elk?"Q.T. máx. horiz. cresc.":"Q.T. máxima",num(pior,cas)+"%")+"</tr>"+
    "</tbody></table>";
  return h;
}
function folhaQueda(o,x,n,total,ctx,tc,data){
  var tr=x.tr, r=x.r, elk=ctx.perfil==="Elektro", d=demandaTrafo(o,tr.id), tot=d.totais||{};
  var carr=elk?null:carregamentoTrafo(d.noturna,tr.potencia,ctx.fatorCarreg);
  var h='<section class="qt-pag" data-mm="270">'+timbreEmpreiteira(o)+'<div class="qt-folha">';
  h+=tituloImpressao("Cálculo da queda de tensão trafo "+numeroTrafo(tr,x.i),[n,total],data);
  h+=cabecalhoQueda(o,x,d,ctx,carr);
  h+='<div class="qt-diag">'+diagramaCircuito(o,r)+"</div>";

  // Tabela do formulário: A a I, e J e K (tensão e corrente) quando escolhidas.
  var nc=tc?11:9, dm=elk?2:3, cas=elk?2:ctx.casas;
  h+='<table class="qt-tab"><thead>'+
    '<tr><th colspan="2">Trecho</th><th colspan="3">Carga</th><th rowspan="2">Condutores</th><th colspan="3">Queda de tensão</th>'+(tc?'<th colspan="2">Verificação</th>':"")+"</tr>"+
    '<tr class="qt-peq"><th>Designação</th><th>Comprimento</th><th>Distribuída no trecho</th><th>Acumulada no fim do trecho</th><th>Total</th>'+
    "<th>Unitária</th><th>No trecho</th><th>Total</th>"+(tc?"<th>Tensão</th><th>Corrente</th>":"")+"</tr>"+
    '<tr class="qt-peq"><th>A</th><th>B</th><th>C</th><th>D</th><th>(C/2+D)B=E</th><th>F</th><th>G</th><th>E×G=H</th><th>I</th>'+(tc?"<th>J</th><th>K</th>":"")+"</tr>"+
    '<tr class="qt-peq"><th>Secundária</th><th>100 m</th><th>kVA</th><th>kVA</th><th>kVA × 100 m</th><th>Formação</th><th>%</th><th>%</th><th>%</th>'+(tc?"<th>V</th><th>A</th>":"")+"</tr>"+
    "</thead><tbody>"+
    r.trechos.map(function(t,ti){
      // Linha em branco só no fim de cada trecho, do transformador até a ponta: T1-A sozinho,
      // ou T1-B, B-C, C-D, D-E juntos e a linha depois do D-E (homologação, 16/12).
      var prox=r.trechos[ti+1], fimTrecho=!prox||String(prox.de)!==String(t.para);
      return "<tr"+(t.excedeQueda?' class="qt-fora"':"")+"><td>"+esc(t.designacao)+(t.classificacao==="IP"?" (IP)":"")+"</td><td>"+num(t.comprimento/100,2)+
        "</td><td>"+(t.cargaLocal?num(t.cargaLocal,2):"—")+"</td><td>"+num(t.cargaJusante,2)+"</td><td>"+num(t.momento,dm)+
        "</td><td>"+(t.bitola?esc(formacaoCabo(t.bitola,ctx)):"—")+"</td><td>"+(t.coef===null?"—":num(t.coef,4))+
        "</td><td>"+(t.queda===null?"—":num(t.queda,cas))+"</td><td><strong>"+(t.queda===null?"—":num(t.quedaAcumulada,cas))+"</strong>"+(t.excedeQueda?" *":"")+"</td>"+
        (tc?"<td>"+(t.tensao?num(t.tensao,1):"—")+"</td><td>"+num(t.corrente,1)+(t.excedeCorrente?" *":"")+"</td>":"")+"</tr>"+
        (fimTrecho?'<tr class="qt-vazia">'+new Array(nc+1).join("<td></td>")+"</tr>":"");
    }).join("")+
    '<tr class="qt-enche">'+new Array(nc+1).join("<td></td>")+"</tr></tbody></table>";

  var fora=r.trechos.some(function(t){ return t.excedeQueda||(tc&&t.excedeCorrente); });
  var dem=elk?
    [["Carregamento",num(d.carregamento||0,2)+" kVA"],
     ["Potência pela Tab. 19",d.sugerido?num(d.sugerido.potencia,1)+" kVA":"—"],["Limite de queda",ctx.limiteSec?num(ctx.limiteSec,1)+" %":"—"]]:
    [["Demanda projetada",num(d.noturna,2)+" kVA"],
     ["Demanda noturna",num(d.noturna,2)+" kVA"+(carr?" ("+num(carr.percentual,2)+" %)":"")],["Demanda diurna",num(d.diurna,2)+" kVA"]];
  var celDem=function(x){ return x?"<td><b>"+esc(x[0])+"</b>"+esc(x[1])+"</td>":"<td></td>"; };
  h+='<table class="qt-dem"><tbody><tr>'+celDem(dem[0])+celDem(dem[1])+"</tr><tr>"+celDem(dem[2])+celDem(dem[3])+"</tr></tbody></table>";
  if(fora) h+='<div class="qt-obs">* Acima do limite da folha de dados'+(ctx.limiteSec?" (rede secundária "+num(ctx.limiteSec,1)+" %"+(ctx.limiteIP?", iluminação pública "+num(ctx.limiteIP,1)+" %":"")+")":"")+(tc?" ou da corrente do cabo":"")+".</div>";
  h+='<div class="qt-ass"><span>Preparado por<i></i></span><span>Visto<i></i></span><span>Em<i class="qt-curto"></i></span></div>';
  return h+"</div></section>";
}
/* Folhas da queda; op.trafo imprime só um transformador, op.tc põe tensão e corrente. */
function htmlQuedaImpressao(o,op){
  op=op||{};
  var ctx=contextoCalculo(o), tc=!!op.tc&&ctx.perfil!=="Elektro", lista=[];
  (o.trafos||[]).forEach(function(tr,i){ var r=calcularCircuito(o,tr.id); if(r.trechos.length) lista.push({tr:tr,i:i,r:r}); });
  if(op.trafo) lista=lista.filter(function(x){ return String(x.tr.id)===String(op.trafo); }).concat([]);
  if(!lista.length) return "";
  var todos=(o.trafos||[]).filter(function(tr){ return calcularCircuito(o,tr.id).trechos.length; }).map(function(tr){ return String(tr.id); });
  var data=new Date().toLocaleDateString("pt-BR");
  return '<div class="imp-pag">'+lista.map(function(x){ return folhaQueda(o,x,todos.indexOf(String(x.tr.id))+1,todos.length,ctx,tc,data); }).join("")+"</div>"+SCRIPT_ENCHE_FOLHA;
}
function imprimirQuedaObra(o,soTrafo){
  var corpo=htmlQuedaImpressao(o,{tc:quedaVerTC(),trafo:soTrafo});
  if(!corpo){ toast("Nenhum transformador com trechos para imprimir."); return; }
  imprimirHTML((o.empreendimento||"Obra")+" - Queda de tensão",corpo,CSS_IMPRESSAO+"@page{size:A4 portrait;margin:10mm}");
}

/* Quadro do esforço: equipamento (trafo, chave, aterramento), bitolas por vão
   com a cor da bitola, ângulos fora de 180° em amarelo, altura, força,
   tipo do poste e engastamento. */
function htmlEsforcoImpressao(o){
  var calc=calcularEsforcos(o), ctx=calc.ctx;
  if(!calc.postes.length) return "";
  var nV=calc.postes.some(function(r){ return r.vaos.length>3; })?4:3;
  var trIdx={}; (o.trafos||[]).forEach(function(t,i){ trIdx[String(t.id)]=i; });
  var seq={};
  var rotEquip=function(r){
    if(r.trafo){ var i=trIdx[String(r.trafo.id)]||0; return "TR"+pad2(numeroTrafo(r.trafo,i))+(r.trafo.potencia?"-"+numTag(r.trafo.potencia)+"KVA":""); }
    var e=String(r.equipamento||""); if(!e||e==="X") return "";
    seq[e]=(seq[e]||0)+1; return e+"-"+pad2(seq[e]);
  };
  var fam=function(tag){ var s=String(tag||""); if(/^12/.test(s)) return " em-c120"; if(/^7/.test(s)) return " em-c70"; if(/^5/.test(s)) return " em-c50"; if(/^3/.test(s)) return " em-c35"; return ""; };
  var celV=function(r,i){
    var v=r.vaos[i]; if(!v) return '<td class="em-x"></td><td class="em-x"></td>';
    var fim=r.estruturaSecInfo&&r.estruturaSecInfo.final, tag=v.sec?(fim?tagComSufixo(v.sec,fim):v.sec):(v.tagNeu||"");
    return '<td class="em-p">'+esc(v.prim||"")+'</td><td class="em-s'+(v.sec?fam(tag):"")+'">'+esc(tag)+"</td>";
  };
  var celA=function(r,i){
    if(i===0&&r.vaos.length===1) return '<td class="em-a">FL</td>';
    if(r.vaos.length<i+2) return '<td class="em-x"></td>';
    var a=r.angulos[i], vazio=a===null||a===undefined||a==="";
    return '<td class="em-a'+(!vazio&&Number(a)!==180?" em-ang":"")+'">'+esc(fmtAng(a))+"</td>";
  };
  var vt=function(t){ return '<span class="vt">'+esc(t)+"</span>"; };
  var cab='<thead><tr><th rowspan="2" class="em-hv">'+vt("Trafos, ch. fus. e aterr. temp.")+'</th><th rowspan="2" class="em-hv">'+vt("Nº poste")+"</th>";
  for(var i=0;i<nV;i++) cab+='<th colspan="2">T'+(i+1)+"</th>";
  cab+='<th colspan="'+(nV-1)+'">Ângulo entre</th><th rowspan="2" class="em-hv">'+vt("Altura do poste (m)")+'</th><th rowspan="2" class="em-hv">'+vt("Força resultante no poste")+
    '</th><th rowspan="2" class="em-hv">'+vt("Tipo do poste")+'</th><th rowspan="2" class="em-hv">'+vt("Engastamento (projeto)")+"</th></tr><tr>";
  for(i=0;i<nV;i++) cab+='<th class="em-hv">'+vt("Bitola prim.")+'</th><th class="em-hv">'+vt("Bitola sec.")+"</th>";
  for(i=0;i<nV-1;i++) cab+='<th class="em-hv">'+vt("T"+(i+1)+" - T"+(i+2))+"</th>";
  cab+="</tr></thead>";
  var corpo=calc.postes.map(function(r){
    var lab=rotEquip(r), eng=r.nome?engastamentoDoPoste(r.nome):null;
    var h="<tr><td class=\"em-eq"+(lab?"":" em-x")+"\">"+esc(lab)+'</td><td class="em-n">'+esc(r.id)+"</td>";
    for(var j=0;j<nV;j++) h+=celV(r,j);
    for(j=0;j<nV-1;j++) h+=celA(r,j);
    h+='<td class="em-alt">'+esc(fmtAltura(r.altura))+'</td><td class="em-f">'+(r.R===null?"—":(Number(r.R)>0?esc(num(arredExcel(r.R,0),0))+" kgf":""))+
      '</td><td class="em-tp">'+esc(r.nome||"—")+'</td><td class="em-eng">'+esc(eng&&eng!=="0"?String(eng):"")+"</td></tr>";
    return h;
  }).join("");
  var cabo=o.caboPrimarioMec||tagPrimarioDaFolha(o.caboPrimario)||o.caboPrimario||"—";
  var par=["UF "+(ctx.uf||"—"),"classe "+(ctx.kv?ctx.kv+" kV":"—"),"vão básico "+(ctx.vao?ctx.vao+" m":"—"),"cabo primário "+cabo].join(" · ");
  var resumo={}; calc.postes.forEach(function(r){ if(r.nome) resumo[r.nome]=(resumo[r.nome]||0)+1; });
  var tipos=Object.keys(resumo).sort().map(function(k){ return resumo[k]+"× "+k; }).join(" · ");
  var data=new Date().toLocaleDateString("pt-BR");
  return '<div class="imp-pag">'+timbreEmpreiteira(o)+'<div class="em-cab">'+tituloImpressao("Cálculo de esforço mecânico",null,data)+
    htmlDadosObra(o,[["Parâmetros",par],["Postes",calc.postes.length+(tipos?" · "+tipos:"")]])+"</div>"+
    '<table class="em-tab">'+cab+"<tbody>"+corpo+"</tbody></table>"+
    '<div class="em-leg"><span><i class="em-c35"></i>35</span><span><i class="em-c50"></i>50 / 51</span><span><i class="em-c70"></i>70 / 71</span><span><i class="em-c120"></i>120 / 121</span>'+
    '<span><i class="em-ang"></i>ângulo diferente de 180°</span><span>FL = fim de linha</span><span>final 0 = fim de linha ou trafo; 1 = cabo passando</span></div></div>';
}
function imprimirEsforcoObra(o){
  var corpo=htmlEsforcoImpressao(o);
  if(!corpo){ toast("Nenhum poste com vãos para imprimir."); return; }
  imprimirHTML((o.empreendimento||"Obra")+" - Esforço mecânico",corpo,CSS_IMPRESSAO+"@page{size:A4 portrait;margin:10mm}");
}
var CSS_IMPRESSAO=".imp-pag{width:190mm;margin:0 auto;font-family:Arial,Helvetica,sans-serif;color:#000;font-size:8pt}.imp-pag *{-webkit-print-color-adjust:exact;print-color-adjust:exact}"+
  ".imp-pag .doc-timbre{margin-bottom:6px}"+
  ".qt-pag{page-break-after:always;break-after:page}.qt-pag:last-of-type{page-break-after:auto;break-after:auto}"+
  ".qt-folha,.em-cab{border:1.4px solid #000;text-transform:uppercase}.qt-folha>*{border-bottom:1px solid #000}.qt-folha>*:last-child{border-bottom:0}"+
  ".imp-tit{width:100%;border-collapse:collapse}.imp-tit td{padding:5px 8px;vertical-align:middle}.imp-tit-n{font-size:14pt;letter-spacing:.1em;text-align:center}"+
  ".imp-tit-f{width:44mm;border-left:1px solid #000;font-size:8.5pt;line-height:1.7}.imp-tit-f span{display:inline-block;min-width:13mm;font-size:7pt;color:#333}.imp-tit-f .imp-de{min-width:0;margin:0 4px}"+
  ".imp-dados{width:100%;border-collapse:collapse;border-top:1px solid #000}.imp-dados td{padding:2px 6px;font-size:7.5pt;vertical-align:top}.imp-rot{color:#333;width:30mm;white-space:nowrap}.imp-val{font-weight:700;text-transform:none}"+
  ".em-cab .imp-tit{border-bottom:0}"+
  ".qt-serv{padding:4px 8px;line-height:1.7}.qt-serv b{font-weight:400;color:#333;margin-right:6px;font-size:7pt}.qt-lin{display:flex;gap:9mm;flex-wrap:wrap}"+
  ".qh{width:100%;border-collapse:collapse;table-layout:fixed;text-transform:none;font-size:7.4pt}.qh td,.qh th{border:1px solid #000;padding:2px 5px;vertical-align:middle}"+
  ".qh tr:first-child>*{border-top:0}.qh tr>*:first-child{border-left:0}.qh tr>*:last-child{border-right:0}.qh tr:last-child>*{border-bottom:0}"+
  ".qh-grp{background:#a6a6a6;font-style:italic;font-weight:700;text-align:center}.qh-rot{background:#e7e6e6;font-style:italic;line-height:1.15}"+
  ".qh-val{font-style:italic;font-weight:700;text-align:center;line-height:1.15;overflow-wrap:anywhere}.qh-nome{text-align:left;font-size:9pt}.qh tr:nth-child(-n+2) .qh-val{text-align:left;white-space:normal}"+
  ".qt-diag{padding:0 6px 6px;text-transform:none}.qt-cons{border-collapse:collapse;margin:0 0 2px -6px;text-transform:uppercase}.qt-cons td{border:1px solid #000;border-top:0;border-left:0;padding:2px 10px;font-size:7.6pt}"+
  ".qt-svg{display:block;margin:4px auto 0;max-width:100%;height:auto;max-height:92mm}"+
  ".qt-tab{width:100%;border-collapse:collapse;font-size:7.6pt}.qt-tab th,.qt-tab td{border:1px solid #000;padding:2px 3px;text-align:center}.qt-tab th{font-weight:400}"+
  ".qt-tab tr>*:first-child{border-left:0}.qt-tab tr>*:last-child{border-right:0}.qt-tab thead tr:first-child th{border-top:0;font-size:8.5pt}.qt-peq th{font-size:6.6pt}"+
  ".qt-tab tbody td{white-space:nowrap}.qt-fora td{font-weight:700}.qt-vazia td{height:3mm;padding:0;line-height:0;font-size:0}.qt-enche td{border-top:1px solid #000;border-bottom:0;height:4mm}"+
  ".qt-dem{width:100%;border-collapse:collapse}.qt-dem td{width:50%;padding:3px 8px;border-bottom:1px solid #000}.qt-dem td+td{border-left:1px solid #000}.qt-dem tr:last-child td{border-bottom:0}"+
  ".qt-dem b,.qt-ass span{font-weight:400}.qt-dem b{display:inline-block;min-width:36mm;color:#333;font-size:7.4pt}"+
  ".qt-obs{padding:3px 8px;font-size:7pt;text-transform:none}"+
  ".qt-ass{display:flex;gap:6mm;padding:8px 8px 6px;align-items:flex-end}.qt-ass span{display:flex;gap:3mm;align-items:flex-end;flex:1;font-size:7.4pt}.qt-ass i{flex:1;border-bottom:1px solid #000;height:1px}.qt-ass span:last-child{flex:.6}"+
  ".em-tab{width:100%;border-collapse:collapse;margin-top:8px;font-size:8.6pt}.em-tab thead{display:table-header-group}.em-tab tr{page-break-inside:avoid}"+
  ".em-tab th{background:#a6a6a6;border:1px solid #000;padding:3px 3px;font-weight:400;font-size:8.6pt}.em-hv{height:30mm;vertical-align:bottom}"+
  ".vt{writing-mode:vertical-rl;transform:rotate(180deg);white-space:nowrap;display:inline-block;text-align:left}"+
  ".em-tab td{border:1px solid #000;padding:2px 4px;text-align:center;font-weight:700;height:5mm;white-space:nowrap}"+
  ".em-x{background:#000}.em-n{background:#000;color:#fff}.em-eq{font-style:italic}.em-p{background:#fff}"+
  ".em-a,.em-f,.em-eng{background:#d9d9d9;font-weight:400}.em-ang{background:#ffff00!important;font-weight:700;font-style:italic}.em-alt,.em-tp{font-style:italic}"+
  ".em-c50{background:#3a9a3a;color:#fff}.em-c70{background:#1f5fbf;color:#fff}.em-c120{background:#ff0000;color:#000}.em-c35{background:#c000c0;color:#fff}"+
  ".em-leg{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:6px;font-size:7.4pt;color:#333}.em-leg span{display:inline-flex;align-items:center;gap:4px}.em-leg i{display:inline-block;width:12px;height:9px;border:1px solid #000}";

/* ==========================================================================
   VALIDAÇÃO DA OBRA (validador de erros, como a aba ERROS da planilha)

   Junta o que cada aba já confere: campos da folha, vãos e pontos soltos,
   transformador acima da potência, queda e corrente acima do limite,
   alertas do esforço e das cintas, avisos da lista e materiais sem preço.
   Erro impede usar o resultado; aviso pede conferência.
   ========================================================================== */
var NOME_ABA={folha:"Folha de dados",topologia:"Vãos entre pontos",queda:"Queda de tensão",esforco:"Esforço mecânico",
  cintasobra:"Cintas e suporte",lista:"Lista de materiais",custos:"Custos e resultado",cronograma:"Cronograma",tags:"TAGs do projeto",documentos:"Documentos"};
function validarObraCompleta(o){
  var r=[], add=function(nivel,aba,local,msg){ r.push({nivel:nivel,aba:aba,local:local,msg:msg}); };
  validarObra(o).forEach(function(e){ add("erro","folha",e.secT+" · "+e.l,e.msg); });
  var pontos={}; (o.pontos||[]).forEach(function(p){ pontos[String(p.id)]=p; });
  var usados={}, AVv=arvoreVaos(o);
  (o.trechos||[]).forEach(function(t,i){
    var rot=(t.de||"?")+"–"+(t.para||"?");
    if(!t.de||!t.para) add("erro","topologia","Trecho "+(i+1),"Trecho sem ponto de origem ou de destino.");
    [t.de,t.para].forEach(function(id){ if(id&&!pontos[String(id)]) add("erro","topologia","Trecho "+rot,"O ponto "+id+" não está cadastrado."); else if(id) usados[String(id)]=1; });
    // O comprimento é digitado na grade de Pontos (homologação 11/12), salvo o vão que não aparece lá.
    if(!(Number(t.comprimento)>0)) add("erro","topologia","Trecho "+rot,AVv.extra[i]?"Trecho sem comprimento (digite na grade de Trechos).":"Trecho sem comprimento: digite na grade de Pontos, linha do ponto "+(AVv.pai[String(t.para)]===String(t.de)?t.para:t.de)+".");
    if(t.classificacao!=="PR"&&t.classificacao!=="M"&&t.classificacao!=="N"&&!t.trafo) add("aviso","topologia","Trecho "+rot,"Trecho sem transformador: fica fora da demanda e da queda.");
  });
  (o.pontos||[]).forEach(function(p){ if(!usados[String(p.id)]) add("aviso","topologia","Ponto "+p.id,"Ponto sem nenhum vão."); });
  (o.trafos||[]).forEach(function(tr){
    if(!tr.ponto||!pontos[String(tr.ponto)]) add("erro","topologia","Transformador "+tr.id,"Transformador sem ponto cadastrado.");
    if(!tr.potencia) add("aviso","topologia","Transformador "+tr.id,"Transformador sem potência escolhida.");
  });
  var ctx=contextoCalculo(o);
  (o.trafos||[]).forEach(function(tr){
    try{
      var d=demandaTrafo(o,tr.id);
      if(ctx.perfil==="Elektro"){
        if(d.pronto&&d.carregamento&&!d.sugerido) add("erro","topologia","Transformador "+tr.id,"Carregamento acima da maior potência da Tabela 19.");
      } else {
        var c=carregamentoTrafo(d.noturna,tr.potencia,ctx.fatorCarreg);
        if(c&&c.percentual>100) add("erro","topologia","Transformador "+tr.id,"Carregamento de "+num(c.percentual,2)+"% da potência.");
      }
      var q=calcularCircuito(o,tr.id);
      if(q.ciclo) add("erro","queda","Transformador "+tr.id,"Topologia com laço: a queda não fecha.");
      (q.trechos||[]).forEach(function(t){
        if(t.excedeQueda) add("erro","queda","Trecho "+(t.designacao||t.de+"–"+t.para),"Queda acumulada de "+num(t.quedaAcumulada,2)+"%, acima do limite de "+num(t.limite,1)+"%.");
        if(t.excedeCorrente) add("erro","queda","Trecho "+(t.designacao||t.de+"–"+t.para),"Corrente acima da amperagem do cabo ("+num(t.amperagem)+" A).");
        if(t.semCoeficiente) add("aviso","queda","Trecho "+(t.designacao||t.de+"–"+t.para),"Cabo sem coeficiente de queda na tabela.");
      });
    }catch(e){ add("erro","queda","Transformador "+tr.id,"Não foi possível calcular: "+e.message); }
  });
  if((o.trechos||[]).length){
    var mec=calcularEsforcos(o);
    mec.postes.forEach(function(p){
      if(!p.nome&&p.R!==null) add("erro","esforco","Poste "+p.id,"Sem tipo de poste para a resultante.");
      (p.alertas||[]).forEach(function(a){ add(/Sem estrutura|sem estrutura|acima do maior poste|Informe o elo|não há transformador|tem de ser a potência/.test(a)?"erro":"aviso","esforco","Poste "+p.id,a); });
    });
    if(items("lista_modelo").length){
      var C=calcularCustos(o);
      (C.L.cintas.postes||[]).forEach(function(p){ (p.alertas||[]).forEach(function(a){ add("aviso","cintasobra","Poste "+p.id,a); }); });
      C.L.avisos.forEach(function(a){ add("aviso","lista","Lista",a); });
      C.L.linhas.forEach(function(l){ if(l.final&&!l.cad) add("aviso","lista",l.descricao,"Material fora do cadastro de materiais."); });
      if(C.semPreco.length) add("aviso","custos","Cotação",C.semPreco.length+" material(is) com quantidade e sem preço: entram com zero no total.");
      if(C.servicos.pctMateriais<-1e-9) add("erro","custos","Serviços","Assessoria e mão de obra passam de 100% do total de serviços.");
      calcularCronograma(o,C).itens.forEach(function(x){ if(x.aviso) add("aviso","cronograma",x.item,x.aviso); });
      calcularTags(o,C.L).avisos.forEach(function(a){ add("aviso","tags","TAGs",a); });
      if(modelosDocumentos().length){
        var D=contextoDocumento(o);
        modelosDocumentos().forEach(function(m){ var f=montarDocumento(m.id,D,false).faltas;
          if(f.length) add("aviso","documentos",m.titulo,"Sem preenchimento: "+f.join(", ")+"."); });
      }
    }
  }
  return r.filter(function(x){ return abaNoEscopo(o,x.aba); });
}
function viewValidacao(){
  var o=S.rascunho;
  if(!o) return '<div class="empty"><h4>Obra não encontrada</h4></div>';
  var h=cabecalhoObra(o,"Tudo o que as abas da obra conferem, num lugar só, como a aba ERROS da planilha. Erro impede usar o resultado; aviso pede conferência.");
  var V=validarObraCompleta(o), erros=V.filter(function(x){ return x.nivel==="erro"; }).length, avisos=V.length-erros;
  h+='<div class="grid g3" style="margin-bottom:14px">'+
    '<div class="stat line-70"><div class="k">Situação</div><div class="v" style="font-size:22px">'+(erros?"Com erros":(avisos?"Conferir avisos":"Sem pendências"))+'</div><div class="f">'+
      (V.length?erros+" erro"+(erros===1?"":"s")+" · "+avisos+" aviso"+(avisos===1?"":"s"):"nenhum erro encontrado")+"</div></div>"+
    '<div class="stat line-35"><div class="k">Erros</div><div class="v">'+erros+'</div><div class="f">impedem usar o resultado</div></div>'+
    '<div class="stat line-10"><div class="k">Avisos</div><div class="v">'+avisos+'</div><div class="f">pedem conferência</div></div></div>';
  if(!V.length) return h+'<div class="panel"><div class="empty"><h4>Nenhum erro encontrado</h4><p>Folha, vãos, queda, esforço, cintas, lista, custos, cronograma, TAGs e documentos sem pendências.</p></div></div>';
  ["folha","topologia","queda","esforco","cintasobra","lista","custos","cronograma","tags","documentos"].forEach(function(aba){
    var l=V.filter(function(x){ return x.aba===aba; }); if(!l.length) return;
    l.sort(function(a,b){ return a.nivel===b.nivel?0:(a.nivel==="erro"?-1:1); });
    h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>'+esc(NOME_ABA[aba])+'</h3><p class="sub">'+l.length+" pendência"+(l.length===1?"":"s")+"</p></div>"+
      '<button class="btn ghost sm" data-ir-aba="'+aba+'">Abrir a aba</button></div><div class="tbl-wrap"><table><thead><tr><th style="width:90px">Nível</th><th style="width:240px">Onde</th><th>O que conferir</th></tr></thead><tbody>'+
      l.map(function(x){ return '<tr><td><span class="chip '+(x.nivel==="erro"?"bad":"warn")+'">'+x.nivel+'</span></td><td class="mono" style="font-size:12.5px">'+esc(x.local)+"</td><td>"+esc(x.msg)+"</td></tr>"; }).join("")+
      "</tbody></table></div></div>";
  });
  return h;
}

/* Valores que cada obra recebe ao abrir os custos pela primeira vez. */
function viewCustosPadrao(){
  var cp=custosPadrao(), ed=can("cad.edit"), imp=cp.impostos||{};
  var h='<div class="phead"><div><h2>Custos e impostos padrão</h2><p class="desc">'+esc(cp.regra||"")+"</p></div></div>";
  if(!cat("custos_padrao")) return h+'<div class="panel"><div class="empty"><h4>Cadastro vazio</h4><p>A carga é feita pelo seed do sistema.</p></div></div>';
  var lin=function(l){ return (l||[]).map(function(x){ return x.imposto+" "+pct(x.aliquota); }).join(" · ")||"—"; };
  h+='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Impostos de cada nota</h3><p class="sub">Uma linha por imposto: nome e alíquota em %, separados por ponto e vírgula. Valem para obras que ainda não mudaram os seus.</p></div>'+
    (ed?'<button class="btn primary sm" id="btnCustosPadrao">Salvar</button>':"")+'</div><div class="panel-b"><div class="fgrid">'+
    ["projeto","maoDeObra","revenda"].map(function(k){
      var t={projeto:"N.F. projeto / engenharia consultiva",maoDeObra:"N.F. mão de obra",revenda:"N.F. revenda de materiais"}[k];
      return '<div class="fld c2"><label>'+t+'</label><textarea data-cp="'+k+'" rows="5"'+(ed?"":" disabled")+">"+
        esc((imp[k]||[]).map(function(x){ return x.imposto+"; "+num(x.aliquota*100,4); }).join("\n"))+"</textarea></div>"; }).join("")+
    '<div class="fld c1"><label>INSS da mão de obra (%)</label><input type="number" step="any" data-cp="inss" value="'+esc(temValor(imp.inss)?Number((imp.inss*100).toPrecision(12)):"")+'"'+(ed?"":" disabled")+"></div>"+
    '<div class="fld c2"><label>Cidade de saída das equipes</label><input type="text" data-cp="base" value="'+esc(cp.base||"")+'"'+(ed?"":" disabled")+"></div>"+
    '<div class="fld c6"><label>Grupos de cotação (um por linha, colunas M a Y da lista)</label><textarea data-cp="grupos" rows="4"'+(ed?"":" disabled")+">"+esc(gruposCotacao().join("\n"))+"</textarea></div>"+
    (function(){ var a2=cp.anexo2||{}, f=function(k,l){ return '<div class="fld c2"><label>'+l+'</label><input type="number" step="any" min="0" data-cp-a2="'+k+'" value="'+esc(temValor(a2[k])?a2[k]:"")+'"'+(ed?"":" disabled")+"></div>"; };
      return f("maoDeObraPoste","Anexo 2: mão de obra por poste (R$)")+f("maoDeObraBracoIP","Anexo 2: mão de obra por braço de IP (R$)")+f("maoDeObraCaixaMergulho","Anexo 2: mão de obra por par de caixas de mergulho (R$)"); })()+
    "</div></div></div>";
  var ref=cp.referencia||{};
  h+='<div class="panel"><div class="panel-h"><div><h3>Referência da planilha</h3><p class="sub">'+esc(cp.nota||"")+"</p></div></div>"+
    '<div class="tbl-wrap"><table><tbody><tr><td>N.F. projeto</td><td>'+esc(lin(ref.projeto))+"</td></tr><tr><td>N.F. mão de obra</td><td>"+esc(lin(ref.maoDeObra))+
    "</td></tr><tr><td>N.F. entrada de materiais</td><td>"+esc(lin(ref.entrada))+"</td></tr></tbody></table></div></div>";
  return h;
}
async function salvarCustosPadrao(){
  var cp=corpoDados(versaoMaisNova(S.cat.custos_padrao||{})), erro=null;
  cp.impostos=cp.impostos||{};
  ["projeto","maoDeObra","revenda"].forEach(function(k){
    var l=[]; String(document.querySelector('[data-cp="'+k+'"]').value||"").split(/\n/).forEach(function(linha){
      if(!linha.trim()) return; var p=linha.split(";"); var a=Number(String(p[1]||"").replace(",","."));
      if(!p[0].trim()||isNaN(a)) erro="Linha inválida: "+linha; else l.push({imposto:p[0].trim(),aliquota:Number((a/100).toPrecision(12))}); });
    cp.impostos[k]=l; });
  var inss=document.querySelector('[data-cp="inss"]').value; cp.impostos.inss=inss===""?null:Number((Number(inss)/100).toPrecision(12));
  cp.base=document.querySelector('[data-cp="base"]').value.trim();
  cp.gruposCotacao=String(document.querySelector('[data-cp="grupos"]').value||"").split(/\n/).map(function(x){ return x.trim(); }).filter(Boolean);
  if(!cp.gruposCotacao.length) erro="Informe pelo menos um grupo de cotação";
  cp.anexo2=Object.assign({},cp.anexo2||{});
  document.querySelectorAll("[data-cp-a2]").forEach(function(inp){ var k=inp.getAttribute("data-cp-a2"); cp.anexo2[k]=inp.value===""?null:Number(inp.value); });
  if(erro){ toast(erro); return; }
  try{ await gravarCadastro("custos_padrao",function(d){ Object.keys(cp).forEach(function(k){ d[k]=cp[k]; }); });
    await Store.registrar("Alterou","Custos e impostos padrão",""); toast("Custos e impostos padrão salvos"); render(); }
  catch(e){ toast("Não foi possível salvar: "+e.message); }
}

/* ---------- auditoria dos custos ---------- */
function audCustos(a,o,aud){
  if(!items("lista_modelo").length) return {aviso:"As tabelas da lista de materiais não estão carregadas."};
  var C=calcularCustos(o), cu=o.custos||{}, sv=C.servicos, op=C.operacionais;
  var alvo=String(aud.alvo||"__materiais");
  var ok=["__materiais","__servicos","__operacionais"].indexOf(alvo)>=0||C.linhas.some(function(x,i){ return String(i)===alvo; });
  if(!ok) alvo="__materiais"; aud.alvo=alvo;
  var com=C.linhas.map(function(x,i){ return {x:x,i:i}; }).filter(function(y){ return y.x.qtd; });
  var seletor=audSelect("Ver","alvo",[["__materiais","Total dos materiais"],["__servicos","Serviços, impostos e resultado"],["__operacionais","Custos operacionais"]].concat(
    com.map(function(y){ return [String(y.i),y.x.l.descricao+" · "+(y.x.total?brl(y.x.total):"sem preço")]; })),alvo);
  var excl=cu.gruposExcluidos||[], grupos=gruposCotacao();
  /* Preço de uma linha, refeito à parte. */
  var legado=Object.keys(cu.cotacoes||{}).some(function(mt){ return grupos.some(function(gr){ return Number(((cu.cotacoes||{})[mt]||{})[gr])>0; }); });
  var precoDe=function(x){ var pn=(cu.precos||{})[x.l.material]; if(temValor(pn)) return {m:Number(pn),g:"preço desta obra"};
    if(!legado){ var mc=materialCad(x.l.material); if(mc&&Number(mc.precoUnitario)>0) return {m:Number(mc.precoUnitario),g:"cadastro de materiais"};
      var mq=x.l.cpfl&&x.l.cpfl!==x.l.material?materialCad(x.l.cpfl):null; if(mq&&Number(mq.precoUnitario)>0) return {m:Number(mq.precoUnitario),g:"cadastro de materiais (equivalente da planilha)"};
      return x.ref>0?{m:x.ref,g:"referência"}:{m:0,g:""}; }
    var m=0, g=""; grupos.forEach(function(gr){ var v=Number((x.cot||{})[gr]); if(excl.indexOf(gr)<0&&v>0&&(!m||v<m)){ m=v; g=gr; } }); return {m:m,g:g}; };
  if(alvo==="__materiais"){
    a.sec("Total dos materiais","Colunas K e L da lista e células G4 a J4 da planilha.");
    SECOES_LISTA.forEach(function(sec){
      var ls=C.linhas.filter(function(x){ return x.l.secao===sec&&x.qtd; }), s=0, t=[];
      ls.forEach(function(x){ var p=precoDe(x), v=x.qtd*p.m; s+=v; if(v) t.push(x.l.descricao+": "+fmtQtd(x.qtd)+" × "+num(p.m,4)+" = "+num(v,2)); });
      var st=Math.trunc(Number((Number(s.toPrecision(15))*100).toPrecision(15)))/100;
      var pa=a.passo({t:"Subtotal "+sec.toLowerCase(),f:"Σ (quantidade "+(C.porCotacao?"para cotação":"de projeto")+" × menor cotação), truncado em 2 casas",
        v:(t.slice(0,60).join("\n")||"Nenhum material com preço")+(t.length>60?"\n…":""),r:brl(st),fonte:"Aba Custos e resultado, cotação dos materiais"});
      a.confere(pa,"Subtotal "+sec.toLowerCase(),st,C.subtotais[sec]);
    });
    var pt=a.passo({t:"Total de materiais",f:"Soma dos subtotais das seções",v:SECOES_LISTA.map(function(s){ return brl(C.subtotais[s]); }).join(" + "),r:brl(C.materiais)});
    var soma3=SECOES_LISTA.reduce(function(t,s){ return t+C.subtotais[s]; },0);
    a.confere(pt,"Total de materiais",Math.trunc(Number((Number(soma3.toPrecision(15))*100).toPrecision(15)))/100,C.materiais);
    return {seletor:seletor};
  }
  if(alvo==="__servicos"){
    a.sec("Serviços, impostos e resultado","Linhas 2 a 40 da aba CUSTOS DE SERVIÇOS.");
    var s2=cu.servicos||{}, D2=nCusto(s2.total), E5=nCusto(s2.pctAssessoria), E8=nCusto(s2.pctMaoDeObra), E11=1-E5-E8;
    var D15=D2*E5, D23=D2*E8, D33=D2*E11;
    var p1=a.passo({t:"Notas fiscais",f:"Projeto = serviços × % assessoria · mão de obra = serviços × % mão de obra · revenda = serviços × (1 − as duas)",
      v:"Projeto = "+num(D2,2)+" × "+pct(E5)+" = "+num(D15,2)+"\nMão de obra = "+num(D2,2)+" × "+pct(E8)+" = "+num(D23,2)+"\nRevenda = "+num(D2,2)+" × "+pct(E11)+" = "+num(D33,2),r:brl(D2)});
    a.confere(p1,"N.F. projeto",D15,sv.nfProjeto); a.confere(p1,"N.F. mão de obra",D23,sv.nfMaoDeObra); a.confere(p1,"N.F. revenda",D33,sv.nfRevenda);
    var soma=function(base,l){ return l.reduce(function(s,x){ return s+base*x.aliquota; },0); };
    var tP=soma(D15,impostosDaNota(cu,"projeto")), tR=soma(D33,impostosDaNota(cu,"revenda"));
    var inss=inssDaObra(cu), eq=nCusto(cu.impostos&&cu.impostos.equipamentos), tM=soma(D23,impostosDaNota(cu,"maoDeObra"))+D23*inss*(1-eq);
    var p2=a.passo({t:"Impostos",f:"Cada imposto = valor da nota × alíquota; INSS = mão de obra × alíquota × (1 − equipamentos)",
      v:"Projeto: "+impostosDaNota(cu,"projeto").map(function(x){ return x.imposto+" "+pct(x.aliquota)+" = "+num(D15*x.aliquota,2); }).join(", ")+
        "\nMão de obra: "+impostosDaNota(cu,"maoDeObra").map(function(x){ return x.imposto+" "+pct(x.aliquota)+" = "+num(D23*x.aliquota,2); }).join(", ")+
        ", INSS "+pct(inss)+" × (1 − "+pct(eq)+") = "+num(D23*inss*(1-eq),2)+
        "\nRevenda: "+impostosDaNota(cu,"revenda").map(function(x){ return x.imposto+" "+pct(x.aliquota)+" = "+num(D33*x.aliquota,2); }).join(", "),
      r:brl(tP+tM+tR),fonte:"Custos e impostos padrão, ou os da obra"});
    a.confere(p2,"Impostos do projeto",tP,sv.totalProjeto); a.confere(p2,"Impostos da mão de obra",tM,sv.totalMaoDeObra); a.confere(p2,"Impostos da revenda",tR,sv.totalRevenda);
    var res=s2.total===undefined||s2.total===null||s2.total===""?null:D15+D23+D33-tP-tM-nCusto(s2.entradaMateriais)-tR-op.total;
    var p3=a.passo({t:"Resultado líquido",f:"Resultado = notas − impostos − N.F. de entrada de materiais − custos operacionais",
      v:res===null?"Sem total de serviços: fica em branco, como na planilha":num(D2,2)+" − "+num(tP+tM+tR,2)+" − "+num(nCusto(s2.entradaMateriais),2)+" − "+num(op.total,2)+" = "+num(res,2),
      r:res===null?"—":brl(res)});
    if(res!==null) a.confere(p3,"Resultado líquido",res,C.resultado);
    return {seletor:seletor};
  }
  if(alvo==="__operacionais"){
    a.sec("Custos operacionais","Linhas 42 a 62 da aba CUSTOS DE SERVIÇOS.");
    var e=op.entradas, n=0;
    C.L.linhas.forEach(function(l){ if((l.regra.extras||[]).some(function(x){ return x.t==="poste"; })) n+=Number(l.final)||0; });
    var oc=cu.operacionais||{};
    var dias=arredExcel(n/3,0), via=dias/5*2, pen=n/3;
    var comb=(temValor(oc.combustivelKm)&&nCusto(oc.kmViagem)>0)?via*nCusto(oc.kmViagem)*nCusto(oc.combustivelKm):via*e.combustivel;
    var rod=comb+via*e.pedagio+(comb+via*e.pedagio)*nCusto(oc.manutencaoPct);
    var ref=dias*(e.cafe+(temValor(oc.almoco)?Number(oc.almoco):e.marmitex)+(temValor(oc.jantar)?Number(oc.jantar):e.marmitex))*e.funcionarios;
    var tot=e.valorPoste*n+e.projeto+e.trt+e.engenheiro+rod+ref+pen*e.diariaHotel*e.funcionarios+e.aluguelMes*e.mesesLocacao;
    var p4=a.passo({t:"Total de custos operacionais",
      f:"Postes da lista; dias = postes ÷ 3 arredondado; viagens = dias ÷ 5 × 2; pensão = postes ÷ 3\nTotal = valor por poste × postes + projeto + T.R.T. + engenheiro + rodoviários (combustível + pedágio + manutenção) + dias × (café + almoço + jantar) × funcionários + pensão × diária × funcionários + aluguel × meses",
      v:"Postes = "+n+" · dias = "+num(dias,2)+" · viagens = "+num(via,2)+" · pensão = "+num(pen,2)+"\n"+num(e.valorPoste,2)+" × "+n+" + "+num(e.projeto,2)+" + "+num(e.trt,2)+" + "+num(e.engenheiro,2)+
        " + rodoviários "+num(rod,2)+" + refeições "+num(ref,2)+
        " + "+num(pen,2)+" × "+num(e.diariaHotel,2)+" × "+e.funcionarios+" + "+num(e.aluguelMes,2)+" × "+e.mesesLocacao+" = "+num(tot,2),r:brl(tot)});
    a.confere(p4,"Número de postes",n,op.nPostes); a.confere(p4,"Custos operacionais",tot,op.total);
    return {seletor:seletor};
  }
  var x=C.linhas[Number(alvo)];
  a.sec(x.l.descricao,"Preço digitado nesta obra; sem ele, o automático (cadastro ou referência) ou a menor cotação antiga. Valor = quantidade × preço.");
  var p=precoDe(x);
  var pp=a.passo({t:"Preço unitário",f:"Preço = o digitado nesta obra; sem ele, o do cadastro de materiais ou o de referência (ou, em obra com cotações antigas, a menor cotação > 0)",
    v:temValor((cu.precos||{})[x.l.material])?"Preço do item = "+num(Number(cu.precos[x.l.material]),4):(grupos.map(function(g){ var v=x.cot[g]; return temValor(v)?g+" = "+num(v,4)+(excl.indexOf(g)>=0?" (excluído)":""):null; }).filter(Boolean).join("\n")||"Nenhum preço"),
    r:p.m?num(p.m,4)+" ("+p.g+")":"sem preço"});
  a.confere(pp,"Preço unitário",p.m,x.unit);
  var pv=a.passo({t:"Valor total",f:"Valor = quantidade "+(C.porCotacao?"para cotação":"de projeto")+" × preço",v:fmtQtd(x.qtd)+" × "+num(p.m,4)+" = "+num(x.qtd*p.m,2),r:brl(x.qtd*p.m)});
  a.confere(pv,"Valor total",x.qtd*p.m,x.total);
  return {seletor:seletor};
}

/* Origem da quantidade de um material, para o botão da lista. */
function textoOrigem(l){
  var t=[];
  l.partes.forEach(function(p){
    if(p.tipo==="elektro"){
      t.push("Fichas da Elektro (coluna do tipo de poste da obra):");
      p.itens.forEach(function(x){ t.push("  "+x.estrutura+" (no lugar de "+x.cpfl+(x.bitola?", bitola "+x.bitola:"")+"): "+x.n+" na obra × "+fmtQtd(x.qtd)+" = "+fmtQtd(x.n*x.qtd)+"   (postes "+x.postes.join(", ")+")"); });
      t.push("  Soma = "+fmtQtd(p.v));
    } else if(p.tipo==="extra"){
      t.push(p.rot+(p.cpfl&&p.cpfl!==l.material?" ["+p.cpfl+"]":"")+" = "+fmtQtd(p.v));
      (p.de||[]).slice(0,80).forEach(function(d){ t.push("  "+textoDe(d)); });
      if((p.de||[]).length>80) t.push("  …");
    } else if(p.tipo==="composicao"){
      t.push(p.cpfl&&p.cpfl!==l.material?"Composição da planilha (sem ficha da Elektro), material "+p.cpfl+":":"Composição das estruturas:");
      p.itens.forEach(function(x){ t.push("  "+x.estrutura+": "+x.n+" na obra × "+fmtQtd(x.qtd)+" = "+fmtQtd(x.n*x.qtd)+"   (postes "+x.postes.join(", ")+")"); });
      t.push("  Soma = "+fmtQtd(p.v));
    } else {
      t.push(p.rot+" = "+fmtQtd(p.v));
      (p.de||[]).slice(0,80).forEach(function(d){ t.push("  "+textoDe(d)); });
      if((p.de||[]).length>80) t.push("  …");
    }
  });
  if(!l.partes.length) t.push("Nenhuma estrutura ou conta desta obra leva este material.");
  t.push("");
  t.push("Quantidade de projeto = "+fmtQtd(l.soma)+(l.regra.arred&&l.projeto!==l.soma?" → para cima = "+fmtQtd(l.projeto):""));
  if(l.ajuste!==null) t.push("Ajuste digitado = "+fmtQtd(l.ajuste)+" → quantidade final = "+fmtQtd(l.final));
  t.push("Para cotação = "+fmtQtd(l.final)+" + "+num(l.margem*100,0)+"% ("+(l.grupo||"sem grupo")+") = "+fmtQtd(l.final*(1+l.margem))+" → "+fmtQtd(l.cotacao));
  return t.join("\n");
}
function textoDe(d){
  if(typeof d==="string") return d;
  if(d.vao) return "vão "+d.vao+": "+num(d.L)+" − "+num(d.a1,1)+" ("+(d.e1||"—")+") − "+num(d.a2,1)+" ("+(d.e2||"—")+") = "+d.util+" m úteis → "+d.n+" + 2 = "+d.total;
  var s=d.poste!==undefined?"poste "+d.poste:(d.circuito||"");
  if(d.chave) s+=" ("+d.chave+")";
  if(d.cabo) s+=" "+d.cabo;
  if(d.pot) s+=" · trafo "+num(d.pot)+" kVA";
  if(d.ramal) s+=" · "+d.ramal+" conjunto"+(d.ramal>1?"s":"");
  if(d.comp!==undefined) s+=" · "+num(d.comp)+" m × "+d.q;
  if(d.qtd!==undefined&&d.qtd!==1) s+=" → "+fmtQtd(d.qtd);
  return s;
}
function abrirOrigem(i){
  var o=S.rascunho; if(!o) return;
  var L=calcularLista(o), l=L.linhas[i]; if(!l) return;
  var bg=modal("Origem da quantidade",'<p style="margin:0 0 8px"><strong>'+esc(l.descricao)+"</strong></p>"+
    '<p class="note" style="margin:0 0 10px">'+esc(L.padrao?(l.elektro?"Código Elektro "+l.codigo+(l.cpfl?" · equivale a "+l.cpfl+" da planilha":""):"Sem código Elektro: material da planilha")+". Lista no padrão Elektro, arredondada para cima.":textoRegra(l.regra))+"</p>"+
    '<pre class="mono" style="white-space:pre-wrap;font-size:12px;line-height:1.55;margin:0">'+esc(textoOrigem(l))+"</pre>",function(){},"Fechar");
  var c=bg.querySelector(".modal-f .btn.ghost"); if(c) c.remove();
}

/* Tabelas auxiliares da lista, só leitura. */
/* Tabelas auxiliares da lista: cada quadro tem o seu editor. */
var APOIO_LISTA={
  engastamento:{t:"Engastamento por tipo de poste",campos:[["poste","Poste (ex.: 13/6)"],["engastamento","Engastamento (S, SC1, SC2…)"]],
    nota:"O código entra na lista pela composição de mesmo nome (BC10, BC15…) e as duas primeiras letras saem na TAG do poste."},
  elosTrafo:{t:"Elo do transformador",campos:[["potencia","Potência (kVA)","number"],["11","até 11 kV"],["11,9","até 23 kV"],["23","23 kV ou mais"]]},
  cunhaRamal:{t:"Cunha do ramal pela bitola",campos:[["bitola","Tag do cabo","number"],["conector","Conector"]]},
  afastamentos:{t:"Afastamento do espaçador",campos:[["estrutura","Estrutura"],["afastamento","Afastamento (m)","number"]]},
  espacadores:{t:"Espaçadores por vão útil",campos:[["distancia","Vão útil até (m)","number"],["espacadores","Espaçadores","number"]]},
  terminalSub:{t:"Terminal do circuito subterrâneo",campos:[["bitola","Bitola (mm²)","number"],["terminal","Terminal"]]}
};
var PARAM_LISTA=[["folgaSecundario","Folga do cabo secundário (%)",100],["folgaPrimario","Folga do cabo primário (%)",100],["rabichoMetros","Rabicho por ramal (m)",1],
  ["neutroKgPorMetro","Neutro nu 1/0 CA (kg/m)",1],["ligacoesConjunto1","Ramal: 1 conjunto até (ligações)",1],["ligacoesConjunto2","Ramal: 2 conjuntos até (ligações)",1],["perfuracoesIP","Perfurações por ramal de IP",1]];
/* Tabelas auxiliares da lista são normativas: a alteração vai para o rascunho
   e só entra no cálculo depois de publicada, com data de vigência. */
async function gravarTabelasLista(muda,oque){
  muda(abrirRascunho("lista_tabelas"));
  toast(oque+": guardado no rascunho. Publique a revisão para valer."); render(); return true;
}
function editarParametrosLista(){
  var p=(catTela("lista_tabelas")||{}).parametros||{};
  modal("Parâmetros da lista",'<div class="fgrid">'+PARAM_LISTA.map(function(x){ var v=p[x[0]];
      return '<div class="fld c3"><label>'+esc(x[1])+'</label><input type="number" step="any" min="0" data-pl="'+x[0]+'" value="'+(v===null||v===undefined?"":esc(Number((Number(v)*x[2]).toPrecision(12))))+'"></div>'; }).join("")+"</div>",
    async function(bg){ var n={}; PARAM_LISTA.forEach(function(x){ var i=bg.querySelector('[data-pl="'+x[0]+'"]'); n[x[0]]=i.value===""?null:Number((Number(i.value)/x[2]).toPrecision(12)); });
      return await gravarTabelasLista(function(t){ t.parametros=Object.assign({},t.parametros||{},n); },"Parâmetros"); });
}
function editarApoioLista(k){
  var cfg=APOIO_LISTA[k], linhas=((catTela("lista_tabelas")||{})[k]||[]).map(function(x){ return Object.assign({},x); });
  var linha=function(r){ return "<tr>"+cfg.campos.map(function(c){ return '<td><input type="'+(c[2]||"text")+'" step="any" data-ac="'+esc(c[0])+'" value="'+esc(r[c[0]]===null||r[c[0]]===undefined?"":r[c[0]])+'" style="width:100%"></td>'; }).join("")+
    '<td style="text-align:right"><button class="btn danger sm" type="button" data-arm>Tirar</button></td></tr>'; };
  var bg=modal(cfg.t,(cfg.nota?'<p class="note" style="margin:0 0 10px">'+esc(cfg.nota)+"</p>":"")+
    '<div class="tbl-wrap" style="max-height:420px;overflow:auto"><table><thead><tr>'+cfg.campos.map(function(c){ return "<th>"+esc(c[1])+"</th>"; }).join("")+'<th style="width:70px"></th></tr></thead><tbody data-ab>'+
    linhas.map(linha).join("")+'</tbody></table></div><button class="btn ghost sm" type="button" data-aadd style="margin-top:8px">Incluir linha</button>',
    async function(bg){
      var l=[]; bg.querySelectorAll("[data-ab] tr").forEach(function(tr){ var r={}, vazio=true;
        cfg.campos.forEach(function(c){ var i=tr.querySelector('[data-ac="'+c[0]+'"]'), v=i.value.trim(); if(v!=="") vazio=false;
          r[c[0]]=c[2]==="number"?(v===""?null:Number(v)):v; });
        if(!vazio) l.push(r); });
      return await gravarTabelasLista(function(t){ t[k]=l; },cfg.t); });
  var tb=bg.querySelector("[data-ab]");
  bg.querySelector("[data-aadd]").addEventListener("click",function(){ var r={}; cfg.campos.forEach(function(c){ r[c[0]]=""; }); tb.insertAdjacentHTML("beforeend",linha(r)); });
  tb.addEventListener("click",function(e){ var b=e.target.closest("[data-arm]"); if(b) b.closest("tr").remove(); });
}
function viewListaApoio(){
  var T=tabLista(), p=parLista(), ed=can("norm.edit");
  var h='<div class="phead"><div><h2>Lista — tabelas auxiliares</h2><p class="desc">'+esc(T.regra||"")+"</p></div></div>";
  h+=barraRevisao("lista_tabelas");
  h+='<p class="note" style="margin:-4px 0 14px">'+esc(T.nota||"")+"</p>";
  var tab=function(tit,cab,linhas,chave){ return '<div class="panel"><div class="panel-h"><h3>'+esc(tit)+"</h3>"+
    (ed?'<button class="btn ghost sm" data-apoio="'+chave+'">Editar</button>':"")+'</div><div class="tbl-wrap"><table><thead><tr>'+
    cab.map(function(c){ return "<th>"+esc(c)+"</th>"; }).join("")+"</tr></thead><tbody>"+
    linhas.map(function(l){ return "<tr>"+l.map(function(c){ return '<td class="mono">'+esc(c===null||c===undefined?"—":c)+"</td>"; }).join("")+"</tr>"; }).join("")+"</tbody></table></div></div>"; };
  h+='<div class="grid g2" style="gap:14px">'+
    tab("Parâmetros",["Parâmetro","Valor"],[["Folga do cabo secundário",num(p.folgaSec*100,0)+"%"],["Folga do cabo primário",num(p.folgaPrim*100,0)+"%"],
      ["Rabicho por ramal",num(p.rabicho,2)+" m"],["Neutro nu 1/0 CA",num(p.kgNeutro,4)+" kg/m"],["Ramal: 1 conjunto até",p.lig1+" ligações"],
      ["Ramal: 2 conjuntos até",p.lig2+" ligações"],["Perfurações por ramal de IP",p.perfIP]],"__parametros")+
    tab("Engastamento por tipo de poste",["Poste","Engastamento"],(T.engastamento||[]).map(function(x){ return [x.poste,x.engastamento]; }),"engastamento")+
    tab("Elo do transformador",["Potência (kVA)","até 11 kV","até 23 kV","23 kV ou mais"],(T.elosTrafo||[]).map(function(x){ return [num(x.potencia),x["11"],x["11,9"],x["23"]]; }),"elosTrafo")+
    tab("Cunha do ramal pela bitola",["Tag do cabo","Conector"],(T.cunhaRamal||[]).map(function(x){ return [x.bitola,x.conector]; }),"cunhaRamal")+
    tab("Afastamento do espaçador",["Estrutura","Afastamento (m)"],(T.afastamentos||[]).map(function(x){ return [x.estrutura,num(x.afastamento,1)]; }),"afastamentos")+
    tab("Espaçadores por vão útil",["Vão útil até (m)","Espaçadores"],(T.espacadores||[]).map(function(x){ return [x.distancia,x.espacadores]; }),"espacadores")+
    tab("Terminal do circuito subterrâneo",["Bitola (mm²)","Terminal"],(T.terminalSub||[]).map(function(x){ return [x.bitola,x.terminal]; }),"terminalSub")+
    "</div>";
  return h;
}
function ligarListaApoio(){
  document.querySelectorAll("[data-apoio]").forEach(function(b){ b.addEventListener("click",function(){
    var k=b.getAttribute("data-apoio"); if(k==="__parametros") editarParametrosLista(); else editarApoioLista(k); }); });
}

/* ---------- auditoria da lista de materiais ---------- */
function audLista(a,o,aud){
  if(!items("lista_modelo").length) return {aviso:"As tabelas da lista de materiais não estão carregadas."};
  // Obra Elektro: a auditoria refaz a lista da planilha (o roteiro). A troca de cada
  // linha pelo material da Elektro vem depois e aparece no botão Origem da lista.
  var L=calcularListaPlanilha(o);
  if(!L.postes.length) return {aviso:"Nenhum poste com vãos. A lista sai dos postes e vãos da obra."};
  if(usaListaElektro(o)) a.sec("Lista da planilha, antes da troca pelos materiais da Elektro","Na obra Elektro a lista da tela é a da planilha com cada material trocado pelo da Elektro (botão Origem de cada linha). Aqui se refaz a conta da planilha.");
  var com=L.linhas.map(function(l,i){ return {l:l,i:i}; }).filter(function(x){ return x.l.final||x.l.projeto||x.l.ajuste!==null; });
  var alvo=String(aud.alvo||"__estruturas");
  var valido=alvo==="__estruturas"||alvo==="__postes"||com.some(function(x){ return String(x.i)===alvo; });
  if(!valido) alvo="__estruturas";
  aud.alvo=alvo;
  var seletor=audSelect("Ver","alvo",[["__estruturas","Estruturas da obra"],["__postes","Linha de cada poste"]].concat(
    com.map(function(x){ return [String(x.i),x.l.descricao+" · "+fmtQtd(x.l.final)]; })),alvo);

  /* Contagem refeita à parte, a partir do esforço mecânico. */
  var mec=calcularEsforcos(o), recont={};
  var soma=function(n,q){ if(!n) return; var s=String(n), m=s.match(/^([234])x(.+)$/), k=1; if(m){ k=Number(m[1]); s=m[2]; } s=nomeEstrutura(s); recont[s]=(recont[s]||0)+k*(q||1); };
  var porId={}; L.postes.forEach(function(P){ porId[P.id]=P; });
  mec.postes.forEach(function(r){
    var P=porId[r.id]||{};
    soma(r.nome); soma(r.estruturaPrim); soma(r.estruturaSec); soma(P.eng); if(P.ramal==="IP") soma("IP");
    soma(luminariaDoPoste(o,r.ponto)); soma(P.at); soma(r.estai);
  });
  L.flyTaps.forEach(function(f){ soma(f.ftp); soma(f.fts); });

  if(alvo==="__estruturas"){
    a.sec("Estruturas da obra","Linha 4 da aba LISTA DE MATERIAIS: quantas vezes cada nome aparece nas colunas W a AH do esforço.");
    var ks=Object.keys(L.cont).concat(Object.keys(recont)).filter(function(k,i,l){ return l.indexOf(k)===i; }).sort();
    var pe=a.passo({t:"Contagem dos nomes",
      f:"Quantidade da estrutura = número de postes com esse nome em alguma coluna; 2x, 3x e 4x na frente contam 2, 3 e 4",
      v:ks.map(function(k){ var c=L.cont[k]; return k+" = "+(recont[k]||0)+(c?"   (postes "+c.postes.join(", ")+")":""); }).join("\n"),
      r:ks.length+" nomes",fonte:"Aba de esforço mecânico; fly-taps nos pontos de conexão"});
    ks.forEach(function(k){ a.confere(pe,"Estrutura "+k,recont[k]||0,L.cont[k]?L.cont[k].n:0); });
    return {seletor:seletor};
  }

  if(alvo==="__postes"){
    a.sec("Linha de cada poste","Colunas W a AH do esforço e as chaves de procura que alimentam a lista.");
    L.postes.forEach(function(P){
      var r=P.r;
      a.passo({t:"Poste "+P.id+(r.nome?" · "+r.nome:""),
        f:"Cabos J·L·N·P = secundário de cada vão com o final 0 ou 1 (A1/0 no neutro)\nRamal = IP se todo o secundário é de 35 mm²; senão 1 conjunto até "+parLista().lig1+" ligações, 2 até "+parLista().lig2+
          "\nAterramento = APF (chave, para-raios, mergulho ou trafo com 1 ou 2 primários) · AP (cabo termina ou neutro só, poste acima de 9 m) · AS (idem, 9 m) · AIP (com luminária)",
        v:"Cabos = "+P.cel.map(function(c){ return c||"–"; }).join(" · ")+"\nEquipamento = "+(P.equipamento||"nenhum")+" · elos e alterações = "+(P.elo||"—")+
          "\nPrimária = "+(r.estruturaPrim||"—")+" · secundária = "+(r.estruturaSec||"—")+" · engastamento = "+(P.eng||"—")+
          "\nLigações no ponto = "+P.ligacoes+" → ramal = "+(P.ramal===0?"nenhum":P.ramal)+(P.cunhas.length?" · cunha "+P.cunhas.join(", "):"")+
          "\nLuminária = "+(P.lum||"nenhuma")+" · aterramento = "+(P.at||"nenhum")+" ("+P.atPorque+")"+
          (P.chaveSec?"\nChave das ferragens do secundário = "+P.chaveSec+(P.itaTrafo?" (ITA.ITA no poste do transformador: procura como ITA)":"")+(linhaTabela(tabLista().secundario,P.chaveSec)?"":" (não está na tabela: sem alças nem laços)"):"")+
          (P.chaveTerm?"\nChave dos terminais do trafo = "+P.chaveTerm:"")+
          (P.rabichos.length?"\nRabichos = "+P.rabichos.map(function(b){ return b+" mm²"; }).join(", "):""),
        r:[r.nome,r.estruturaPrim,r.estruturaSec,P.eng,P.ramal==="IP"?"IP":null,P.lum,P.at,r.estai].filter(Boolean).join(" · ")||"—",
        fonte:"Planilha, aba ESFORÇO MECÂNICO, colunas W a AH, EJ, EN, EO e CL a CO"});
    });
    return {seletor:seletor};
  }

  var l=L.linhas[Number(alvo)];
  a.sec(l.descricao,textoRegra(l.regra));
  var total=0;
  /* Composição refeita com a contagem acima. */
  if(l.regra.composicao){
    var lin=[], sc=0;
    items("composicao").forEach(function(e){
      (e.materiais||[]).forEach(function(m){
        if(m.material!==l.material) return;
        var n=recont[e.estrutura]||0; if(!n) return;
        sc+=n*Number(m.qtd); lin.push(e.estrutura+" = "+n+" na obra × "+fmtQtd(m.qtd)+" = "+fmtQtd(n*Number(m.qtd)));
      });
    });
    var pc=a.passo({t:"Composição das estruturas",f:"Σ (estruturas na obra × quantidade do material na estrutura)",
      v:(lin.join("\n")||"Nenhuma estrutura da obra leva este material")+(lin.length>1?"\nSoma = "+fmtQtd(sc):""),r:fmtQtd(sc),
      fonte:"Tabelas normativas, Composição das estruturas"});
    var dc=0; l.partes.forEach(function(p){ if(p.tipo==="composicao") dc=p.v; });
    a.confere(pc,"Composição",sc,dc);
    total+=sc;
  }
  /* Contas próprias, refeitas pelos vãos e pelos postes. */
  var par=parLista();
  l.partes.forEach(function(p){
    if(p.tipo==="composicao") return;
    var e=p.extra||{}, v=null, f="", txt="";
    var vaos=function(fn){ var s=0, ls=[]; (o.trechos||[]).forEach(function(t){ var c=Number(t.comprimento)||0; if(c&&fn(t)){ s+=c; ls.push(t.de+"–"+t.para+" "+num(c)+" m"); } }); return {s:s,ls:ls}; };
    if(e.t==="cabo"){
      var nq=vaosNaQueda(o), ts=o.trechos||[];
      var vb=vaos(function(t){ return (t.classificacao==="P"||t.classificacao==="S"||t.classificacao==="IP")&&nq[ts.indexOf(t)]!==undefined&&String(bitolaVao(o,t,ts.indexOf(t))||"")===e.bitola; });
      var nr=0; L.postes.forEach(function(P){ P.rabichos.forEach(function(b){ if(String(b)===e.bitola) nr++; }); });
      v=arredCima(vb.s*(1+par.folgaSec)+nr*par.rabicho*(1+par.folgaSec));
      f="Cabo = (Σ vãos de "+e.bitola+" mm² + rabichos × "+num(par.rabicho,1)+" m) × (1 + "+num(par.folgaSec*100,0)+"%), para cima";
      txt="Vãos: "+(vb.ls.join(" + ")||"nenhum")+" = "+num(vb.s)+" m\nRabichos de "+e.bitola+" mm² = "+nr+"\n("+num(vb.s)+" + "+nr+" × "+num(par.rabicho,1)+") × "+num(1+par.folgaSec,2)+" = "+num((vb.s+nr*par.rabicho)*(1+par.folgaSec),2)+" → "+v;
    } else if(e.t==="primario"){
      var vp=vaos(function(t){ return t.classificacao==="P"||t.classificacao==="PR"; });
      var cp=arredCima(vp.s*(1+par.folgaPrim)*3);
      v=e.fator?cp*e.fator:cp;
      f="Cabo primário = Σ vãos primários × (1 + "+num(par.folgaPrim*100,0)+"%) × 3 fases, para cima"+(e.fator?"; aqui ÷ 3":"");
      txt="Vãos: "+(vp.ls.join(" + ")||"nenhum")+" = "+num(vp.s)+" m\n"+num(vp.s)+" × "+num(1+par.folgaPrim,2)+" × 3 = "+num(vp.s*(1+par.folgaPrim)*3,2)+" → "+cp+(e.fator?"\n"+cp+" ÷ 3 = "+num(v,2):"");
    } else if(e.t==="neutroKg"){
      var vn=vaos(function(t){ return t.classificacao==="N"||t.classificacao==="PR"; });
      var m1=arredCima(vn.s*(1+par.folgaSec)); v=arredCima(m1*(e.fator||par.kgNeutro));
      f="Neutro = Σ vãos de neutro × (1 + "+num(par.folgaSec*100,0)+"%), para cima; × "+num(e.fator||par.kgNeutro,4)+" kg/m, para cima";
      txt="Vãos: "+(vn.ls.join(" + ")||"nenhum")+" = "+num(vn.s)+" m → "+m1+" m × "+num(e.fator||par.kgNeutro,4)+" = "+num(m1*(e.fator||par.kgNeutro),2)+" → "+v+" kg";
    } else if(e.t==="poste"){
      v=mec.postes.filter(function(r){ return r.nome===e.poste; }).length;
      f="Postes = número de postes do tipo "+e.poste; txt="Postes "+mec.postes.filter(function(r){ return r.nome===e.poste; }).map(function(r){ return r.id; }).join(", ");
    } else if(e.t==="trafo"){
      var ps=L.postes.filter(function(P){ return ehPotenciaTrafo(P.equipamento)&&potenciaDoEquip(P.equipamento)===Number(e.potencia); });
      v=ps.length; f="Transformadores = postes com equipamento "+num(e.potencia)+" ou CE"+num(e.potencia); txt="Postes "+(ps.map(function(P){ return P.id; }).join(", ")||"nenhum");
    } else if(e.t==="eloTrafo"){
      var nm=l.material.replace(/^Elo fusível /,""), pt=L.trafos.filter(function(t){ return t.elo===nm; });
      v=pt.length*3; f="Elo = tabela do elo do transformador pela potência e pela tensão primária ("+(L.info.tensao?num(L.info.tensao,1)+" kV":"—")+"), 3 por transformador";
      txt=pt.map(function(t){ return "Poste "+t.poste+": "+num(t.pot)+" kVA → elo "+t.elo+" × 3"; }).join("\n")||"Nenhum transformador com este elo";
    } else if(e.t==="elo"||e.t==="lamina"){
      var pe2=L.postes.filter(function(P){ return e.t==="lamina"?P.elo==="LD":(eloNumerico(P.elo)&&Number(String(P.elo).replace(",","."))===Number(e.numero)); });
      v=pe2.length*3; f="Quantidade = postes com "+(e.t==="lamina"?"LD":e.numero)+" na coluna Elos e alterações × 3"; txt="Postes "+(pe2.map(function(P){ return P.id; }).join(", ")||"nenhum");
    } else if(e.t==="tabSec"||e.t==="terminal"){
      var tabl=e.t==="tabSec"?tabLista().secundario:tabLista().terminais, cols=e.col==="M10"?["M10X45","M10X60","M10X75"]:[e.col], ls2=[];
      v=0; L.postes.forEach(function(P){ var ch=e.t==="tabSec"?P.chaveSec:P.chaveTerm; if(!ch) return; var ln=linhaTabela(tabl,ch); if(!ln) return;
        var q=cols.reduce(function(s,c){ return s+(Number((ln.qtd||{})[c])||0); },0); if(q){ v+=q; ls2.push("Poste "+P.id+" ("+ch+") → "+q); } });
      f=(e.t==="tabSec"?"Ferragens do secundário":"Terminais do transformador")+" = soma da tabela pela chave de cada poste"; txt=ls2.join("\n")||"Nenhum poste";
    } else if(e.t==="cunhaRamal"){
      var ls3=[]; v=0; L.postes.forEach(function(P){ var q=P.cunhas.filter(function(c){ return c===e.cn; }).length; if(q){ v+=q; ls3.push("Poste "+P.id+" → "+q); } });
      f="Cunha do ramal = um conector por conjunto, pela maior bitola do poste (a segunda no segundo conjunto)"; txt=ls3.join("\n")||"Nenhum poste";
    } else if(e.t==="rabicho"||e.t==="conector4"){
      var c1=L.postes.filter(function(P){ return P.ramal===1; }).length, c2=L.postes.filter(function(P){ return P.ramal===2; }).length, aa=c1*3+c2*6;
      var ativo=e.t==="rabicho"?L.ligacao===LIGACAO_RABICHO:!(e.so==="conector"&&L.ligacao===LIGACAO_RABICHO);
      v=ativo?aa*(e.t==="rabicho"?(e.fator||1):1):0;
      f="Ramais = postes com 1 conjunto × 3 + postes com 2 conjuntos × 6"+(e.t==="rabicho"?" (só com rabicho)":" (só com conector de 4 derivações)")+(e.fator&&e.fator<1?", ÷ 3":"");
      txt=c1+" × 3 + "+c2+" × 6 = "+aa+(ativo?"":" → ligação "+L.ligacao.toLowerCase()+": 0")+(ativo&&e.fator&&e.fator<1?" ÷ 3 = "+num(v,2):"");
    } else if(e.t==="perfIP"){
      var ni=L.postes.filter(function(P){ return P.ramal==="IP"; }).length; v=ni*(e.fator||par.perfIP);
      f="Perfurações = ramais de IP × "+(e.fator||par.perfIP); txt=ni+" × "+(e.fator||par.perfIP)+" = "+v;
    } else if(e.t==="espacadores"){
      v=0; var ls4=[]; (L.extras.espacadores.de||[]).forEach(function(x){ v+=x.total;
        ls4.push(x.vao+": "+num(x.L)+" − "+num(x.a1,1)+" ("+(x.e1||"—")+") − "+num(x.a2,1)+" ("+(x.e2||"—")+") = "+x.util+" m úteis → "+x.n+" + 2 = "+x.total); });
      f="Por vão primário: vão útil = comprimento − afastamento das duas estruturas, para baixo; espaçadores = tabela + 2"; txt=ls4.join("\n")||"Nenhum vão primário";
    } else { v=p.v; f=p.rot; txt=fmtQtd(p.v); }
    var pp=a.passo({t:p.rot,f:f,v:txt,r:fmtQtd(v),fonte:"Planilha, aba LISTA DE MATERIAIS, coluna C"});
    a.confere(pp,p.rot,v,p.v);
    total+=v;
  });
  var proj=l.regra.arred?arredCima(total):Number(Number(total).toPrecision(15));
  if(l.mergulho) proj=0;
  var pt2=a.passo({t:"Quantidade de projeto",f:"Projeto = soma das parcelas"+(l.regra.arred?", arredondada para cima":""),
    v:l.mergulho?"Linha do mergulho → 0 sem o vão de mergulho correspondente":"Soma = "+fmtQtd(total)+(l.regra.arred?" → "+fmtQtd(proj):""),r:fmtQtd(proj)});
  a.confere(pt2,"Quantidade de projeto",proj,l.projeto);
  var fin=l.ajuste!==null?l.ajuste:proj, cot=fin?arredCima(fin+fin*l.margem):0;
  var pf=a.passo({t:"Quantidade final e para cotação",f:"Final = ajuste digitado, se houver; senão projeto\nCotação = final + final × margem do grupo, para cima",
    v:"Final = "+(l.ajuste!==null?"ajuste "+fmtQtd(l.ajuste):"projeto "+fmtQtd(proj))+"\nCotação = "+fmtQtd(fin)+" + "+fmtQtd(fin)+" × "+num(l.margem,2)+" = "+fmtQtd(fin*(1+l.margem))+" → "+fmtQtd(cot),
    r:fmtQtd(cot),fonte:"Margem do grupo "+(l.grupo||"—")+" na tabela Lista — linhas e origem"});
  a.confere(pf,"Quantidade final",fin,l.final);
  a.confere(pf,"Quantidade para cotação",cot,l.cotacao);
  return {seletor:seletor};
}

/* ==========================================================================
   AUDITORIA DE CÁLCULO

   Cada tela com conta tem o botão "Auditoria de cálculo". Ele abre o passo a
   passo: a regra, a regra com os números desta obra, o resultado e de onde
   veio cada valor (folha de dados, cadastro, tabela normativa ou planilha).

   As contas são refeitas aqui, à parte do motor, e comparadas com o que a
   tela mostra. Se algum valor não bater, o passo fica marcado e o rodapé diz
   quantos. É a garantia de que o passo a passo descreve a mesma conta que a
   tela fez. As consultas a tabelas (tração, coeficiente, geometria) usam as
   mesmas funções de busca da tela: o que se confere é a aritmética e a regra.
   ========================================================================== */
var AUD_TITULO={folha:"Folha de dados",topologia:"Demanda e transformadores",queda:"Queda de tensão",
  esforco:"Esforço mecânico",cintasobra:"Cintas e suporte",cintas:"Diâmetro de poste e cintas",lista:"Lista de materiais",custos:"Custos e resultado",cronograma:"Cronograma",tags:"TAGs do projeto",documentos:"Documentos",validacao:"Validação"};
var NOME_CLASSE={S:"Secundária",P:"Primária e Secundária",PR:"Primária",IP:"Iluminação pública",M:"Mergulho",N:"Neutro"};

function audVazio(v){ return v===null||v===undefined||v===""; }
function audIgual(a,b){
  if(audVazio(a)||audVazio(b)) return audVazio(a)&&audVazio(b);
  var x=Number(a), y=Number(b);
  var numerico=(typeof a==="number"||typeof b==="number"||typeof a==="boolean"||typeof b==="boolean")&&!isNaN(x)&&!isNaN(y);
  if(numerico) return Math.abs(x-y)<=1e-6*Math.max(1,Math.abs(x),Math.abs(y));
  return String(a)===String(b);
}
function audN(v){
  if(audVazio(v)) return "vazio";
  if(typeof v==="boolean") return v?"sim":"não";
  if(typeof v==="number") return v.toLocaleString("pt-BR",{maximumFractionDigits:6});
  return String(v);
}
function audAng(a){ return audVazio(a)?"—":num(Number(a))+"°"; }

function novaAuditoria(){
  var a={itens:[],difs:[],conferidos:0,n:0,vistos:{}};
  a.sec=function(t,sub){ a.itens.push({sec:t,sub:sub||""}); };
  a.passo=function(p){ a.n++; p.n=a.n; p.difs=[]; a.itens.push(p); return p; };
  /* Compara o valor refeito aqui com o da tela. O mesmo rótulo conferido duas
     vezes (no detalhe e no resumo) conta uma vez só no rodapé. */
  a.confere=function(p,rotulo,refeito,tela){
    var igual=audIgual(refeito,tela), novo=!a.vistos[rotulo];
    a.vistos[rotulo]=1;
    if(novo) a.conferidos++;
    if(igual) return true;
    var d={rotulo:rotulo,refeito:audN(refeito),tela:audN(tela)};
    if(p) p.difs.push(d);
    if(novo) a.difs.push(d);
    return false;
  };
  return a;
}

function audTabela(t){
  var ehNum=function(i){ return (t.num||[]).indexOf(i)>=0; };
  return '<div class="aud-tab"><table><thead><tr>'+t.cab.map(function(c,i){
      return "<th"+(ehNum(i)?' class="num"':"")+">"+esc(c)+"</th>"; }).join("")+"</tr></thead><tbody>"+
    t.linhas.map(function(l){
      var cel=Array.isArray(l)?l:l.cel, cls=[];
      if(l.marca) cls.push("aud-marca");
      if(l.dif) cls.push("fora");
      return "<tr"+(cls.length?' class="'+cls.join(" ")+'"':"")+">"+cel.map(function(c,i){
        return "<td"+(ehNum(i)?' class="num"':"")+">"+esc(audVazio(c)?"—":c)+"</td>"; }).join("")+"</tr>"; }).join("")+
    "</tbody></table></div>";
}
function audCorpo(a){
  return a.itens.map(function(x){
    if(x.sec) return '<div class="aud-sec"><h4>'+esc(x.sec)+"</h4>"+(x.sub?"<p>"+esc(x.sub)+"</p>":"")+"</div>";
    return '<div class="aud-passo'+(x.difs.length?" dif":"")+'"><div class="aud-n">'+String(x.n).padStart(2,"0")+'</div><div class="aud-c">'+
      '<div class="aud-t">'+esc(x.t)+"</div>"+
      (x.txt?'<p class="aud-txt">'+esc(x.txt)+"</p>":"")+
      (x.f?'<div class="aud-regra"><span>Fórmula</span>'+esc(x.f)+"</div>":"")+
      (x.v?'<div class="aud-conta"><span>Conta com os números da obra</span>'+esc(x.v)+"</div>":"")+
      (x.tab&&x.tab.linhas.length?audTabela(x.tab):"")+
      (audVazio(x.r)?"":'<div class="aud-r">Resultado<b>'+esc(x.r)+"</b></div>")+
      (x.fonte?'<div class="aud-fonte">Fonte: '+esc(x.fonte)+"</div>":"")+
      (x.alerta?'<div class="aud-alerta">'+esc(x.alerta)+"</div>":"")+
      x.difs.map(function(d){ return '<div class="aud-alerta">Conferência: '+esc(d.rotulo)+" refeito aqui dá "+esc(d.refeito)+
        ", a tela mostra "+esc(d.tela)+".</div>"; }).join("")+
      "</div></div>";
  }).join("");
}
function audSelect(rotulo,chave,ops,valor){
  return '<div class="fld"><label>'+esc(rotulo)+'</label><select data-aud="'+chave+'">'+ops.map(function(p){
    return '<option value="'+esc(p[0])+'"'+(String(p[0])===String(valor)?" selected":"")+">"+esc(p[1])+"</option>"; }).join("")+"</select></div>";
}
function audCorte(ctx){ return ctx.funcao+" com "+ctx.casas+" casa"+(ctx.casas===1?"":"s"); }

/* ---------- apoio às contas escritas ---------- */
/* Soma escrita parcela por parcela: "4 + 4 + 2 = 10". */
function audSoma(vals,d){
  var tot=vals.reduce(function(s,v){ return s+(Number(v)||0); },0);
  if(!vals.length) return {txt:"0",tot:0};
  if(vals.length===1) return {txt:num(vals[0],d),tot:tot};
  return {txt:vals.map(function(v){ return num(v,d); }).join(" + ")+" = "+num(tot,d),tot:tot};
}
/* Carga de um ponto, escrita em três linhas: com os números, os produtos e o total. */
function audContaCarga(p,ctx,kvas,rotulo){
  var c1=Number(p.consT1)||0, c2=Number(p.consT2)||0, l1=Number(p.lumT1)||0, l2=Number(p.lumT2)||0, ce=Number(p.cargaEspecial)||0;
  var pc=(c1+c2)*kvas, p1=l1*ctx.potLum1, p2=l2*ctx.potLum2, tot=pc+p1+p2+ce;
  var ini=rotulo+" = ";
  var pad=new Array(ini.length-1).join(" ")+"= ";
  return ini+"("+c1+" + "+c2+") × "+num(kvas,4)+" + "+l1+" × "+num(ctx.potLum1,3)+" + "+l2+" × "+num(ctx.potLum2,3)+" + "+num(ce,2)+"\n"+
    pad+num(pc,4)+" + "+num(p1,3)+" + "+num(p2,3)+" + "+num(ce,2)+"\n"+
    pad+num(tot,3)+" kVA";
}
function audCargaPonto(p,ctx,kvas){
  return ((Number(p.consT1)||0)+(Number(p.consT2)||0))*kvas+(Number(p.lumT1)||0)*ctx.potLum1+
         (Number(p.lumT2)||0)*ctx.potLum2+(Number(p.cargaEspecial)||0);
}
/* Alinha as linhas seguintes de uma conta embaixo do primeiro "=". */
function audLinhas(ini,resto){
  var pad=new Array(Math.max(1,ini.length-1)).join(" ");
  return ini+resto.map(function(l,i){ return (i?pad:"")+l; }).join("\n");
}

/* ---------- folha de dados ---------- */
function audFolha(a,o){
  var mi=municipioInfo(o.municipio);
  a.sec("Município da obra","O município aponta a concessionária, as constantes e as tensões usadas em todas as contas.");
  a.passo({t:"Dados trazidos pelo município",
    f:"UF, concessionária e tensões = linha do município no cadastro de municípios",
    v:mi?"Município "+mi.municipio+" → UF "+mi.uf+" · concessionária "+mi.concessionaria+"\n"+
      "Tensão primária nominal = "+num(mi.tensaoPrimNominal,1)+" kV · classe de tensão = "+num(mi.classe15_25,0)+" kV\n"+
      "Tensão secundária = "+num(mi.tensaoSecFF,0)+" V fase-fase / "+num(mi.tensaoSecFN,0)+" V fase-neutro":
      "Município "+(o.municipio||"(em branco)")+" → não está no cadastro",
    r:mi?mi.concessionaria:"—",fonte:"Cadastros base, Municípios e constantes",
    alerta:mi?null:(o.municipio?"O município "+o.municipio+" não está no cadastro: as contas que dependem dele ficam vazias.":"Município da obra não preenchido.")});
  // Perfil de cálculo, refeito aqui: município cadastrado manda; fora dele, a concessionária da folha.
  var nomeC=mi?mi.concessionaria:o.concessionaria, cc=null;
  items("concessionarias").forEach(function(x){ if(x.nome===nomeC) cc=x; });
  var perfilA=cc&&cc.perfil==="Elektro"?"Elektro":"CPFL";
  var ppf=a.passo({t:"Cálculo da queda de tensão",
    f:"Concessionária = a do município cadastrado; fora do cadastro, a escolhida na folha\nCálculo = o perfil da concessionária (Grupo CPFL ou Elektro)",
    v:"Concessionária "+(nomeC||"(nenhuma)")+(mi?" (do município)":" (escolhida na folha)")+" → perfil "+(cc?(cc.perfil||"CPFL"):"não cadastrada, vale CPFL")+"\n"+
      (perfilA==="Elektro"?"Elektro: demanda por unidade da Tabela 17 em cada trecho, transformador pela Tabela 19 e cabos pela Tabela 26 (DIS-NOR-012)":
        "Grupo CPFL: demanda pelas constantes A e B e pelo Anexo 1, cabos pela GED 3667"),
    r:perfilA,fonte:"Cadastros base, Concessionárias"});
  a.confere(ppf,"Perfil de cálculo",perfilA,perfilObra(o));
  if(perfilA==="Elektro"){
    a.sec("Dados da Elektro","Entram na queda de tensão e no carregamento do transformador.");
    a.passo({t:"Tipo de consumidor e fator de projeção",
      f:"Tipo = coluna da Tabela 17 (A, B, C ou D)\nFator de projeção = multiplica a demanda da Tabela 17",
      v:"Tipo de consumidor = "+(o.tipoConsumidorElk||"em branco")+"\nFator de projeção = "+(Number(o.fatorProjecao)>0?num(Number(o.fatorProjecao),2):"em branco")+
        "\nCorte da queda = TRUNCAR com 2 casas, como a planilha da Elektro (os parâmetros de corte da folha não se aplicam)",
      r:(o.tipoConsumidorElk||"—")+" · "+(Number(o.fatorProjecao)>0?num(Number(o.fatorProjecao),2):"—"),
      fonte:"Folha de dados, Dados do projeto · Tabelas normativas, Elektro ("+rotuloRevisao("elektro")+")",
      alerta:(!o.tipoConsumidorElk||!(Number(o.fatorProjecao)>0))?"Sem tipo de consumidor ou sem fator de projeção a demanda fica zero.":null});
  }
  if(mi&&perfilA!=="Elektro"){
    var c=concessionariaInfo(mi.concessionaria);
    a.passo({t:"Constantes A e B",
      txt:"Entram na fórmula de demanda. Pertencem à concessionária: o município só aponta para ela.",
      f:"A e B = constantes da concessionária do município\nDemanda = A × (kWh)^B",
      v:"Concessionária "+mi.concessionaria+" → A = "+(c?num(c.constA,4):"—")+" · B = "+(c?num(c.constB,4):"—"),
      r:c?"A = "+num(c.constA,4)+" · B = "+num(c.constB,4):"—",fonte:"Cadastros base, Concessionárias",
      alerta:c?null:"A concessionária "+mi.concessionaria+" não está cadastrada."});
  }

  if(perfilA==="Elektro") return audFolhaFim(a,o);
  a.sec("Consumo estimado","Painel Consumo estimado: o consumo de cada tipo de consumidor pelo Anexo 1.");
  var total=0, partes=[];
  [["1",o.atividadeT1,o.ligacaoT1,Number(o.qtdT1)||0],["2",o.atividadeT2,o.ligacaoT2,Number(o.qtdT2)||0]].forEach(function(l){
    if(!l[1]) return;
    var k=consumoAnexo1(l[1],l[2]), sub=(k||0)*l[3];
    total+=sub; partes.push(sub);
    a.passo({t:"Consumidor tipo "+l[0],
      f:"kWh por consumidor = Anexo 1 (tipo de empreendimento × ligação)\nTotal do tipo = kWh por consumidor × quantidade de consumidores",
      v:"kWh por consumidor = Anexo 1 ("+l[1]+" × "+(l[2]?nomeLigacao(l[2]):"sem ligação")+") = "+(k===null?"não previsto":num(k)+" kWh/mês")+"\n"+
        "Total = "+(k===null?"0":num(k))+" × "+num(l[3])+" = "+num(sub)+" kWh/mês",
      r:num(sub)+" kWh/mês",fonte:"Tabelas normativas, Anexo 1 ("+rotuloRevisao("anexo1")+")",
      alerta:k===null?(l[2]?"O Anexo 1 não prevê essa ligação para esse tipo de empreendimento: o consumo deste tipo fica fora da conta.":"Ligação não escolhida."):null});
  });
  var pt=a.passo({t:"Consumo total do empreendimento",f:"Total = total do tipo 1 + total do tipo 2",
    v:"Total = "+audSoma(partes).txt+" kWh/mês",r:num(total)+" kWh/mês",
    txt:"O mesmo total aparece no rodapé da demanda, na aba Vãos entre pontos."});
  a.confere(pt,"Consumo total",total,consumoLoteamento(o));

  a.sec("Fatores do tipo de empreendimento");
  var e=empreendimentoInfo(o.tipoEmpreendimento), fp=e?e.fatorPotencia:1;
  a.passo({t:"Fator de potência",
    txt:"Corrige a parcela dos consumidores na demanda. Também escolhe a coluna da queda unitária do cabo quando o fator de potência dos cabos está em branco nos parâmetros de cálculo.",
    f:"FP = fator de potência do tipo de empreendimento (1 quando o tipo não está cadastrado)",
    v:"Tipo "+(o.tipoEmpreendimento||"(em branco)")+" → FP = "+num(fp,2),r:num(fp,2),
    fonte:"Tabelas normativas, Tipos de empreendimento"});
  var fc, linhasF=["Digitado na folha: "+(o.fatorCarreg?num(o.fatorCarreg,3):"em branco")];
  if(o.fatorCarreg) fc=Number(o.fatorCarreg);
  else {
    linhasF.push("Tipo "+(o.tipoEmpreendimento||"(em branco)")+": "+(e&&e.kvatAdmissivel?num(e.kvatAdmissivel,3):"sem fator próprio"));
    if(e&&e.kvatAdmissivel) fc=Number(e.kvatAdmissivel);
    else {
      var tf=cat("trafos")&&cat("trafos").fatores, nuc=/núcleo/i.test(o.tipoEmpreendimento||"");
      var vf=tf&&(nuc?tf["Núcleo habitacional"]:tf["Loteamento"]);
      linhasF.push("Tabela de transformadores, "+(nuc?"núcleo habitacional":"loteamento")+": "+(vf?num(vf,3):"sem fator"));
      fc=vf?Number(vf):1.5;
      if(!vf) linhasF.push("Sem nenhum cadastro: 1,5");
    }
  }
  linhasF.push("Fator = "+num(fc,3));
  var tr1=(o.trafos||[]).filter(function(t){ return Number(t.potencia)>0; })[0];
  if(tr1) linhasF.push("KVAT do transformador "+tr1.id+" = "+num(fc,3)+" × "+num(tr1.potencia,1)+" = "+num(fc*Number(tr1.potencia),2)+" kVA");
  var pfc=a.passo({t:"Fator de carregamento do transformador",
    txt:"Potência que o transformador pode carregar: a nominal (KVAN) vezes o fator.",
    f:"Fator = o digitado na folha; em branco, o do tipo de empreendimento; sem esse, o da tabela de transformadores\nKVAT = fator × KVAN",
    v:linhasF.join("\n"),r:num(fc,3)});
  a.confere(pfc,"Fator de carregamento",fc,fatorCarregamento(o));
  return audFolhaFim(a,o);
}
function audFolhaFim(a,o){
  a.sec("Indicador de preenchimento","Barra de porcentagem no alto da folha.");
  var errs=validarObra(o), tot=totalCampos(o), pend=errs.filter(function(x){ return x.tipo==="obrigatorio"; }).length;
  a.passo({t:"Preenchimento da folha",
    f:"% = (campos visíveis − obrigatórios em branco) ÷ campos visíveis × 100, arredondado",
    v:audLinhas("% = ",["("+tot+" − "+pend+") ÷ "+tot+" × 100","= "+(tot-pend)+" ÷ "+tot+" × 100","= "+num((tot-pend)/tot,4)+" × 100",
      "= "+num((tot-pend)/tot*100,2)+" → "+Math.round((tot-pend)/tot*100)]),
    r:Math.round((tot-pend)/tot*100)+" %",
    txt:"Os campos visíveis dependem do tipo de pessoa: pessoa física não tem representantes legais, por exemplo."});
  return {};
}

/* ---------- demanda (vãos entre pontos) ---------- */
/* Pontos alimentados pelo transformador, refeitos à parte do motor. */
function audCircuito(o,trafoId){
  var tr=null; (o.trafos||[]).forEach(function(x){ if(String(x.id)===String(trafoId)) tr=x; });
  var raiz=tr&&tr.ponto?String(tr.ponto):null;
  var pts={}; (o.pontos||[]).forEach(function(p){ pts[String(p.id)]=p; });
  // Vãos do transformador, sem os só de primária; o sentido digitado não importa.
  var lig=(o.trechos||[]).filter(function(t){ return String(t.trafo||"")===String(trafoId)&&t.de&&t.para&&t.classificacao!=="PR"&&t.classificacao!=="M"; });
  var filhos={}, ordem=[], visto={}, gasto=lig.map(function(){ return false; });
  if(raiz){
    var fila=[raiz]; visto[raiz]=1; ordem.push(raiz);
    while(fila.length){
      var k=fila.shift();
      lig.forEach(function(t,i){
        if(gasto[i]) return;
        var outro=String(t.de)===k?String(t.para):(String(t.para)===k?String(t.de):null);
        if(outro===null) return;
        gasto[i]=true;
        if(visto[outro]) return;
        visto[outro]=1; ordem.push(outro); fila.push(outro);
        (filhos[k]=filhos[k]||[]).push({de:k,para:outro,comprimento:t.comprimento,bitola:t.bitola==="auto"?bitolaVao(o,t):t.bitola,classificacao:t.classificacao,trafo:t.trafo});
      });
    }
  }
  // Poste também em outro transformador: só a parte dele neste (homologação 11/12, mesma regra da tela).
  var comp=trafosPorPonto(o);
  ordem.forEach(function(k){ if(pts[k]&&comp[k]&&comp[k].length>1) pts[k]=parteDoPonto(pts[k],trafoId,comp[k]); });
  return {trafo:tr,raiz:raiz,pts:pts,filhos:filhos,ordem:ordem};
}
function audRefazDemanda(o,trafoId){
  var ctx=contextoCalculo(o), c=audCircuito(o,trafoId);
  var lista=c.ordem.map(function(k){ return c.pts[k]; }).filter(Boolean);
  var s={c1:0,c2:0,l1:0,l2:0,esp:0,nEsp:0};
  lista.forEach(function(p){
    s.c1+=Number(p.consT1)||0; s.c2+=Number(p.consT2)||0; s.l1+=Number(p.lumT1)||0; s.l2+=Number(p.lumT2)||0;
    var ce=Number(p.cargaEspecial)||0; s.esp+=ce; if(ce>0) s.nEsp++;
  });
  var nx=s.c1+s.c2, kwh=s.c1*(ctx.kwh1||0)+s.c2*(ctx.kwh2||0);
  var ok=!!(nx&&ctx.constA&&ctx.constB&&kwh);
  var pot=ok?Math.pow(kwh,ctx.constB):0;
  var bruto=ok?ctx.constA*pot:0;
  var fp=ctx.fatorPotencia||1;
  var kvas=ok?cortar(bruto/nx,"ARRED",4):0;
  var prodCons=(s.c1+s.c2)*kvas, parcCons=prodCons/fp;
  var diurna=cortar(parcCons+s.esp,"ARRED",4);
  var il1=s.l1*ctx.potLum1, il2=s.l2*ctx.potLum2, ilum=il1+il2;
  return {ctx:ctx,c:c,lista:lista,s:s,nx:nx,kwh:kwh,ok:ok,pot:pot,bruto:bruto,fp:fp,
    grupo:ok?cortar(bruto,"ARRED",4):0,kvas:kvas,prodCons:prodCons,parcCons:parcCons,
    diurna:diurna,il1:il1,il2:il2,ilum:ilum,noturna:cortar(diurna+ilum,"ARRED",4)};
}
function audTrafoEscolhido(o,aud){
  var ts=o.trafos||[]; if(!ts.length) return null;
  var id=aud.alvo;
  if(!ts.some(function(t){ return String(t.id)===String(id); })) id=ts[0].id;
  aud.alvo=String(id);
  return ts.filter(function(t){ return String(t.id)===String(id); })[0];
}
function audSeletorTrafo(o,tr){
  return audSelect("Transformador","alvo",(o.trafos||[]).map(function(t){
    return [t.id,"Transformador "+t.id+(t.potencia?" · "+num(t.potencia,1)+" kVA":"")]; }),tr.id);
}
function audEntradas(o,ctx,D){
  var l=["A = "+num(ctx.constA,4)+" · B = "+num(ctx.constB,4)+"   (concessionária do município "+(o.municipio||"—")+")",
    "kWh tipo 1 = "+num(ctx.kwh1)+"   (Anexo 1: "+(o.atividadeT1||"—")+" × "+(o.ligacaoT1?nomeLigacao(o.ligacaoT1):"—")+")"];
  if(o.atividadeT2) l.push("kWh tipo 2 = "+num(ctx.kwh2)+"   (Anexo 1: "+o.atividadeT2+" × "+(o.ligacaoT2?nomeLigacao(o.ligacaoT2):"—")+")");
  l.push("Luminária tipo 1 = "+num(ctx.potLum1,3)+" kVA   ("+(o.luminaria||"sem luminária")+")");
  if(o.luminaria2) l.push("Luminária tipo 2 = "+num(ctx.potLum2,3)+" kVA   ("+o.luminaria2+")");
  l.push("FP = "+num(D.fp,2)+"   (tipo de empreendimento "+(o.tipoEmpreendimento||"em branco")+")");
  l.push("Demanda com 4 casas decimais, arredondadas · corte da queda = "+audCorte(ctx)+"   (folha de dados)");
  return l.join("\n");
}

function audDemanda(a,o,aud){
  var tr=audTrafoEscolhido(o,aud);
  if(!tr) return {aviso:"Nenhum transformador lançado. A conta de demanda é feita por transformador."};
  if(perfilObra(o)==="Elektro") return audDemandaElk(a,o,aud,tr);
  var id=String(tr.id), D=audRefazDemanda(o,id), ctx=D.ctx, tela=demandaTrafo(o,id), corte="ARRED com 4 casas", cs=4;

  a.sec("Dados de entrada","Vêm da folha de dados e dos cadastros.");
  a.passo({t:"Valores de entrada",
    f:"A, B = constantes da concessionária · kWh = Anexo 1 (tipo × ligação) · consumo da luminária = tabela de luminárias · FP = tipo de empreendimento",
    v:audEntradas(o,ctx,D),fonte:"Cadastros base e tabelas normativas",
    alerta:(!ctx.constA||!ctx.constB)?"Sem constantes A e B: confira o município da obra.":
      (!ctx.kwh1?"Sem consumo do tipo 1 no Anexo 1: confira o tipo de empreendimento e a ligação.":null)});

  a.sec("Consumidores do transformador "+id);
  var col=function(k,d){ return audSoma(D.lista.map(function(p){ return Number(p[k])||0; }),d).txt; };
  var pp=a.passo({t:"Pontos alimentados",
    f:"Pontos = o do transformador e todos os ligados a ele pelos trechos do transformador "+id+"\nTotal de cada coluna = soma dos pontos",
    v:D.c.raiz?"Pontos a partir de "+D.c.raiz+": "+(D.lista.map(function(p){ return String(p.id); }).join(", ")||"nenhum")+"\n"+
      "Consumidores tipo 1 = "+col("consT1")+"\nConsumidores tipo 2 = "+col("consT2")+"\n"+
      "Luminárias tipo 1 = "+col("lumT1")+"\nLuminárias tipo 2 = "+col("lumT2")+"\n"+
      "Carga especial = "+col("cargaEspecial",2)+" kVA, em "+D.s.nEsp+" ponto"+(D.s.nEsp===1?"":"s"):
      "O transformador não tem ponto de instalação → nenhum ponto",
    tab:{cab:["Ponto","Consum. tipo 1","Consum. tipo 2","Lumin. tipo 1","Lumin. tipo 2","Carga especial (kVA)"],num:[1,2,3,4,5],
      linhas:D.lista.map(function(p){
        return [String(p.id)+(p.letra?" ("+String(p.letra).toUpperCase()+")":""),num(Number(p.consT1)||0),num(Number(p.consT2)||0),
          num(Number(p.lumT1)||0),num(Number(p.lumT2)||0),num(Number(p.cargaEspecial)||0,2)]; })},
    r:D.lista.length+" ponto"+(D.lista.length===1?"":"s")});
  a.confere(pp,"Pontos do circuito",D.lista.length,tela.pontos);

  var pnx=a.passo({t:"Número de consumidores do grupo (Nx)",
    f:"Nx = consumidores tipo 1 + consumidores tipo 2 (a carga especial não entra)",
    v:"Nx = "+D.s.c1+" + "+D.s.c2+" = "+D.nx+(D.s.nEsp?"   (carga especial em "+D.s.nEsp+" ponto"+(D.s.nEsp===1?"":"s")+": fica fora do Nx)":""),r:num(D.nx),
    txt:"A carga especial soma na demanda diurna, mas não conta como consumidor na divisão. Regra confirmada pelo João em 17/10/26."});
  a.confere(pnx,"Nx",D.nx,tela.grupo.nx);
  var pk=a.passo({t:"Consumo do grupo",
    f:"kWh do grupo = consumidores tipo 1 × kWh tipo 1 + consumidores tipo 2 × kWh tipo 2",
    v:audLinhas("kWh = ",[D.s.c1+" × "+num(ctx.kwh1)+" + "+D.s.c2+" × "+num(ctx.kwh2),
      "= "+num(D.s.c1*(ctx.kwh1||0))+" + "+num(D.s.c2*(ctx.kwh2||0)),"= "+num(D.kwh)+" kWh/mês"]),
    r:num(D.kwh)+" kWh/mês"});
  a.confere(pk,"kWh do grupo",D.ok?D.kwh:0,tela.grupo.kwhTotal);

  a.sec("Demanda");
  var pg=a.passo({t:"Demanda do grupo",f:"kVA do grupo = A × (kWh do grupo)^B, cortado em "+corte,
    v:D.ok?audLinhas("kVA = ",[num(ctx.constA,4)+" × "+num(D.kwh)+"^"+num(ctx.constB,4),"= "+num(ctx.constA,4)+" × "+num(D.pot,4),
      "= "+num(D.bruto,4)+" → "+num(D.grupo,cs)]):"Nx = "+D.nx+", kWh = "+num(D.kwh)+", A = "+num(ctx.constA,4)+", B = "+num(ctx.constB,4)+" → sem conta, demanda 0",
    r:num(D.grupo,2)+" kVA",fonte:"Fórmula de demanda da concessionária",
    alerta:D.ok?null:"Sem consumidores, sem consumo ou sem constantes: a demanda fica zero."});
  a.confere(pg,"kVA do grupo",D.grupo,tela.grupo.total);
  var ps=a.passo({t:"Demanda por consumidor (kVA_S)",f:"kVA_S = A × (kWh do grupo)^B ÷ Nx, cortado em "+corte,
    v:D.ok?audLinhas("kVA_S = ",[num(D.bruto,4)+" ÷ "+D.nx,"= "+num(D.bruto/D.nx,4)+" → "+num(D.kvas,cs)]):"Sem demanda do grupo → 0",
    r:num(D.kvas,4)+" kVA",
    txt:"A divisão usa a demanda do grupo antes do arredondamento. Quanto mais consumidores no mesmo transformador, menor a demanda de cada um."});
  a.confere(ps,"kVA_S",D.kvas,tela.kvas);
  var pd=a.passo({t:"Demanda diurna",
    f:"Diurna = (consumidores tipo 1 + tipo 2) × kVA_S ÷ FP + cargas especiais, cortado em "+corte,
    v:audLinhas("Diurna = ",["("+D.s.c1+" + "+D.s.c2+") × "+num(D.kvas,cs)+" ÷ "+num(D.fp,2)+" + "+num(D.s.esp,2),
      "= "+num(D.prodCons,4)+" ÷ "+num(D.fp,2)+" + "+num(D.s.esp,2),"= "+num(D.parcCons,4)+" + "+num(D.s.esp,2),
      "= "+num(D.parcCons+D.s.esp,4)+" → "+num(D.diurna,cs)]),
    r:num(D.diurna,2)+" kVA"});
  a.confere(pd,"Demanda diurna",D.diurna,tela.diurna);
  var pi=a.passo({t:"Iluminação pública",
    f:"Iluminação = luminárias tipo 1 × consumo tipo 1 + luminárias tipo 2 × consumo tipo 2",
    v:audLinhas("Iluminação = ",[D.s.l1+" × "+num(ctx.potLum1,3)+" + "+D.s.l2+" × "+num(ctx.potLum2,3),
      "= "+num(D.il1,3)+" + "+num(D.il2,3),"= "+num(D.ilum,3)+" kVA"]),
    r:num(D.ilum,3)+" kVA",fonte:"Tabelas normativas, Luminárias"});
  a.confere(pi,"Iluminação",D.ilum,tela.iluminacao);
  var pn=a.passo({t:"Demanda noturna",f:"Noturna = diurna + iluminação, cortado em "+corte,
    v:audLinhas("Noturna = ",[num(D.diurna,cs)+" + "+num(D.ilum,3),"= "+num(D.diurna+D.ilum,4)+" → "+num(D.noturna,cs)]),
    r:num(D.noturna,2)+" kVA",txt:"É a maior das duas e a que escolhe e carrega o transformador."});
  a.confere(pn,"Demanda noturna",D.noturna,tela.noturna);

  a.sec("Transformador");
  var fc=ctx.fatorCarreg, listaTrafos=((cat("trafos")||{}).items)||[], sug=null, linhasT=[];
  listaTrafos.forEach(function(x){
    if(sug!==null) return;
    var max=x.nominal*fc, cabe=!!D.noturna&&D.noturna<=max;
    linhasT.push(num(x.nominal,1)+" kVA: KVAT = "+num(x.nominal,1)+" × "+num(fc,3)+" = "+num(max,2)+" kVA → "+num(max,2)+" ≥ "+num(D.noturna,2)+"? "+(cabe?"sim":"não"));
    if(cabe) sug=x.nominal;
  });
  var pt=a.passo({t:"Transformador sugerido",
    f:"KVAT = nominal × fator de carregamento\nSugerido = o menor transformador com KVAT ≥ demanda noturna",
    v:D.noturna?linhasT.join("\n")+(sug===null?"\nNenhum comporta":"\nSugerido = "+num(sug,1)+" kVA"):"Demanda noturna = 0 → sem sugestão",
    r:sug===null?"nenhum":num(sug,1)+" kVA",
    fonte:"Tabelas normativas, Transformadores. Fator de carregamento "+num(fc,3)+", conforme a auditoria da folha de dados.",
    alerta:D.noturna&&sug===null?"A demanda passa do maior transformador da tabela.":null});
  var s2=dimensionarTrafo(tela.noturna,o.tipoEmpreendimento,fc);
  a.confere(pt,"Transformador sugerido",sug,s2?s2.nominal:null);

  if(tr.potencia){
    var kvat=Number(tr.potencia)*fc, pct=D.noturna?D.noturna/kvat*100:null;
    var pc=a.passo({t:"Carregamento do transformador de "+num(tr.potencia,1)+" kVA",
      f:"Carregamento = demanda noturna ÷ (nominal × fator) × 100",
      v:pct===null?"Demanda noturna = 0 → sem carregamento":audLinhas("Carregamento = ",[num(D.noturna,2)+" ÷ ("+num(tr.potencia,1)+" × "+num(fc,3)+") × 100",
        "= "+num(D.noturna,2)+" ÷ "+num(kvat,2)+" × 100","= "+num(D.noturna/kvat,4)+" × 100","= "+num(pct,2)+" %"]),
      r:pct===null?"—":num(pct,2)+" %",txt:"Acima de 90 % a tela marca em amarelo; acima de 100 %, em vermelho."});
    var cr=carregamentoTrafo(tela.noturna,tr.potencia,fc);
    a.confere(pc,"Carregamento",pct,cr?cr.percentual:null);
  }

  var maxRef=tr.potencia?Number(tr.potencia)*fc:(sug!==null?sug*fc:null);
  var telaMax=maxConsumidoresT1(o,id,tr.potencia);
  if(maxRef&&ctx.constA&&ctx.constB&&ctx.kwh1){
    var livre=maxRef-D.s.esp-D.ilum, base=livre*D.fp/ctx.constA, expo=1/ctx.constB;
    var kwhMax=livre>0?Math.pow(base,expo):0;
    var mx=livre>0?Math.max(0,Math.floor(kwhMax/ctx.kwh1)):0;
    var lm=["KVAT = "+num(tr.potencia?Number(tr.potencia):sug,1)+" × "+num(fc,3)+" = "+num(maxRef,2)+" kVA   (transformador "+(tr.potencia?"escolhido":"sugerido")+")",
      "Livre = "+num(maxRef,2)+" − "+num(D.s.esp,2)+" − "+num(D.ilum,3)+" = "+num(livre,3)+" kVA"];
    if(livre>0) lm=lm.concat(["Base = "+num(livre,3)+" × "+num(D.fp,2)+" ÷ "+num(ctx.constA,4)+" = "+num(base,4),
      "Expoente = 1 ÷ "+num(ctx.constB,4)+" = "+num(expo,4),
      "kWh máximo = "+num(base,4)+"^"+num(expo,4)+" = "+num(kwhMax,2),
      "Máximo = "+num(kwhMax,2)+" ÷ "+num(ctx.kwh1)+" = "+num(kwhMax/ctx.kwh1,3)+" → "+mx+" (parte inteira)"]);
    else lm.push("Livre ≤ 0 → máximo 0");
    var pm=a.passo({t:"Máximo de consumidores tipo 1",
      f:"Livre = KVAT − cargas especiais − iluminação\nkWh máximo = (livre × FP ÷ A)^(1 ÷ B)\nMáximo = parte inteira de (kWh máximo ÷ kWh tipo 1)",
      v:lm.join("\n"),r:mx+" consumidores (hoje "+(D.s.c1+D.s.c2)+")",
      txt:"É a fórmula de demanda resolvida ao contrário: quantos consumidores tipo 1 cabem no transformador."});
    a.confere(pm,"Máximo de consumidores",mx,telaMax);
  } else a.confere(null,"Máximo de consumidores",null,telaMax);

  a.sec("Carga em cada ponto","Coluna Carga no ponto da grade de pontos.");
  var pcp=a.passo({t:"Carga de cada ponto",
    f:"Carga = (consum. tipo 1 + consum. tipo 2) × kVA_S + lumin. tipo 1 × consumo + lumin. tipo 2 × consumo + carga especial",
    txt:"kVA_S é o do transformador "+id+": "+num(D.kvas,cs)+" kVA."});
  pcp.v=D.lista.map(function(p){
    var v=audCargaPonto(p,ctx,D.kvas);
    a.confere(pcp,"Carga do ponto "+p.id,v,cargaDoPonto(p,ctx,tela.kvas));
    return audContaCarga(p,ctx,D.kvas,"Ponto "+p.id);
  }).join("\n\n")||"Nenhum ponto no circuito";
  return {seletor:audSeletorTrafo(o,tr)};
}

/* ---------- queda de tensão ---------- */
/* Carga de um ponto numa linha só, para listas de postes. */
function audCargaCurta(p,ctx,kvas){
  var c1=Number(p.consT1)||0, c2=Number(p.consT2)||0, l1=Number(p.lumT1)||0, l2=Number(p.lumT2)||0, ce=Number(p.cargaEspecial)||0;
  return "("+c1+" + "+c2+") × "+num(kvas,4)+" + "+l1+" × "+num(ctx.potLum1,3)+" + "+l2+" × "+num(ctx.potLum2,3)+" + "+num(ce,2)+
    " = "+num(audCargaPonto(p,ctx,kvas),4);
}
/* Trechos da queda refeitos à parte do motor: vãos seguidos até o primeiro
   ponto que encerra o trecho, cargas, contas e nomes automáticos. */
function audRefazQueda(o,D){
  var ctx=D.ctx, c=D.c, carga={};
  Object.keys(c.pts).forEach(function(k){ carga[k]=audCargaPonto(c.pts[k],ctx,D.kvas); });
  function abaixo(k,pilha,lista){
    if(pilha[k]) return 0;
    pilha[k]=1; lista.push(k);
    var s=carga[k]||0;
    (c.filhos[k]||[]).forEach(function(t){ s+=abaixo(String(t.para),pilha,lista); });
    delete pilha[k];
    return s;
  }
  var bit=function(t){ return t.bitola||ctx.caboSec; };
  function porque(k,entrada){
    var p=c.pts[k], fs=c.filhos[k]||[];
    if(!fs.length) return "fim de linha";
    if(fs.length>1) return "derivação, com "+fs.length+" saídas";
    if(p&&p.tipoPonto==="FT") return "ponto de conexão (FT)";
    if(p&&p.quebraTrecho==="sim") return "quebra marcada no ponto";
    var b1=String(bit(entrada)||""), b2=String(bit(fs[0])||"");
    if(b1!==b2) return "troca de bitola, de "+(b1||"sem bitola")+" para "+(b2||"sem bitola");
    if((entrada.classificacao==="IP")!==(fs[0].classificacao==="IP")) return "troca entre rede secundária e iluminação pública";
    return null;
  }
  var out=[];
  (function descer(k,acum,pilha,caminho){
    if(!k||pilha[k]) return;
    pilha[k]=1;
    (c.filhos[k]||[]).forEach(function(t0){
      var t=t0, pts=[k], vaos=[], motivo=null, fim=k, vistos={};
      vistos[k]=1;
      for(;;){
        vaos.push(t); fim=String(t.para);
        if(vistos[fim]||pilha[fim]){ motivo="laço na rede"; pts.push(fim); break; }
        vistos[fim]=1; pts.push(fim);
        motivo=porque(fim,t);
        if(motivo) break;
        t=c.filhos[fim][0];
      }
      var meio=pts.slice(1,-1), lista=[];
      var local=meio.reduce(function(s,m){ return s+(carga[m]||0); },0);
      var jus=motivo==="laço na rede"?(carga[fim]||0):abaixo(fim,{},lista);
      var comp=vaos.reduce(function(s,v){ return s+(Number(v.comprimento)||0); },0);
      var bruto=(local/2+jus)*comp/100, mom=Math.trunc(bruto*100)/100;
      var bitola=bit(vaos[0]), coef=coefCabo(bitola,ctx.tensaoNominal,ctx.fpCabos);
      var queda=coef===null?null:cortar(mom*coef,ctx.funcao,ctx.casas);
      var ac=queda===null?acum:cortar(acum+queda,ctx.funcao,ctx.casas);
      var V=ctx.tensaoNominal, tensao=V?V-V*ac/100:null;
      var cls=vaos[0].classificacao||"S";
      var item={vaosT:vaos,de:k,para:fim,pontos:pts,meio:meio,motivo:motivo,local:local,jus:jus,abaixo:lista,comp:comp,bruto:bruto,
        momento:mom,bitola:bitola,semBitola:!vaos[0].bitola,coef:coef,queda:queda,acumAntes:acum,acum:ac,tensao:tensao,
        corrente:(tensao&&mom)?mom*1000/tensao/Math.sqrt(3):0,classificacao:cls,
        limite:cls==="IP"?ctx.limiteIP:ctx.limiteSec,amperagem:amperagemCabo(bitola),caminho:caminho};
      out.push(item);
      if(motivo!=="laço na rede") descer(fim,ac,pilha,caminho.concat([item]));
    });
    delete pilha[k];
  })(c.raiz,0,{},[]);
  // Nomes: transformador, FT1, FT2… e letras na ordem dos trechos; a letra digitada vale primeiro.
  var nomes={}, usadas={}, nF=0, nL=0;
  if(c.raiz) nomes[c.raiz]=String((c.trafo&&c.trafo.id)||"T");
  out.forEach(function(x){ var p=c.pts[x.para]; if(p&&p.letra) usadas[String(p.letra).toUpperCase()]=1; });
  out.forEach(function(x){
    var k=x.para, p=c.pts[k]; if(nomes[k]) return;
    if(p&&p.letra) nomes[k]=String(p.letra).toUpperCase();
    else if(p&&p.tipoPonto==="FT") nomes[k]="FT"+(++nF);
    else { var l; do { l=letraSeq(nL++); } while(usadas[l]); nomes[k]=l; }
  });
  return {carga:carga,trechos:out,nomes:nomes};
}

function audQueda(a,o,aud){
  var tr=audTrafoEscolhido(o,aud);
  if(!tr) return {aviso:"Nenhum transformador lançado. A queda é calculada a partir de cada transformador."};
  if(perfilObra(o)==="Elektro") return audQuedaElk(a,o,aud,tr);
  var id=String(tr.id), D=audRefazDemanda(o,id), ctx=D.ctx, Q=audRefazQueda(o,D), tela=calcularCircuito(o,id);
  var V=ctx.tensaoNominal, corte=audCorte(ctx), cs=ctx.casas;
  var nome=function(k){ return Q.nomes[k]||String(k); };
  var desig=function(x){ return nome(x.de)+"-"+nome(x.para); };
  var idx=Number(aud.sub);
  if(!(idx>=0&&idx<Q.trechos.length)) idx=0;
  aud.sub=String(idx);
  var seletor=audSeletorTrafo(o,tr)+(Q.trechos.length?audSelect("Trecho","sub",Q.trechos.map(function(x,i){
    return [String(i),desig(x)+" · postes "+x.pontos.join(", ")]; }),idx):"");
  if(!Q.trechos.length) return {seletor:seletor,aviso:D.c.raiz?"Nenhum trecho sai do ponto "+D.c.raiz+".":
    "Defina o ponto de instalação do transformador "+id+"."};

  a.sec("Dados de entrada");
  var pe=a.passo({t:"Valores de entrada",
    f:"Tensão = município · FP = tipo de empreendimento · limites e corte da queda = folha de dados · kVA_S = conta de demanda (aba Vãos entre pontos)",
    v:"Tensão secundária = "+(V?num(V,0)+" V":"—")+"   (município "+(o.municipio||"—")+")\n"+
      "FP = "+num(ctx.fatorPotencia,2)+"   (tipo "+(o.tipoEmpreendimento||"em branco")+")\n"+
      "Limite rede secundária = "+(ctx.limiteSec?num(ctx.limiteSec,1)+" %":"—")+" · limite iluminação pública = "+(ctx.limiteIP?num(ctx.limiteIP,1)+" %":"—")+"\n"+
      "Corte da queda = "+corte+"\n"+
      (D.ok?"kVA_S = "+num(D.bruto,4)+" ÷ "+D.nx+" = "+num(D.bruto/D.nx,6)+" → "+num(D.kvas,4)+" kVA (4 casas)":"kVA_S = 0 (sem demanda do grupo)")});
  a.confere(pe,"kVA_S",D.kvas,demandaTrafo(o,id).kvas);

  var x=Q.trechos[idx], t=tela.trechos[idx]||{}, chave=desig(x)+": ", cls=x.classificacao;
  a.sec("Trecho "+desig(x),"Postes "+x.pontos.join(", ")+" · "+x.vaosT.length+" vão"+(x.vaosT.length===1?"":"s")+" · "+num(x.comp,1)+" m · "+
    (NOME_CLASSE[cls]||cls||"—")+" · cabo "+(x.bitola||"sem bitola"));
  var pl=a.passo({t:"Onde o trecho começa e termina",
    f:"O trecho segue vão a vão e termina no primeiro ponto que for: derivação, fim de linha, ponto de conexão (FT), quebra marcada no ponto, troca de bitola ou troca entre rede secundária e iluminação pública",
    v:"Começa em "+x.de+" ("+nome(x.de)+(x.de===D.c.raiz?", o transformador":", fim do trecho anterior")+")\n"+
      x.vaosT.map(function(v){ return "Vão "+v.de+" → "+v.para+": "+num(Number(v.comprimento)||0,1)+" m, cabo "+(v.bitola||ctx.caboSec||"sem bitola"); }).join("\n")+"\n"+
      "Termina em "+x.para+" ("+nome(x.para)+"): "+x.motivo,
    r:desig(x),fonte:"Regra confirmada pelo João em 17/10/26"});
  a.confere(pl,chave+"postes do trecho",x.pontos.join(","),(t.pontos||[]).join(","));
  a.confere(pl,chave+"nome",desig(x),t.designacao);
  var pcomp=a.passo({t:"Comprimento do trecho",f:"Comprimento = soma dos vãos do trecho",
    v:"Comprimento = "+audSoma(x.vaosT.map(function(v){ return Number(v.comprimento)||0; })).txt+" m = "+num(x.comp/100,4)+" centenas de metros",
    r:num(x.comp,1)+" m"});
  a.confere(pcomp,chave+"comprimento",x.comp,t.comprimento);
  var pc=a.passo({t:"Carga distribuída no trecho (C)",
    txt:"São os postes do meio do trecho, sem o ponto inicial e sem o final. Entra pela metade no total, por estar espalhada ao longo do trecho.",
    f:"C = soma das cargas dos postes do meio\nCarga do poste = (consum. tipo 1 + tipo 2) × kVA_S + lumin. tipo 1 × consumo + lumin. tipo 2 × consumo + carga especial",
    v:x.meio.length?x.meio.map(function(m){ return "Poste "+m+": "+(D.c.pts[m]?audCargaCurta(D.c.pts[m],ctx,D.kvas):"sem cadastro = 0"); }).join("\n")+
      "\nC = "+audSoma(x.meio.map(function(m){ return Q.carga[m]||0; }),4).txt+" kVA":
      "O trecho tem um vão só: não há poste no meio → C = 0",
    r:num(x.local,4)+" kVA"});
  a.confere(pc,chave+"carga distribuída",x.local,t.cargaLocal);
  var pd=a.passo({t:"Carga acumulada no fim do trecho (D)",
    txt:"É a carga do ponto final inteira, mais a de todos os pontos que ele alimenta depois.",
    f:"D = carga do ponto final + soma das cargas de todos os pontos depois dele",
    v:x.abaixo.length?"Ponto final "+x.para+": "+(D.c.pts[x.para]?audCargaCurta(D.c.pts[x.para],ctx,D.kvas):"sem cadastro = 0")+"\n"+
      (x.abaixo.length>1?"Depois dele: "+x.abaixo.slice(1).map(function(k){ return k+" ("+num(Q.carga[k]||0,4)+")"; }).join(", ")+"\n":"Nada depois dele\n")+
      "D = "+audSoma(x.abaixo.map(function(k){ return Q.carga[k]||0; }),4).txt+" kVA":
      "Ponto final "+x.para+" → D = "+num(x.jus,4)+" kVA",
    r:num(x.jus,4)+" kVA"});
  a.confere(pd,chave+"carga acumulada",x.jus,t.cargaJusante);
  var pm=a.passo({t:"Total do trecho",
    f:"Total = (C ÷ 2 + D) × comprimento ÷ 100, truncado em 2 casas",
    v:audLinhas("Total = ",["("+num(x.local,4)+" ÷ 2 + "+num(x.jus,4)+") × "+num(x.comp,1)+" ÷ 100",
      "= ("+num(x.local/2,4)+" + "+num(x.jus,4)+") × "+num(x.comp/100,4),
      "= "+num(x.local/2+x.jus,4)+" × "+num(x.comp/100,4),
      "= "+num(x.bruto,4)+" → "+num(x.momento,2)+" (truncado)"]),
    r:num(x.momento,2),txt:"Como na planilha, o total é truncado em duas casas, sem arredondar."});
  a.confere(pm,chave+"total do trecho",x.momento,t.momento);
  var fpV=Number(ctx.fpCabos), fpEsc=!!String(o.fpCabos||"").trim();
  var pq=a.passo({t:"Queda unitária do cabo",
    f:"Queda unitária = GED 3667 Tab. 4.1, na linha do cabo\nColuna 380 V se a tensão passa de 275 V, senão 220 V · coluna fp 1 se o fator de potência dos cabos é 1, senão fp 0,92",
    v:"Tensão "+(V?num(V,0)+" V":"—")+(Number(V)>275?" > 275 → coluna 380 V":" ≤ 275 → coluna 220 V")+"\n"+
      "Fator de potência dos cabos "+num(fpV,2)+(fpEsc?" (parâmetros de cálculo)":" (do tipo de empreendimento)")+(fpV===1?" → coluna fp 1":" → coluna fp 0,92")+"\n"+
      "Cabo "+(x.bitola||"sem bitola")+(x.semBitola?" (padrão da folha, o vão está sem bitola)":"")+" → "+(x.coef===null?"sem valor":num(x.coef,4)),
    r:x.coef===null?"sem coeficiente":num(x.coef,4),fonte:"Tabelas normativas, Cabos — queda de tensão",
    alerta:x.coef===null?"O cabo não tem coeficiente nessa coluna: a queda do trecho fica em branco.":null});
  a.confere(pq,chave+"queda unitária",x.coef,t.coef);
  var pq2=a.passo({t:"Queda no trecho",f:"Queda = total do trecho × queda unitária, cortado em "+corte,
    v:x.queda===null?"Sem queda unitária → sem queda no trecho":
      audLinhas("Queda = ",[num(x.momento,2)+" × "+num(x.coef,4),"= "+num(x.momento*x.coef,6)+" → "+num(x.queda,cs)+" %"]),
    r:x.queda===null?"—":num(x.queda,cs)+" %"});
  a.confere(pq2,chave+"queda no trecho",x.queda,t.queda);
  var cam=x.caminho.concat([x]);
  var pa=a.passo({t:"Queda acumulada até "+nome(x.para),
    f:"Acumulada = acumulada até o início do trecho + queda do trecho, cortado em "+corte,
    v:"Caminho: "+cam.map(desig).join(" → ")+"\n"+
      audLinhas("Acumulada = ",[num(x.acumAntes,cs)+" + "+(x.queda===null?"0":num(x.queda,cs)),"= "+num(x.acum,cs)+" %"]),
    tab:{cab:["Trecho","Queda no trecho (%)","Acumulada (%)"],num:[1,2],linhas:cam.map(function(y){
      return {cel:[desig(y),y.queda===null?"—":num(y.queda,cs),num(y.acum,cs)],marca:y===x}; })},
    r:num(x.acum,cs)+" %"});
  a.confere(pa,chave+"queda acumulada",x.acum,t.quedaAcumulada);
  var pv=a.passo({t:"Tensão no fim do trecho",f:"Tensão = tensão nominal − tensão nominal × acumulada ÷ 100",
    v:V?audLinhas("Tensão = ",[num(V,0)+" − "+num(V,0)+" × "+num(x.acum,cs)+" ÷ 100","= "+num(V,0)+" − "+num(V*x.acum/100,4),"= "+num(x.tensao,2)+" V"]):
      "Sem tensão do município → sem conta",
    r:x.tensao?num(x.tensao,2)+" V":"—"});
  a.confere(pv,chave+"tensão",x.tensao,t.tensao);
  var pi=a.passo({t:"Corrente no trecho",f:"Corrente = total do trecho × 1000 ÷ tensão ÷ √3",
    v:(x.tensao&&x.momento)?audLinhas("Corrente = ",[num(x.momento,2)+" × 1000 ÷ "+num(x.tensao,2)+" ÷ "+num(Math.sqrt(3),4),
      "= "+num(x.momento*1000,2)+" ÷ "+num(x.tensao,2)+" ÷ "+num(Math.sqrt(3),4),
      "= "+num(x.momento*1000/x.tensao,4)+" ÷ "+num(Math.sqrt(3),4),"= "+num(x.corrente,2)+" A"]):
      "Total do trecho = "+num(x.momento,2)+(x.tensao?"":", sem tensão")+" → corrente 0",
    r:num(x.corrente,2)+" A"});
  a.confere(pi,chave+"corrente",x.corrente,t.corrente);
  var acima=x.queda!==null&&x.limite>0&&x.acum>x.limite, acimaI=!!(x.amperagem&&x.corrente>x.amperagem);
  var pver=a.passo({t:"Verificação",
    f:"Fora do limite se acumulada > limite ("+(cls==="IP"?"iluminação pública":"rede secundária")+")\nFora da amperagem se corrente > amperagem do cabo",
    v:(x.limite?"Queda: "+num(x.acum,cs)+" > "+num(x.limite,1)+"? "+(acima?"sim → acima do limite":"não → dentro do limite"):"Queda: sem limite na folha")+"\n"+
      (x.amperagem?"Corrente: "+num(x.corrente,2)+" > "+num(x.amperagem)+"? "+(acimaI?"sim → acima da amperagem":"não → dentro"):"Corrente: cabo sem amperagem cadastrada"),
    r:(acima?"queda acima do limite":"queda dentro")+" · "+(acimaI?"corrente acima":"corrente dentro"),
    fonte:"Limites da folha de dados; amperagem da tabela Cabos — queda de tensão"});
  a.confere(pver,chave+"queda acima do limite",acima,!!t.excedeQueda);
  a.confere(pver,chave+"corrente acima da amperagem",acimaI,!!t.excedeCorrente);

  a.sec("Todos os trechos do transformador "+id,"Cada trecho refeito com as mesmas contas e comparado com a tabela da tela.");
  var ptab=a.passo({t:"Resumo dos trechos",
    f:"Total = (C ÷ 2 + D) × comprimento ÷ 100 · queda = total × unitária · acumulada = anterior + queda\nTensão = V − V × acumulada ÷ 100 · corrente = total × 1000 ÷ tensão ÷ √3"});
  ptab.v=Q.trechos.map(function(y){
    return desig(y)+" (postes "+y.pontos.join(", ")+"): ("+num(y.local,4)+" ÷ 2 + "+num(y.jus,4)+") × "+num(y.comp/100,4)+" = "+num(y.momento,2)+
      " · "+(y.queda===null?"sem queda":num(y.momento,2)+" × "+num(y.coef,4)+" = "+num(y.queda,cs)+" %")+
      " · acumulada "+num(y.acumAntes,cs)+" + "+(y.queda===null?"0":num(y.queda,cs))+" = "+num(y.acum,cs)+" %"+
      " · "+(y.tensao?num(y.tensao,2)+" V":"—")+" · "+num(y.corrente,2)+" A"; }).join("\n");
  ptab.tab={cab:["Trecho","Postes","C (kVA)","D (kVA)","Total","Queda (%)","Acumulada (%)","Tensão (V)","Corrente (A)","Confere"],num:[2,3,4,5,6,7,8],
    linhas:Q.trechos.map(function(y,i){
      var z=tela.trechos[i]||{}, k=desig(y)+": ";
      var ok=[a.confere(ptab,"Ordem dos trechos, "+(i+1)+"º",desig(y),z.designacao),
        a.confere(ptab,k+"postes do trecho",y.pontos.join(","),(z.pontos||[]).join(",")),
        a.confere(ptab,k+"comprimento",y.comp,z.comprimento),
        a.confere(ptab,k+"carga distribuída",y.local,z.cargaLocal),a.confere(ptab,k+"carga acumulada",y.jus,z.cargaJusante),
        a.confere(ptab,k+"total do trecho",y.momento,z.momento),a.confere(ptab,k+"queda no trecho",y.queda,z.queda),
        a.confere(ptab,k+"queda acumulada",y.acum,z.quedaAcumulada),a.confere(ptab,k+"tensão",y.tensao,z.tensao),
        a.confere(ptab,k+"corrente",y.corrente,z.corrente)].every(Boolean);
      return {cel:[desig(y),y.pontos.join(", "),num(y.local,2),num(y.jus,2),num(y.momento,2),y.queda===null?"—":num(y.queda,cs),
        num(y.acum,cs),y.tensao?num(y.tensao,1):"—",num(y.corrente,1),ok?"sim":"não"],marca:i===idx,dif:!ok};
    })};
  a.confere(ptab,"Quantidade de trechos",Q.trechos.length,tela.trechos.length);

  a.sec("Transformador "+id,"Rodapé do relatório.");
  var corr=(V&&D.noturna)?D.noturna*1000/(Math.sqrt(3)*V):null;
  var pct=a.passo({t:"Corrente do transformador",f:"Corrente = demanda noturna × 1000 ÷ (√3 × tensão)",
    v:corr===null?"Demanda noturna = "+num(D.noturna,4)+(V?"":", sem tensão")+" → sem corrente":
      audLinhas("Corrente = ",[num(D.noturna,4)+" × 1000 ÷ ("+num(Math.sqrt(3),4)+" × "+num(V,0)+")",
        "= "+num(D.noturna*1000,2)+" ÷ "+num(Math.sqrt(3)*V,4),"= "+num(corr,4)+" A"]),
    r:corr===null?"—":num(corr,4)+" A"});
  a.confere(pct,"Corrente do transformador",corr,correnteTrafo(demandaTrafo(o,id).noturna,V));
  return {seletor:seletor};
}

/* ---------- Elektro: demanda e queda refeitas à parte do motor ---------- */
/* Corte como o Excel: limpa para 15 dígitos significativos e trunca ou arredonda. */
function audElkT2(v){ var x=Number((v*100).toPrecision(15)); return Math.trunc(x)/100; }
function audElkR2(v){ var x=Number((v*100).toPrecision(15)); return Math.round(x)/100; }
/* Tabela 17 lida de novo: ordena por quantidade e pega a primeira que comporta n. */
function audElkLinha(n){
  var l=((cat("elektro")||{}).demanda||[]).map(function(x){ return x; });
  l.sort(function(a,b){ return Number(a.qtd)-Number(b.qtd); });
  for(var i=0;i<l.length;i++) if(n>0&&Number(l[i].qtd)>=n) return l[i];
  return null;
}
function audElkTab17(n,tipo){
  var l=((cat("elektro")||{}).demanda||[]).slice().sort(function(a,b){ return Number(a.qtd)-Number(b.qtd); });
  var r=audElkLinha(n);
  var txt=n>0?"Tabela 17, coluna "+(tipo||"(sem tipo)")+": "+l.map(function(x){ return "até "+num(Number(x.qtd),0)+" → "+(x[tipo]===undefined?"—":num(Number(x[tipo]),2)); }).join(" · ")+
    "\n"+num(n)+" unidade"+(n===1?"":"s")+" → linha \"até "+(r?num(Number(r.qtd),0):"—")+"\" (a menor que comporta) → "+(r&&tipo&&r[tipo]!==undefined?num(Number(r[tipo]),2)+" kVA":"sem valor"):"Nenhuma unidade → sem linha da Tabela 17";
  return {linha:r,v:r&&tipo&&r[tipo]!==undefined&&r[tipo]!==null?Number(r[tipo]):null,txt:txt};
}
function audElkSoma(c,ctx,lista){
  var r={uc:0,nLum:0,lum:0,esp:0,linhas:[]};
  lista.forEach(function(k){ var p=c.pts[k]; if(!p) return;
    var uc=(Number(p.consT1)||0)+(Number(p.consT2)||0), nl=(Number(p.lumT1)||0)+(Number(p.lumT2)||0);
    var lk=(Number(p.lumT1)||0)*ctx.potLum1+(Number(p.lumT2)||0)*ctx.potLum2, ce=Number(p.cargaEspecial)||0;
    r.uc+=uc; r.nLum+=nl; r.lum+=lk; r.esp+=ce;
    r.linhas.push([String(k)+(p.letra?" ("+String(p.letra).toUpperCase()+")":""),num(uc),num(nl),num(lk,3),num(ce,2)]); });
  return r;
}
function audRefazElk(o,trafoId){
  var ctx=contextoCalculo(o), c=audCircuito(o,trafoId), tipo=o.tipoConsumidorElk||null;
  var fproj=Number(o.fatorProjecao)>0?Number(o.fatorProjecao):null;
  var coefDe=function(b){ var r=null; ((cat("elektro")||{}).cabos||[]).forEach(function(x){ if(String(x.bitola)===String(b)&&x.coef!==null&&x.coef!==undefined) r=Number(x.coef); }); return r; };
  function abaixo(k,pilha,lista){ if(pilha[k]) return lista; pilha[k]=1; lista.push(k);
    (c.filhos[k]||[]).forEach(function(t){ abaixo(String(t.para),pilha,lista); }); delete pilha[k]; return lista; }
  var bit=function(t){ return t.bitola||ctx.caboSec; };
  function porque(k,entrada){
    var p=c.pts[k], fs=c.filhos[k]||[];
    if(!fs.length) return "fim de linha";
    if(fs.length>1) return "derivação, com "+fs.length+" saídas";
    if(p&&p.tipoPonto==="FT") return "ponto de conexão (FT)";
    if(p&&p.quebraTrecho==="sim") return "quebra marcada no ponto";
    var b1=String(bit(entrada)||""), b2=String(bit(fs[0])||"");
    if(b1!==b2) return "troca de bitola, de "+(b1||"sem bitola")+" para "+(b2||"sem bitola");
    if((entrada.classificacao==="IP")!==(fs[0].classificacao==="IP")) return "troca entre rede secundária e iluminação pública";
    return null;
  }
  var out=[];
  (function descer(k,acum,pilha,caminho){
    if(!k||pilha[k]) return;
    pilha[k]=1;
    (c.filhos[k]||[]).forEach(function(t0){
      var t=t0, pts=[k], vaos=[], motivo=null, fim=k, vistos={};
      vistos[k]=1;
      for(;;){
        vaos.push(t); fim=String(t.para);
        if(vistos[fim]||pilha[fim]){ motivo="laço na rede"; pts.push(fim); break; }
        vistos[fim]=1; pts.push(fim);
        motivo=porque(fim,t);
        if(motivo) break;
        t=c.filhos[fim][0];
      }
      var meio=pts.slice(1,-1), depois=motivo==="laço na rede"?[fim]:abaixo(fim,{},[]);
      var s1=audElkSoma(c,ctx,meio), s2=audElkSoma(c,ctx,depois);
      var uct=s1.uc+s2.uc, t17=audElkTab17(uct,tipo);
      var bruto=(uct>0&&t17.v!==null&&fproj)?t17.v*fproj:0, L=(uct>0&&t17.v!==null&&fproj)?audElkR2(bruto):0;
      var C=s1.uc*L+s1.lum+s1.esp, Dbr=s2.uc*L+s2.lum+s2.esp, D=audElkT2(Dbr);
      var comp=vaos.reduce(function(s,v){ return s+(Number(v.comprimento)||0); },0);
      var Ebr=(C/2+D)*(comp/100), E=audElkT2(Ebr);
      var bitola=bit(vaos[0]), coef=coefDe(bitola);
      var q=coef===null?null:audElkT2(E*coef), ac=q===null?acum:audElkT2(acum+q);
      var cls=vaos[0].classificacao||"S";
      var item={vaosT:vaos,de:k,para:fim,pontos:pts,meio:meio,depois:depois,motivo:motivo,s1:s1,s2:s2,uct:uct,t17:t17,bruto:bruto,L:L,
        C:C,Dbr:Dbr,D:D,comp:comp,Ebr:Ebr,E:E,bitola:bitola,semBitola:!vaos[0].bitola,coef:coef,q:q,acumAntes:acum,acum:ac,
        classificacao:cls,limite:cls==="IP"?ctx.limiteIP:ctx.limiteSec,caminho:caminho};
      out.push(item);
      if(motivo!=="laço na rede") descer(fim,ac,pilha,caminho.concat([item]));
    });
    delete pilha[k];
  })(c.raiz,0,{},[]);
  var nomes={}, usadas={}, nF=0, nL=0;
  if(c.raiz) nomes[c.raiz]=String((c.trafo&&c.trafo.id)||"T");
  out.forEach(function(x){ var p=c.pts[x.para]; if(p&&p.letra) usadas[String(p.letra).toUpperCase()]=1; });
  out.forEach(function(x){
    var k=x.para, p=c.pts[k]; if(nomes[k]) return;
    if(p&&p.letra) nomes[k]=String(p.letra).toUpperCase();
    else if(p&&p.tipoPonto==="FT") nomes[k]="FT"+(++nF);
    else { var l; do { l=letraSeq(nL++); } while(usadas[l]); nomes[k]=l; }
  });
  // Transformador: todas as unidades dele, inclusive as do poste do trafo.
  var lista=c.ordem.map(function(k){ return c.pts[k]; }).filter(Boolean);
  var st=audElkSoma(c,ctx,c.ordem);
  var tt=audElkTab17(st.uc,tipo), pronto=!!(tipo&&fproj);
  var carreg=pronto?(tt.v===null?0:tt.v*fproj*st.uc)+st.lum+st.esp:0;
  return {ctx:ctx,c:c,tipo:tipo,fproj:fproj,trechos:out,nomes:nomes,lista:lista,st:st,tt:tt,pronto:pronto,carreg:carreg};
}
function audElkEntradas(o,R){
  return "Tipo de consumidor = "+(R.tipo||"em branco")+" · fator de projeção = "+(R.fproj?num(R.fproj,2):"em branco")+"   (folha de dados)\n"+
    "Luminária tipo 1 = "+num(R.ctx.potLum1,3)+" kVA   ("+(o.luminaria||"sem luminária")+")"+(o.luminaria2?" · tipo 2 = "+num(R.ctx.potLum2,3)+" kVA ("+o.luminaria2+")":"")+"\n"+
    "Corte = TRUNCAR com 2 casas · demanda por unidade × fator = ARRED com 2 casas   (planilha da Elektro)";
}
function audDemandaElk(a,o,aud,tr){
  var id=String(tr.id), R=audRefazElk(o,id), tela=demandaTrafo(o,id);
  a.sec("Dados de entrada","Vêm da folha de dados e das tabelas da Elektro (DIS-NOR-012).");
  a.passo({t:"Valores de entrada",f:"Tipo e fator de projeção = folha de dados · consumo da luminária = tabela de luminárias",
    v:audElkEntradas(o,R),fonte:"Tabelas normativas, Elektro ("+rotuloRevisao("elektro")+") e Luminárias",
    alerta:!R.pronto?"Sem tipo de consumidor ou sem fator de projeção o carregamento fica zero.":null});
  a.sec("Unidades do transformador "+id);
  var pp=a.passo({t:"Pontos alimentados",
    f:"Pontos = o do transformador e todos os ligados a ele pelos trechos do transformador "+id+"\nTotal de cada coluna = soma dos pontos",
    v:R.c.raiz?"Pontos a partir de "+R.c.raiz+": "+(R.lista.map(function(p){ return String(p.id); }).join(", ")||"nenhum")+"\n"+
      "Unidades = "+num(R.st.uc)+" · luminárias = "+num(R.st.nLum)+" ("+num(R.st.lum,3)+" kVA) · carga especial = "+num(R.st.esp,2)+" kVA":
      "O transformador não tem ponto de instalação → nenhum ponto",
    tab:{cab:["Ponto","Unidades","Luminárias","Luminárias (kVA)","Carga especial (kVA)"],num:[1,2,3,4],linhas:audElkSoma(R.c,R.ctx,R.c.ordem).linhas},
    r:R.lista.length+" ponto"+(R.lista.length===1?"":"s")});
  a.confere(pp,"Pontos do circuito",R.lista.length,tela.pontos);
  var pn=a.passo({t:"Número de unidades (Nx)",f:"Nx = consumidores tipo 1 + consumidores tipo 2 de todos os pontos do transformador",
    v:"Nx = "+num(R.st.uc),r:num(R.st.uc)});
  a.confere(pn,"Nx",R.st.uc,tela.n);
  a.sec("Carregamento");
  var pt=a.passo({t:"Demanda por unidade (Tabela 17)",f:"D = Tabela 17, na linha da menor quantidade que comporta Nx e na coluna do tipo de consumidor",
    v:R.tt.txt,r:R.tt.v===null?"—":num(R.tt.v,2)+" kVA",fonte:"Tabelas normativas, Elektro — demanda por unidade (Tab. 17)"});
  a.confere(pt,"D da Tabela 17",R.st.uc>0?R.tt.v:null,tela.dTab);
  var pc=a.passo({t:"Carregamento do transformador",
    f:"Carregamento = D × fator de projeção × Nx + luminárias + cargas especiais (sem arredondar, como a planilha)",
    v:R.pronto?audLinhas("Carregamento = ",[num(R.tt.v||0,2)+" × "+num(R.fproj,2)+" × "+num(R.st.uc)+" + "+num(R.st.lum,3)+" + "+num(R.st.esp,2),
      "= "+num((R.tt.v||0)*R.fproj*R.st.uc,4)+" + "+num(R.st.lum,3)+" + "+num(R.st.esp,2),"= "+num(R.carreg,4)+" kVA"]):"Sem tipo ou sem fator de projeção → 0",
    r:num(R.carreg,4)+" kVA"});
  a.confere(pc,"Carregamento",R.carreg,tela.carregamento);
  var l19=((cat("elektro")||{}).trafos||[]).slice().sort(function(x,y){ return Number(x.limite)-Number(y.limite); }), sug=null, ls=[];
  l19.forEach(function(x){ if(sug) return; var cabe=R.carreg>0&&Number(x.limite)>=R.carreg;
    ls.push(num(Number(x.potencia),1)+" kVA: limite "+num(Number(x.limite),0)+" ≥ "+num(R.carreg,2)+"? "+(cabe?"sim":"não")); if(cabe) sug=Number(x.potencia); });
  var p19=a.passo({t:"Potência pela Tabela 19",f:"Potência = a menor cujo limite comporta o carregamento; nenhuma = potência excedida",
    v:R.pronto&&R.carreg?ls.join("\n")+(sug===null?"\nNenhuma comporta → potência excedida":"\nPotência definida = "+num(sug,1)+" kVA"):"Carregamento zero → sem potência",
    r:sug===null?(R.pronto&&R.carreg?"excedida":"—"):num(sug,1)+" kVA",fonte:"Tabelas normativas, Elektro — limite do transformador (Tab. 19)",
    alerta:R.pronto&&R.carreg&&sug===null?"O carregamento passa do maior limite da Tabela 19.":null});
  a.confere(p19,"Potência pela Tabela 19",R.pronto&&R.carreg?sug:null,tela.sugerido?tela.sugerido.potencia:null);
  if(tr.potencia){
    var lim=null; l19.forEach(function(x){ if(Number(x.potencia)===Number(tr.potencia)) lim=Number(x.limite); });
    a.passo({t:"Transformador escolhido de "+num(tr.potencia,1)+" kVA",f:"Dentro se carregamento ≤ limite da potência escolhida",
      v:lim===null?num(tr.potencia,1)+" kVA não está na Tabela 19":"Limite = "+num(lim,0)+" kVA → "+num(R.carreg,2)+" ≤ "+num(lim,0)+"? "+(R.carreg<=lim?"sim → dentro":"não → acima"),
      r:lim===null?"fora da tabela":(R.carreg<=lim?"dentro":"acima")});
  }
  return {seletor:audSeletorTrafo(o,tr)};
}
function audQuedaElk(a,o,aud,tr){
  var id=String(tr.id), R=audRefazElk(o,id), tela=calcularCircuito(o,id);
  var nome=function(k){ return R.nomes[k]||String(k); }, desig=function(x){ return nome(x.de)+"-"+nome(x.para); };
  var idx=Number(aud.sub); if(!(idx>=0&&idx<R.trechos.length)) idx=0; aud.sub=String(idx);
  var seletor=audSeletorTrafo(o,tr)+(R.trechos.length?audSelect("Trecho","sub",R.trechos.map(function(x,i){
    return [String(i),desig(x)+" · postes "+x.pontos.join(", ")]; }),idx):"");
  if(!R.trechos.length) return {seletor:seletor,aviso:R.c.raiz?"Nenhum trecho sai do ponto "+R.c.raiz+".":"Defina o ponto de instalação do transformador "+id+"."};
  a.sec("Dados de entrada","Queda de tensão pela planilha da Elektro (DIS-NOR-012).");
  a.passo({t:"Valores de entrada",f:"Tipo e fator de projeção = folha de dados · limite = Q.T. máxima da folha · cabos = Tabela 26",
    v:audElkEntradas(o,R)+"\nLimite = "+(R.ctx.limiteSec?num(R.ctx.limiteSec,1)+" %":"—"),fonte:"Tabelas normativas, Elektro ("+rotuloRevisao("elektro")+")"});
  var x=R.trechos[idx], t=tela.trechos[idx]||{}, te=t.elk||{}, chave=desig(x)+": ";
  a.sec("Trecho "+desig(x),"Postes "+x.pontos.join(", ")+" · "+x.vaosT.length+" vão"+(x.vaosT.length===1?"":"s")+" · "+num(x.comp,1)+" m · cabo "+(x.bitola||"sem bitola"));
  var pl=a.passo({t:"Onde o trecho começa e termina",
    f:"O trecho segue vão a vão e termina no primeiro ponto que for: derivação, fim de linha, ponto de conexão (FT), quebra marcada no ponto, troca de bitola ou troca entre rede secundária e iluminação pública",
    v:"Começa em "+x.de+" ("+nome(x.de)+(x.de===R.c.raiz?", o transformador":", fim do trecho anterior")+")\n"+
      x.vaosT.map(function(v){ return "Vão "+v.de+" → "+v.para+": "+num(Number(v.comprimento)||0,1)+" m, cabo "+(v.bitola||R.ctx.caboSec||"sem bitola"); }).join("\n")+"\n"+
      "Termina em "+x.para+" ("+nome(x.para)+"): "+x.motivo,r:desig(x)});
  a.confere(pl,chave+"postes do trecho",x.pontos.join(","),(t.pontos||[]).join(","));
  a.confere(pl,chave+"nome",desig(x),t.designacao);
  var pcomp=a.passo({t:"Comprimento do trecho",f:"Comprimento = soma dos vãos; na planilha vai em centenas de metros",
    v:"Comprimento = "+audSoma(x.vaosT.map(function(v){ return Number(v.comprimento)||0; })).txt+" m = "+num(x.comp/100,2)+" × 100 m",r:num(x.comp/100,2)+" × 100 m"});
  a.confere(pcomp,chave+"comprimento",x.comp,t.comprimento);
  var cabT=["Ponto","Unidades","Luminárias","Luminárias (kVA)","Carga especial (kVA)"];
  var p1=a.passo({t:"No trecho (postes do meio)",f:"UC1, luminárias e Ds1 = soma dos postes do meio, sem o ponto inicial e sem o final",
    v:x.meio.length?"UC1 = "+num(x.s1.uc)+" · luminárias = "+num(x.s1.nLum)+" ("+num(x.s1.lum,3)+" kVA) · Ds1 = "+num(x.s1.esp,2)+" kVA":"O trecho tem um vão só: não há poste no meio → tudo zero",
    tab:{cab:cabT,num:[1,2,3,4],linhas:x.s1.linhas},r:num(x.s1.uc)+" unidade"+(x.s1.uc===1?"":"s")});
  a.confere(p1,chave+"unidades no trecho",x.s1.uc,te.uc1); a.confere(p1,chave+"luminárias no trecho",x.s1.nLum,te.lum1);
  a.confere(p1,chave+"carga especial no trecho",x.s1.esp,te.esp1);
  var p2=a.passo({t:"A jusante (ponto final e tudo depois)",f:"UC2, luminárias e Ds2 = soma do ponto final e de todos os pontos que ele alimenta",
    v:"Pontos: "+x.depois.join(", ")+"\nUC2 = "+num(x.s2.uc)+" · luminárias = "+num(x.s2.nLum)+" ("+num(x.s2.lum,3)+" kVA) · Ds2 = "+num(x.s2.esp,2)+" kVA",
    tab:{cab:cabT,num:[1,2,3,4],linhas:x.s2.linhas},r:num(x.s2.uc)+" unidade"+(x.s2.uc===1?"":"s")});
  a.confere(p2,chave+"unidades a jusante",x.s2.uc,te.uc2); a.confere(p2,chave+"luminárias a jusante",x.s2.nLum,te.lum2);
  a.confere(p2,chave+"carga especial a jusante",x.s2.esp,te.esp2);
  var pu=a.passo({t:"Unidades do trecho (UCt)",f:"UCt = UC1 + UC2",v:"UCt = "+num(x.s1.uc)+" + "+num(x.s2.uc)+" = "+num(x.uct),r:num(x.uct)});
  a.confere(pu,chave+"unidades do trecho",x.uct,te.uct);
  var pL=a.passo({t:"Demanda por unidade no trecho",
    f:"D = Tabela 17 (UCt, tipo)\nD × Fproj = D × fator de projeção, arredondado em 2 casas (zero sem unidades)",
    v:x.t17.txt+"\n"+(x.uct>0&&x.t17.v!==null&&R.fproj?audLinhas("D × Fproj = ",[num(x.t17.v,2)+" × "+num(R.fproj,2),"= "+num(x.bruto,4)+" → "+num(x.L,2)]):"Sem unidades no trecho → 0"),
    r:num(x.L,2)+" kVA por unidade",txt:"Na Elektro a demanda por unidade é do trecho: quanto mais unidades passam por ele, menor a de cada uma."});
  a.confere(pL,chave+"demanda por unidade",x.L,te.L);
  var pC=a.passo({t:"Carga distribuída no trecho (C)",f:"C = UC1 × (D × Fproj) + luminárias do meio + Ds1 (sem cortar, como a planilha)",
    v:audLinhas("C = ",[num(x.s1.uc)+" × "+num(x.L,2)+" + "+num(x.s1.lum,3)+" + "+num(x.s1.esp,2),"= "+num(x.C,4)+" kVA"]),r:num(x.C,4)+" kVA"});
  a.confere(pC,chave+"carga distribuída",x.C,t.cargaLocal);
  var pD=a.passo({t:"Carga acumulada no fim (D)",f:"D = UC2 × (D × Fproj) + luminárias a jusante + Ds2, truncado em 2 casas",
    v:audLinhas("D = ",[num(x.s2.uc)+" × "+num(x.L,2)+" + "+num(x.s2.lum,3)+" + "+num(x.s2.esp,2),"= "+num(x.Dbr,4)+" → "+num(x.D,2)]),r:num(x.D,2)+" kVA"});
  a.confere(pD,chave+"carga acumulada",x.D,t.cargaJusante);
  var pE=a.passo({t:"Total do trecho (E)",f:"E = (C ÷ 2 + D) × comprimento em centenas de metros, truncado em 2 casas",
    v:audLinhas("E = ",["("+num(x.C,4)+" ÷ 2 + "+num(x.D,2)+") × "+num(x.comp/100,2),"= "+num(x.C/2+x.D,4)+" × "+num(x.comp/100,2),"= "+num(x.Ebr,4)+" → "+num(x.E,2)]),r:num(x.E,2)});
  a.confere(pE,chave+"total do trecho",x.E,t.momento);
  var pq=a.passo({t:"Queda unitária do cabo",f:"Unitária = Tabela 26, na linha da bitola",
    v:"Cabo "+(x.bitola||"sem bitola")+(x.semBitola?" (padrão da folha)":"")+" → "+(x.coef===null?"sem valor na Tabela 26":num(x.coef,4)),
    r:x.coef===null?"sem coeficiente":num(x.coef,4),fonte:"Tabelas normativas, Elektro — cabos de BT (Tab. 26)",
    alerta:x.coef===null?"Bitola fora da Tabela 26: a queda do trecho fica em branco.":null});
  a.confere(pq,chave+"queda unitária",x.coef,t.coef);
  var pq2=a.passo({t:"Queda no trecho (H)",f:"H = E × unitária, truncado em 2 casas",
    v:x.q===null?"Sem unitária → sem queda":audLinhas("H = ",[num(x.E,2)+" × "+num(x.coef,4),"= "+num(x.E*x.coef,6)+" → "+num(x.q,2)+" %"]),r:x.q===null?"—":num(x.q,2)+" %"});
  a.confere(pq2,chave+"queda no trecho",x.q,t.queda);
  var cam=x.caminho.concat([x]);
  var pa=a.passo({t:"Queda total até "+nome(x.para)+" (I)",f:"I = total até o início do trecho + H, truncado em 2 casas",
    v:"Caminho: "+cam.map(desig).join(" → ")+"\n"+audLinhas("I = ",[num(x.acumAntes,2)+" + "+(x.q===null?"0":num(x.q,2)),"= "+num(x.acum,2)+" %"]),
    tab:{cab:["Trecho","H (%)","I (%)"],num:[1,2],linhas:cam.map(function(y){ return {cel:[desig(y),y.q===null?"—":num(y.q,2),num(y.acum,2)],marca:y===x}; })},
    r:num(x.acum,2)+" %"});
  a.confere(pa,chave+"queda acumulada",x.acum,t.quedaAcumulada);
  var acima=x.q!==null&&x.limite>0&&x.acum>x.limite;
  var pv=a.passo({t:"Verificação",f:"Fora do limite se a queda total passa da Q.T. máxima da folha",
    v:x.limite?num(x.acum,2)+" > "+num(x.limite,1)+"? "+(acima?"sim → acima do limite":"não → dentro do limite"):"Sem limite na folha",r:acima?"acima do limite":"dentro"});
  a.confere(pv,chave+"queda acima do limite",acima,!!t.excedeQueda);

  a.sec("Todos os trechos do transformador "+id,"Cada trecho refeito com as mesmas contas e comparado com a tabela da tela.");
  var ptab=a.passo({t:"Resumo dos trechos",f:"D × Fproj = Tab. 17 (UCt) × Fproj · C = UC1 × D + lum + Ds1 · D = UC2 × D + lum + Ds2 · E = (C ÷ 2 + D) × comprimento · H = E × unitária · I = anterior + H"});
  ptab.tab={cab:["Trecho","UCt","D × Fproj","C","D","E","H (%)","I (%)","Confere"],num:[1,2,3,4,5,6,7],
    linhas:R.trechos.map(function(y,i){
      var z=tela.trechos[i]||{}, ze=z.elk||{}, k=desig(y)+": ";
      var ok=[a.confere(ptab,"Ordem dos trechos, "+(i+1)+"º",desig(y),z.designacao),
        a.confere(ptab,k+"postes do trecho",y.pontos.join(","),(z.pontos||[]).join(",")),
        a.confere(ptab,k+"comprimento",y.comp,z.comprimento),a.confere(ptab,k+"unidades do trecho",y.uct,ze.uct),
        a.confere(ptab,k+"demanda por unidade",y.L,ze.L),a.confere(ptab,k+"carga distribuída",y.C,z.cargaLocal),
        a.confere(ptab,k+"carga acumulada",y.D,z.cargaJusante),a.confere(ptab,k+"total do trecho",y.E,z.momento),
        a.confere(ptab,k+"queda no trecho",y.q,z.queda),a.confere(ptab,k+"queda acumulada",y.acum,z.quedaAcumulada)].every(Boolean);
      return {cel:[desig(y),num(y.uct),num(y.L,2),num(y.C,2),num(y.D,2),num(y.E,2),y.q===null?"—":num(y.q,2),num(y.acum,2),ok?"sim":"não"],marca:i===idx,dif:!ok};
    })};
  a.confere(ptab,"Quantidade de trechos",R.trechos.length,tela.trechos.length);
  return {seletor:seletor};
}

/* ---------- esforço mecânico ---------- */
/* Soma de dois vetores pelo ângulo, escrita linha a linha. */
function audVetor(nome,A,nA,B,nB,ang){
  var c=Math.cos(ang*Math.PI/180), a2=A*A, b2=B*B, cruz=2*A*B*c, soma=a2+b2+cruz, r=Math.sqrt(soma);
  return {r:r,txt:audLinhas(nome+" = ",["√("+num(A,2)+"² + "+num(B,2)+"² + 2 × "+num(A,2)+" × "+num(B,2)+" × cos "+num(ang,2)+"°)",
    "= √("+num(a2,2)+" + "+num(b2,2)+" + 2 × "+num(A,2)+" × "+num(B,2)+" × "+num(c,4)+")",
    "= √("+num(a2,2)+" + "+num(b2,2)+" + ("+num(cruz,2)+"))",
    "= √"+num(soma,2),"= "+num(r,2)+" kgf"])};
}
/* Ângulo entre a resultante parcial e o vão seguinte, escrito linha a linha. */
function audAngulo(nome,base,R,nR,F,nF,G,nG){
  var num1=R*R+F*F-G*G, den=2*R*F, arg=num1/den, lim=Math.max(-1,Math.min(1,arg)), ac=Math.acos(lim)*180/Math.PI;
  return {v:base+ac,fora:arg>1||arg<-1,txt:audLinhas(nome+" = ",[num(base)+" + arccos(("+nR+"² + "+nF+"² − "+nG+"²) ÷ (2 × "+nR+" × "+nF+"))",
    "= "+num(base)+" + arccos(("+num(R,2)+"² + "+num(F,2)+"² − "+num(G,2)+"²) ÷ (2 × "+num(R,2)+" × "+num(F,2)+"))",
    "= "+num(base)+" + arccos(("+num(R*R,2)+" + "+num(F*F,2)+" − "+num(G*G,2)+") ÷ "+num(den,2)+")",
    "= "+num(base)+" + arccos("+num(num1,2)+" ÷ "+num(den,2)+")",
    "= "+num(base)+" + arccos("+num(lim,4)+")",
    "= "+num(base)+" + "+num(ac,2)+"°","= "+num(base+ac,2)+"°"])};
}
function audEsforco(a,o,aud){
  var calc=calcularEsforcos(o), ctx=calc.ctx;
  if(!calc.postes.length) return {aviso:"Nenhum poste com vãos. O esforço sai dos trechos da aba Vãos entre pontos."};
  var id=String(aud.alvo);
  if(!calc.postes.some(function(x){ return x.id===id; })) id=calc.postes[0].id;
  aud.alvo=id;
  var r=calc.postes.filter(function(x){ return x.id===id; })[0], p=r.ponto;
  var seletor=audSelect("Poste","alvo",calc.postes.map(function(x){
    return [x.id,"Poste "+x.id+(x.ponto.letra?" ("+String(x.ponto.letra).toUpperCase()+")":"")+(x.nome?" · "+x.nome:"")]; }),id);
  var trac=function(tag){ return tag?tracaoCabo(tag,ctx.uf,ctx.kv,ctx.vao):null; };

  a.sec("Dados de entrada");
  var origemCabo=o.caboPrimarioMec?"escolhido na aba Esforço mecânico":(tagPrimarioDaFolha(o.caboPrimario)?"cabo primário da folha de dados":"sem cabo primário da GED 3648");
  a.passo({t:"Valores de entrada",
    f:"UF e classe = município · vão básico = folha · cabo primário = folha ou aba de esforço · alturas = tabela de postes ou aba de esforço",
    v:"UF = "+(ctx.uf||"—")+" · classe = "+(ctx.kv?ctx.kv+" kV":"—")+"   (município "+(o.municipio||"—")+")\n"+
      "Vão básico = "+(ctx.vao?ctx.vao+" m":"—")+"   (folha de dados)\n"+
      "Cabo primário = "+(ctx.caboPrim||"—")+"   ("+origemCabo+")\n"+
      "Altura com primário = "+fmtAltura(ctx.alturaPrim)+" m   ("+(o.alturaPostePrim?"escolhida na aba":"padrão")+")\n"+
      "Altura só com secundário = "+fmtAltura(ctx.alturaSec)+" m   ("+(o.alturaPosteSec?"escolhida na aba":"padrão")+")\n"+
      "Final da tag do secundário = automático, poste a poste (veja a estrutura secundária)"});

  // Vãos na ordem da planilha: primários primeiro, mergulho de fora, no máximo quatro.
  var prim=[], sec=[], merg=[];
  (o.trechos||[]).forEach(function(t,i){
    if(!t.de||!t.para) return;
    if(String(t.de)!==id&&String(t.para)!==id) return;
    if(t.classificacao==="M"){ merg.push(i); return; }
    (t.classificacao==="P"||t.classificacao==="PR"?prim:sec).push(i);
  });
  // Poste de mergulho sem vão aéreo: o mergulho conta como primário e secundário (fim de linha).
  var mergComoP=!prim.length&&!sec.length&&merg.length?merg[0]:null;
  if(mergComoP!==null){ prim.push(mergComoP); merg=merg.slice(1); }
  var ordem=prim.concat(sec).slice(0,4);
  var mkV=function(i){ var t=o.trechos[i], cl=i===mergComoP?"P":t.classificacao, bit=t.classificacao==="M"?(o.caboSecundario||null):(bitolaVao(o,t,i)||null);
    var pr=cl==="P"||cl==="PR", neu=cl==="N"||cl==="PR";
    return {t:t,i:i,cl:cl,outro:String(t.de)===id?String(t.para):String(t.de),neutro:neu,
      tagP:pr?(ctx.caboPrim||null):null,bitola:bit,tagS:neu?null:tagSecundario(bit),tagN:neu?"A1/0":null}; };
  var vaos=ordem.map(mkV);
  var rot=function(i){ return rotuloVao(o,id,mkV(i)); };
  var pv=a.passo({t:"Vãos que chegam ao poste",
    f:"Ordem = trechos primários do poste, depois os só secundários, na ordem da grade de trechos; mergulho fica fora, a não ser que seja o único vão do poste (aí conta como primário e secundário, fim de linha); no máximo 4\nTag do secundário = cabo multiplexado da GED 3648 com a bitola do trecho",
    v:"Primários: "+(prim.map(rot).join(", ")||"nenhum")+"\nSó secundários: "+(sec.map(rot).join(", ")||"nenhum")+
      (merg.length?"\nMergulho (fora da conta): "+merg.map(rot).join(", "):"")+"\n"+
      vaos.map(function(v,i){ return "Vão "+(i+1)+" = "+rotuloVao(o,id,v)+" · primário "+(v.tagP||"—")+" · secundário "+
        (v.neutro?"neutro → tag A1/0":(v.bitola?"bitola "+v.bitola+" → tag "+(v.tagS||"sem tag"):"—")); }).join("\n"),
    r:vaos.length+" vão"+(vaos.length===1?"":"s"),fonte:"Tag do multiplexado: tabela Tração de cabos — GED 3648; neutro nu A1/0, como na coluna J da planilha",
    alerta:prim.length+sec.length>4?"Mais de quatro vãos: a conta considera só os quatro primeiros.":null});
  a.confere(pv,"Ordem dos vãos",ordem.join(","),r.vaos.map(function(v){ return v.indice; }).join(","));

  var nPrim=vaos.filter(function(v){ return !!v.tagP||v.cl==="P"||v.cl==="PR"; }).length;
  var crus=[p.ang12,p.ang23,p.ang34];
  var angs=crus.map(function(x){ return audVazio(x)?null:Number(x); });
  if(vaos.length===2&&angs[0]===null) angs[0]=180;
  var falta=(vaos.length>=2&&angs[0]===null)||(vaos.length>=3&&angs[1]===null)||(vaos.length>=4&&angs[2]===null);
  var nomesAng=["vão 1–2 (α)","vão 2–3","vão 3–4"];
  a.passo({t:"Ângulos entre vãos",
    f:"Ângulo = o digitado na grade de postes (180° é linha reta)\nCom dois vãos e o ângulo 1–2 em branco, vale 180°",
    v:vaos.length===1?"Um vão só → fim de linha, sem ângulo":nomesAng.slice(0,vaos.length-1).map(function(n,i){
      return "Ângulo "+n+": "+(audVazio(crus[i])?"em branco":"digitado "+num(Number(crus[i]))+"°")+" → "+(angs[i]===null?"falta":num(angs[i])+"°"); }).join("\n"),
    r:vaos.length===1?"FL":angs.slice(0,vaos.length-1).map(audAng).join(" · "),
    alerta:falta?"Falta ângulo. Sem ele a planilha pede o valor e não escolhe poste: a resultante fica em branco.":null});

  a.sec("Estrutura primária e altura");
  var compacto=nPrim>0&&!!ctx.caboPrim&&ehTagCompacta(ctx.caboPrim);
  var compactoKv=nPrim>0&&!!ctx.caboPrim&&ehCaboCompacto(ctx.caboPrim,ctx.kv);
  var trafo=null; (o.trafos||[]).forEach(function(t){ if(String(t.ponto)===id) trafo=t; });
  // Equipamento: o digitado na coluna F; no poste do transformador, a potência dele.
  var eqDig=String(p.equipamento||"").trim();
  var equip=eqDig||(trafo&&trafo.potencia?String(trafo.potencia).replace(".",","):"")||null;
  var eloG=String(p.elo===undefined||p.elo===null?"":p.elo).trim();
  var varG=(!eloG||/^\d+([,.]\d+)?$/.test(eloG)||eloG==="LD")?"X":eloG;
  var comChave=!!equip&&(/BF$/.test(equip)||/^CF/.test(equip));
  var faixa=null, lf=["Vãos primários = "+nPrim];
  if(nPrim>0){
    lf.push("Cabo "+(ctx.caboPrim||"—")+" é de rede compacta? "+(compacto?"sim":"não"));
    if(compacto){
      if(nPrim===1&&comChave){ faixa="INT"; lf.push("1 vão primário com chave ("+equip+") → faixa INT (interligação)"); }
      else if(nPrim===1){ faixa="FL"; lf.push("1 vão primário → faixa FL (fim de linha)"); }
      else if(nPrim>=3){ faixa="0"; lf.push(nPrim+" vãos primários → faixa 0 (regra da planilha)"); }
      else if(angs[0]!==null){
        var dv=Math.abs(angs[0]-180);
        var d2=Math.abs(angs[0]+(angs[1]===null?0:angs[1])-180);
        if(equip==="DFLBF"&&d2>60&&d2<121){ faixa="FL"; lf.push("Derivação fim de linha com chave: |α + ângulo 2–3 − 180| = "+num(d2)+"°, entre 60° e 121° → faixa FL"); }
        else {
          faixa=dv===0?"0":dv<=6?"6":dv<=30?"30":dv<=60?"60":dv<=135?"135":null;
          lf.push("Deflexão = |"+num(angs[0])+" − 180| = "+num(dv)+"° → "+(faixa?"faixa "+faixa:"fora das faixas"));
        }
      } else lf.push("Sem ângulo 1–2 → sem faixa");
    }
  }
  var est=compacto&&faixa?estruturaCompacta(nPrim,faixa,equip,varG):null;
  if(compacto&&faixa) lf.push("Equipamento no poste: "+(equip?(eqDig?equip+" (coluna Equipamento)":"transformador de "+equip+" kVA"):"nenhum")+
      " · elos e alterações: "+(eloG||"—")+(varG!=="X"?" → alteração "+varG:(eloG?" → não muda a estrutura":"")),
    "Tabela (equipamento "+(equip||"X")+", alteração "+varG+", "+nPrim+" primário"+(nPrim===1?"":"s")+", faixa "+faixa+") → "+
      (est?est.estrutura.CPFL+" · altura "+fmtAltura(est.altura)+" m · mínimo "+est.capacidadeMin+" daN":"sem linha"));
  var pep=a.passo({t:"Estrutura primária",
    f:"Faixa: 1 primário = FL (INT com chave fusível ou faca) · 2 primários = |α − 180| em 0, até 6, até 30, até 60, até 135 · 3 ou mais = 0\nEstrutura = tabela da rede compacta (equipamento, alteração, vãos primários, faixa); o elo e o LD não mudam a estrutura",
    v:lf.join("\n")+(nPrim===0?" → sem estrutura primária":(!compacto?" → sem estrutura primária da tabela":"")),
    r:est?est.estrutura.CPFL:"sem estrutura",fonte:"Tabelas normativas, Estruturas da rede compacta; planilha, aba ESFORÇO MECÂNICO, coluna DU",
    alerta:compacto&&!est&&(angs[0]!==null||nPrim===1)?"Nenhuma linha da tabela para essa combinação.":null});
  a.confere(pep,"Estrutura primária",est?est.estrutura.CPFL:null,r.estruturaPrim);

  var altAuto, la=["Escolhida na grade de postes? "+(p.alturaPoste?"sim, "+fmtAltura(p.alturaPoste)+" m":"não")];
  if(nPrim===0) altAuto=ctx.alturaSec;
  else if(ctx.alturaPrim>=12) altAuto=ctx.alturaPrim;
  else if(!compactoKv) altAuto=11;
  else altAuto=est?Number(est.altura):11;
  la.push("Vãos primários = "+nPrim+(nPrim===0?" → altura só com secundário = "+fmtAltura(ctx.alturaSec)+" m":""));
  if(nPrim>0){
    la.push("Altura com primário de 12 m ou mais? "+(ctx.alturaPrim>=12?"sim → "+fmtAltura(ctx.alturaPrim)+" m":"não ("+fmtAltura(ctx.alturaPrim)+" m)"));
    if(ctx.alturaPrim<12){
      la.push("Cabo "+(ctx.caboPrim||"—")+" de rede compacta em "+(ctx.kv||"—")+" kV? "+(compactoKv?"sim":"não → 11 m"));
      if(compactoKv) la.push(est?"Altura da estrutura "+est.estrutura.CPFL+" = "+fmtAltura(est.altura)+" m":"Sem estrutura na tabela → 11 m");
    }
  }
  var alt=Number(p.alturaPoste)||altAuto;
  la.push("Altura = "+fmtAltura(alt)+" m"+(p.alturaPoste?" (a escolhida; pela regra seria "+fmtAltura(altAuto)+" m)":""));
  var pa=a.passo({t:"Altura do poste",
    f:"Altura = a escolhida na grade; senão: só secundário → altura do secundário · primário com 12 m ou mais escolhido → essa altura · fora da rede compacta → 11 · rede compacta → altura da estrutura",
    v:la.join("\n"),r:fmtAltura(alt)+" m",fonte:"Planilha, aba ESFORÇO MECÂNICO, coluna T"});
  a.confere(pa,"Altura do poste",alt,r.altura);

  a.sec("Forças","Cada cabo puxa o topo com a sua tração, reduzida pela altura em que está preso.");
  var geo=geometriaPoste(alt);
  if(!geo){
    a.passo({t:"Geometria do poste",f:"Medidas = linha da tabela de postes pela altura",v:"Poste de "+fmtAltura(alt)+" m → não está na tabela",
      alerta:"Sem geometria não há conta de força."});
    a.confere(null,"Resultante",null,r.R);
    return {seletor:seletor};
  }
  var temEstai=p.estai==="ECP"||p.estai==="EPP";
  var caboEstai=temEstai?(p.caboEstai||ctx.caboPrim):null;
  var tE=caboEstai?trac(caboEstai):null;
  var desc=(alt===9&&temEstai&&caboEstai&&tE!==null)?0.2:0;
  var L=geo.livre, hP=geo.primario||0, hS=geo.secundario-desc;
  a.passo({t:"Geometria do poste de "+fmtAltura(alt)+" m",
    f:"L, hp, hs, he = tabela de postes pela altura\nEm poste de 9 m com estai, hs = altura do secundário − 0,20",
    v:"Poste de "+fmtAltura(alt)+" m → engastamento "+num(geo.engastamento,2)+" m · L = "+num(L,2)+" m\n"+
      "hp = "+(geo.primario?num(hP,2)+" m":"sem primário (0)")+"\n"+
      "hs = "+(desc?num(geo.secundario,2)+" − 0,20 = "+num(hS,2)+" m":num(hS,2)+" m")+"\n"+
      "he = "+num(geo.estai,2)+" m",
    r:"L = "+num(L,2)+" m",fonte:"Tabelas normativas, Postes — geometria"});
  var lt=[];
  vaos.forEach(function(v,i){
    if(v.tagP) lt.push("Vão "+(i+1)+" primário "+v.tagP+" → "+(trac(v.tagP)===null?"sem valor":num(trac(v.tagP))+" kgf"));
    if(v.tagS) lt.push("Vão "+(i+1)+" secundário "+v.tagS+" → "+(trac(v.tagS)===null?"sem valor":num(trac(v.tagS))+" kgf"));
    if(v.tagN) lt.push("Vão "+(i+1)+" neutro "+v.tagN+" → "+(trac(v.tagN)===null?"sem valor":num(trac(v.tagN))+" kgf"));
    if(!v.tagP&&!v.tagS&&!v.tagN) lt.push("Vão "+(i+1)+" sem cabo com tração (sem tag)");
  });
  if(caboEstai) lt.push("Estai "+p.estai+" com "+caboEstai+" → "+(tE===null?"sem valor":num(tE)+" kgf"));
  a.passo({t:"Tração de projeto dos cabos",
    f:"Tração = tabela GED 3648 pela tag do cabo + UF + classe de tensão + vão básico",
    v:"Linha da tabela: UF "+(ctx.uf||"—")+" · "+(ctx.kv||"—")+" kV · vão básico "+(ctx.vao||"—")+" m\n"+lt.join("\n"),
    fonte:"Tabelas normativas, Tração de cabos — GED 3648",
    alerta:/sem valor/.test(lt.join(" "))?"Cabo sem tração na tabela: a parcela dele fica zero.":null});

  var esp=p.calcEspecifico==="Sim", F=[0,0,0,0], contas=[];
  vaos.forEach(function(v,i){
    var tP=v.tagP?trac(v.tagP):null, tS=v.tagS?trac(v.tagS):(v.tagN?trac(v.tagN):null);
    var l1=[], l2=[], l3=[], soma=0;
    var parc=function(h,t){ var raz=h/L, pr=raz*t; soma+=pr; l1.push(num(h,2)+" ÷ "+num(L,2)+" × "+num(t)); l2.push(num(raz,4)+" × "+num(t)); l3.push(num(pr,2)); };
    if(tP!==null) parc(hP,tP);
    if(tS!==null) parc(hS,tS);
    if(i===0&&temEstai&&caboEstai&&tE!==null) parc(geo.estai,tE);
    var fat=(esp&&ctx.vao)?(Number(v.t.comprimento)||0)/ctx.vao:1;
    F[i]=soma*fat;
    var ini="F"+(i+1)+" = ";
    if(!l1.length){ contas.push(ini+"0 (sem cabo com tração)"); return; }
    var linhas=[l1.join(" + "),"= "+l2.join(" + ")];
    if(l3.length>1) linhas.push("= "+l3.join(" + ")+" = "+num(soma,2));
    if(fat!==1) linhas.push("= "+num(soma,2)+" × "+num(Number(v.t.comprimento)||0,1)+" ÷ "+num(ctx.vao)+"   (vão real ÷ vão básico)","= "+num(soma,2)+" × "+num(fat,4));
    linhas.push("= "+num(F[i],2)+" kgf");
    contas.push(audLinhas(ini,linhas));
  });
  var pf=a.passo({t:"Força de cada vão no topo",
    f:"F = hp ÷ L × tração do primário + hs ÷ L × tração do secundário (ou do neutro)"+(temEstai?" + he ÷ L × tração do estai (só no vão 1)":"")+
      (esp?"\nVão real: F × comprimento do trecho ÷ vão básico":""),
    v:contas.join("\n\n"),r:F.slice(0,vaos.length).map(function(f,i){ return "F"+(i+1)+" = "+num(f,2); }).join(" · "),
    fonte:"Planilha, aba ESFORÇO MECÂNICO"+(temEstai?"; estai na coluna CU":"")});
  F.forEach(function(f,i){ a.confere(pf,"F"+(i+1),f,r.F[i]); });

  a.sec("Resultante","As forças dos vãos são somadas duas a duas pelo ângulo entre elas.");
  var res=null;
  if(falta){
    a.passo({t:"Composição das forças",f:"R1 = √(F1² + F2² + 2 × F1 × F2 × cos α), e assim por diante",v:"Falta ângulo entre vãos → sem conta",
      alerta:"A resultante não é calculada sem todos os ângulos."});
  } else {
    var F1=F[0],F2=F[1],F3=F[2],F4=F[3];
    var temR=angs[1]!==null, temS=angs[2]!==null;
    var alfa=Number(angs[0])||0;
    var R1=0,R2=0,R3=0,beta=0,gama=0,v1=null,b=null,v2=null,g=null,v3=null;
    if(F2!==0){ v1=audVetor("R1",F1,"F1",F2,"F2",alfa); R1=v1.r; }
    if(temR&&F1!==0&&F2!==0&&R1>0){ b=audAngulo("β",angs[1],R1,"R1",F2,"F2",F1,"F1"); beta=b.v; }
    if(F3!==0&&temR){ v2=audVetor("R2",R1,"R1",F3,"F3",beta); R2=v2.r; }
    if(temS&&F3!==0&&R2>0){ g=audAngulo("γ",angs[2],R2,"R2",F3,"F3",R1,"R1"); gama=g.v; }
    if(F4!==0&&temS){ v3=audVetor("R3",R2,"R2",F4,"F4",gama); R3=v3.r; }
    var limTxt="O valor dentro do arccos saiu do intervalo de −1 a 1 por arredondamento e foi limitado a ele.";
    if(v1){ var p1=a.passo({t:"R1, vãos 1 e 2",f:"R1 = √(F1² + F2² + 2 × F1 × F2 × cos α)",v:v1.txt,r:num(R1,2)+" kgf"}); a.confere(p1,"R1",R1,r.res.R1); }
    if(v2){
      var pb=a.passo({t:"Ângulo β, entre R1 e o vão 3",f:"β = ângulo vão 2–3 + arccos((R1² + F2² − F1²) ÷ (2 × R1 × F2))",
        v:b?b.txt:"R1 = 0 ou força zero → β = 0",r:num(beta,2)+"°",alerta:b&&b.fora?limTxt:null});
      a.confere(pb,"β",beta,r.res.beta);
      var p2=a.passo({t:"R2, com o vão 3",f:"R2 = √(R1² + F3² + 2 × R1 × F3 × cos β)",v:v2.txt,r:num(R2,2)+" kgf"});
      a.confere(p2,"R2",R2,r.res.R2);
    }
    if(v3){
      var pg=a.passo({t:"Ângulo γ, entre R2 e o vão 4",f:"γ = ângulo vão 3–4 + arccos((R2² + F3² − R1²) ÷ (2 × F3 × R2))",
        v:g?g.txt:"R2 = 0 ou força zero → γ = 0",r:num(gama,2)+"°",alerta:g&&g.fora?limTxt:null});
      a.confere(pg,"γ",gama,r.res.gama);
      var p3=a.passo({t:"R3, com o vão 4",f:"R3 = √(R2² + F4² + 2 × R2 × F4 × cos γ)",v:v3.txt,r:num(R3,2)+" kgf"});
      a.confere(p3,"R3",R3,r.res.R3);
    }
    if(F1!==0&&F2===0&&F3===0&&F4===0) res={R:F1,de:"F1"};
    else if(F1!==0&&F2!==0&&F3===0&&F4===0) res={R:R1,de:"R1"};
    else if(F1!==0&&F2!==0&&F3!==0&&F4===0) res={R:R2,de:"R2"};
    else if(F1!==0&&F2!==0&&F3!==0&&F4!==0) res={R:R3,de:"R3"};
    else if(F1===0&&F2===0&&F3===0&&F4===0) res={R:0,de:"nenhuma força"};
  }
  var R=res?res.R:null;
  var fz=F.map(function(f,i){ return "F"+(i+1)+(f!==0?" ≠ 0":" = 0"); }).join(" · ");
  var pr=a.passo({t:"Força resultante",
    f:"R = F1 com um vão · R1 com dois · R2 com três · R3 com quatro (o último vão que tem força)",
    v:falta?"Falta ângulo → sem resultante":fz+(R===null?" → combinação sem resultante":" → R = "+res.de+" = "+num(R,2)+" kgf"),
    r:R===null?"—":num(R,2)+" kgf",fonte:"Planilha, aba ESFORÇO MECÂNICO, coluna U",
    alerta:!falta&&R===null?"Há vão sem força no meio dos outros: a planilha não tem resultante para essa combinação.":null});
  a.confere(pr,"Resultante",R,r.R);

  a.sec("Escolha do poste");
  var caps=capacidadesPoste(), calcN=null, lc=[];
  caps.forEach(function(c){
    if(calcN!==null||R===null) return;
    var cabe=R<=c.util+1e-9;
    lc.push(c.nominal+" daN: útil = "+num(c.nominal)+" × "+num(c.tolerancia,2)+" = "+num(c.util,2)+" kgf → "+num(c.util,2)+" ≥ "+num(R,2)+"? "+(cabe?"sim":"não"));
    if(cabe) calcN=c.nominal;
  });
  var pcap=a.passo({t:"Capacidade calculada",
    f:"Útil = nominal × tolerância\nCapacidade calculada = a menor nominal com útil ≥ resultante",
    v:R===null?"Sem resultante → sem capacidade":lc.join("\n")+(calcN===null?"\nNenhuma comporta":"\nCapacidade calculada = "+calcN+" daN"),
    r:calcN===null?"nenhuma":calcN+" daN",fonte:"Tabelas normativas, Postes — capacidade útil",
    alerta:R!==null&&calcN===null?"A resultante passa do maior poste da tabela.":null});
  a.confere(pcap,"Capacidade calculada",calcN,r.calc?r.calc.nominal:null);

  var c200=null, c400=null; caps.forEach(function(c){ if(c.nominal===200) c200=c; if(c.nominal===400) c400=c; });
  var sec1=vaos[0]&&(vaos[0].tagS||vaos[0].tagN), sec2=vaos[1]&&(vaos[1].tagS||vaos[1].tagN), sec3=vaos[2]&&(vaos[2].tagS||vaos[2].tagN);
  var doisSec=!!(sec1&&sec2&&!sec3), desvio=angs[0]===null?null:Math.abs(angs[0]-180), semAng23=angs[1]===null;
  var tem120=vaos.some(function(v){ return v.tagS&&String(v.tagS).slice(0,2)==="12"; });
  var ambos120=doisSec&&/^12[01]$/.test(String(sec1))&&/^12[01]$/.test(String(sec2));
  var minEst=est?Number(est.capacidadeMin):null;
  var u200=c200?num(c200.util,0):"—", u400=c400?num(c400.util,0):"—";
  var conds=[
    {txt:"Dois vãos secundários de 120 mm², poste de 9 m, deflexão até "+ctx.angMax9+"°, sem ângulo 2–3 e R até "+u200+" kgf → 200",
     ok:doisSec&&alt===9&&desvio!==null&&desvio<=ctx.angMax9&&semAng23&&ambos120&&!!c200&&R<=c200.util,poste:200},
    {txt:"Dois vãos com secundário ou neutro, poste de 9 m, deflexão acima de "+ctx.angMax9+"°, sem ângulo 2–3 e R até "+u400+" kgf → 400",
     ok:doisSec&&alt===9&&desvio!==null&&desvio>ctx.angMax9&&semAng23&&!!c400&&R<=c400.util,poste:400},
    {txt:"Poste de 12 m ou mais com R até "+u200+" kgf → 400",ok:alt>=12&&!!c200&&R<=c200.util,poste:400},
    {txt:"Sem rede compacta, com secundário de 120 mm² e capacidade calculada 200 → 400",
     ok:(nPrim===0||!compacto)&&tem120&&calcN===200,poste:400},
    {txt:"Primário fora da rede compacta → capacidade calculada",ok:nPrim>0&&!compacto,poste:calcN},
    {txt:"Poste de 9 m ou só com secundário → capacidade calculada",ok:alt===9||nPrim===0,poste:calcN},
    {txt:"Rede compacta com mínimo da estrutura ≥ capacidade calculada → mínimo da estrutura",ok:minEst!==null&&minEst>=calcN,poste:minEst},
    {txt:"Rede compacta com capacidade calculada acima do mínimo → capacidade calculada",ok:minEst!==null,poste:calcN}];
  var pode=R!==null&&calcN!==null, poste=null, achou=-1;
  if(pode) conds.some(function(c,i){ if(c.ok){ poste=c.poste; achou=i; return true; } return false; });
  var sn=function(b){ return b?"sim":"não"; };
  var fatos=["Altura = "+fmtAltura(alt)+" m · vãos primários = "+nPrim+" · rede compacta = "+sn(compacto),
    "Dois vãos secundários (1 e 2, sem o 3) = "+sn(doisSec)+" · os dois de 120 mm² = "+sn(ambos120)+" · algum de 120 mm² = "+sn(tem120),
    "Deflexão |α − 180| = "+(desvio===null?"—":num(desvio)+"°")+" · ângulo 2–3 em branco = "+sn(semAng23),
    "R = "+(R===null?"—":num(R,2)+" kgf")+" · útil 200 = "+u200+" · útil 400 = "+u400,
    "Capacidade calculada = "+(calcN===null?"—":calcN+" daN")+" · mínimo da estrutura = "+(minEst===null?"—":minEst+" daN")];
  var pregra=a.passo({t:"Regra do poste",
    f:"As condições da tabela abaixo são testadas na ordem; vale a primeira que se cumprir",
    v:fatos.join("\n")+"\n"+(!pode?"Sem resultante ou sem capacidade → sem poste":(achou>=0?"Primeira que se cumpre: condição "+(achou+1)+" → "+poste+" daN":"Nenhuma condição se cumpre")),
    tab:{cab:["Ordem","Condição","Cumpre?","Poste (daN)"],num:[3],linhas:conds.map(function(c,i){
      return {cel:[String(i+1),c.txt,!pode?"—":(achou>=0&&i>achou?"não testada":sn(c.ok)),audVazio(c.poste)?"—":String(c.poste)],marca:i===achou}; })},
    r:poste?poste+" daN":"sem poste",fonte:"Planilha, aba ESFORÇO MECÂNICO, coluna V",
    alerta:pode&&poste===null?"Nenhuma condição se cumpre.":null});
  a.confere(pregra,"Capacidade do poste",poste,r.poste);
  var nome=poste?String(alt).replace(".",",")+"/"+(poste/100):null;
  var pnome=a.passo({t:"Tipo de poste",f:"Tipo = altura / (capacidade ÷ 100)",
    v:poste?"Tipo = "+fmtAltura(alt)+" / ("+poste+" ÷ 100) = "+fmtAltura(alt)+" / "+(poste/100)+" = "+nome:"Sem capacidade → sem tipo de poste",
    r:nome||"—",
    alerta:poste&&!posteExiste(alt,poste)?"Não há poste de "+fmtAltura(alt)+" m com "+poste+" daN na tabela de postes disponíveis.":null});
  a.confere(pnome,"Tipo de poste",nome,r.nome);

  a.sec("Estrutura secundária","Coluna X da planilha.");
  var tab=cat("estruturas_sec")||{}, conf=tab.configuracoes||[], ests=tab.estruturas||[];
  // Final 0 ou 1, refeito aqui sem usar o motor: conta os vãos com cabo de fase.
  var nFase=0; vaos.forEach(function(v){ if(v.tagS&&!v.neutro) nFase++; });
  var suf=(trafo||nFase<2)?"0":"1";
  var porque=trafo?"poste do transformador "+trafo.id+": o circuito começa aqui, final 0":
    (nFase<2?"um só vão com cabo de fase: o cabo termina no poste, final 0":nFase+" vãos com cabo de fase: o cabo passa pelo poste, final 1");
  var cel=vaos.map(function(v){ return v.neutro?"N":(v.tagS?String(v.tagS).slice(0,-1)+suf:""); });
  var nSec=cel.filter(Boolean).length, regra=null, motivo="";
  if(!vaos.some(function(v){ return !!v.tagS||v.neutro; })) motivo="Nenhum vão com secundário → sem estrutura secundária";
  else if(vaos[0]&&(vaos[0].cl==="P"||vaos[0].cl==="PR")&&!cel[0]) motivo="Vão 1 com primário e sem secundário → a planilha pede o cabo secundário desse vão";
  else if(nSec>=4){ motivo="Quatro vãos secundários → a planilha pede a estrutura digitada"; }
  else if(trafo){ regra=nomeEstrutura("ITA.ITA"); motivo="Poste do transformador "+trafo.id+" → os circuitos começam aqui para os dois lados: ITA.ITA, como na planilha"; }
  var chave=(cel[0]||"")+(cel[1]||"")+(cel[2]||""), codigo=null, faixaS=null, linhaCod=null, linhaEst=null, ds=null;
  if(!motivo){
    conf.some(function(c){ if(c.t1+c.t2+c.t3===chave){ codigo=c.codigo; linhaCod=c; return true; } return false; });
    if(vaos.length===1) faixaS="FL";
    else if(angs[0]!==null){
      ds=Math.abs(angs[0]+(angs[1]===null?0:angs[1])-180);
      faixaS=ds===0?"0":ds<=45?"45":ds<=90?"90":ds<=240?"90":null;
    }
    if(codigo&&faixaS) ests.some(function(e){ if(e.alteracao+e.t1+e.t2+e.t3+e.deflexao===codigo+faixaS){ regra=e.estrutura; linhaEst=e; return true; } return false; });
  }
  var ls=[];
  if(motivo) ls.push(motivo);
  else {
    ls.push("Final da tag: "+porque);
    ls.push(vaos.slice(0,3).map(function(v,i){ return "Vão "+(i+1)+": "+(v.neutro?"neutro → N":(v.tagS?"tag "+v.tagS+" com final "+suf+" → "+cel[i]:"sem secundário → (vazio)")); }).join("\n"));
    ls.push("Chave = "+cel.slice(0,3).map(function(c){ return c||"(vazio)"; }).join(" + ")+" = "+(chave||"(vazia)")+" → código "+(codigo||"não encontrado"));
    ls.push(vaos.length===1?"Um vão → faixa FL":(angs[0]===null?"Sem ângulo → sem faixa":
      "Deflexão = |"+num(angs[0])+" + "+num(angs[1]===null?0:angs[1])+" − 180| = "+num(ds)+"° → "+(faixaS?"faixa "+faixaS:"fora das faixas")));
    if(codigo&&faixaS) ls.push("Tabela (código "+codigo+", faixa "+faixaS+") → "+(regra||"sem linha"));
  }
  var psec=a.passo({t:"Estrutura secundária pela regra",
    f:"Final da tag = 0 no poste de transformador ou com um só vão de fase; 1 com dois ou mais vãos de fase\nChave = tag do secundário dos vãos 1, 2 e 3 com esse final (N para neutro) → código\nFaixa = |ângulo 1–2 + ângulo 2–3 − 180|: 0, até 45°, até 90° (até 240° também é 90°); um vão só = FL\nEstrutura = tabela por código + faixa",
    v:ls.join("\n"),r:regra||"sem estrutura pela regra",fonte:"Tabelas normativas, Estrutura secundária — códigos e por deflexão",
    alerta:!motivo&&!linhaCod?"Combinação de cabos fora da tabela de códigos.":(!motivo&&codigo&&faixaS&&!linhaEst?"Código e faixa fora da tabela de estruturas.":null)});
  if(p.estruturaSecManual){
    var pman=a.passo({t:"Estrutura secundária usada",f:"Usada = a escolhida na grade de postes, quando houver; senão a da regra",
      v:"Escolhida na grade: "+p.estruturaSecManual+(nomeEstrutura(String(p.estruturaSecManual))!==String(p.estruturaSecManual)?
        " (hoje com o nome "+nomeEstrutura(String(p.estruturaSecManual))+")":"")+" (a regra daria "+(regra||"nenhuma")+")",r:nomeEstrutura(String(p.estruturaSecManual))});
    a.confere(pman,"Estrutura secundária",nomeEstrutura(String(p.estruturaSecManual)),r.estruturaSec);
  } else a.confere(psec,"Estrutura secundária",regra,r.estruturaSec);
  return {seletor:seletor};
}

/* ---------- cintas e suporte ---------- */
function audCintasPoste(o,r){
  var out={nome:r.nome,topo:null,con:conicidadePadrao(),lum:"",letra:"",ped:[]};
  if(!r.nome) return out;
  items("cintas").forEach(function(x){ if(String(x.bitola)===r.nome) out.topo=Number(x.diamTopo); });
  var p=r.ponto, n2=Number(p.lumT2)||0, n1=Number(p.lumT1)||0;
  out.n1=n1; out.n2=n2;
  out.lum=n2>0?(n2===1?"":n2+"x")+(o.luminaria2||""):(n1>0?(n1===1?"":n1+"x")+(o.luminaria||""):"");
  out.letra=out.lum?out.lum.charAt(0):"";
  var ped=[];
  if(r.estruturaPrim) ped.push({tipo:"Estrutura primária",estrutura:r.estruturaPrim});
  if(r.estai) ped.push({tipo:r.estai==="ECP"?"Estai cruzeta a poste":"Estai poste a poste",estrutura:nomeEstrutura(r.estai)});
  if(r.estruturaSec) ped.push({tipo:"Estrutura secundária",estrutura:r.estruturaSec});
  if(out.lum&&!/[0-9]/.test(out.letra)) ped.push({tipo:"Braço de iluminação pública",estrutura:out.letra,lum:out.lum});
  ped.forEach(function(q){
    q.chave=r.nome+q.estrutura;
    q.lin=linhaCinta(r.nome,q.estrutura);
    q.cintas=(q.lin&&out.topo!==null)?q.lin.posicoes.map(function(pos){
      var dia=out.topo+pos*out.con, limpo=Math.round(dia*1e6)/1e6;
      return {pos:pos,dia:dia,div:(limpo-5)/10,cinta:Math.ceil((limpo-5)/10)*10};
    }):[];
  });
  out.ped=ped;
  return out;
}
function audContaCinta(topo,con,c,rot){
  var pad=new Array(rot.length+1).join(" ");
  return rot+"Ø = "+num(topo,0)+" + "+num(c.pos,0)+" × "+num(con,2)+" = "+num(topo,0)+" + "+num(c.pos*con,2)+" = "+num(c.dia,1)+" mm\n"+
    pad+"Cinta = ("+num(c.dia,1)+" − 5) ÷ 10 = "+num(c.dia-5,1)+" ÷ 10 = "+num(c.div,2)+" → "+(c.cinta/10)+" × 10 = "+c.cinta+" mm";
}
function audCintas(a,o,aud){
  var C=calcularCintas(o);
  if(!C.postes.length) return {aviso:"Nenhum poste com vãos. As cintas saem do tipo de poste e das estruturas do esforço mecânico."};
  var id=String(aud.alvo);
  if(id!=="__total"&&!C.postes.some(function(x){ return x.esforco.id===id; })) id=C.postes[0].esforco.id;
  aud.alvo=id;
  var seletor=audSelect("Poste","alvo",C.postes.map(function(x){ var r=x.esforco;
    return [r.id,"Poste "+r.id+(r.ponto.letra?" ("+String(r.ponto.letra).toUpperCase()+")":"")+(r.nome?" · "+r.nome:"")]; })
    .concat([["__total","Totais da obra"]]),id);

  if(id==="__total"){
    a.sec("Totais da obra","Soma das cintas e suportes de todos os postes.");
    var porD={}, deOnde={}, sup={}, supDe={};
    C.postes.forEach(function(x){
      var m=audCintasPoste(o,x.esforco), rid=x.esforco.id;
      m.ped.forEach(function(q){
        q.cintas.forEach(function(c){ porD[c.cinta]=(porD[c.cinta]||0)+1; (deOnde[c.cinta]=deOnde[c.cinta]||{})[rid]=((deOnde[c.cinta]||{})[rid]||0)+1; });
        if(q.lin) Object.keys(q.lin.suportes||{}).forEach(function(d){ var n=Number(q.lin.suportes[d]);
          sup[d]=(sup[d]||0)+n; (supDe[d]=supDe[d]||{})[rid]=((supDe[d]||{})[rid]||0)+n; });
      });
    });
    var junta=function(m){ var ks=Object.keys(m);
      return ks.map(function(k){ return m[k]+" (poste "+k+")"; }).join(" + ")+(ks.length>1?" = "+ks.reduce(function(s,k){ return s+m[k]; },0):""); };
    var ds=Object.keys(porD).concat(Object.keys(C.porDiametro)).map(Number)
      .filter(function(d,i,l){ return l.indexOf(d)===i; }).sort(function(x,y){ return x-y; });
    var tot=ds.reduce(function(s,d){ return s+(porD[d]||0); },0);
    var pt=a.passo({t:"Cintas por diâmetro",f:"Total de cada diâmetro = soma das cintas desse diâmetro em todos os postes\nTotal geral = soma dos diâmetros",
      v:(ds.map(function(d){ return "Ø"+d+" = "+(deOnde[d]?junta(deOnde[d]):"0"); }).join("\n")||"Nenhuma cinta")+
        (ds.length?"\nTotal = "+audSoma(ds.map(function(d){ return porD[d]||0; })).txt:""),
      r:tot+" cinta"+(tot===1?"":"s")});
    ds.forEach(function(d){ a.confere(pt,"Cintas de "+d+" mm",porD[d]||0,C.porDiametro[d]||0); });
    var ss=Object.keys(sup).concat(Object.keys(C.suportes)).map(Number)
      .filter(function(d,i,l){ return l.indexOf(d)===i; }).sort(function(x,y){ return x-y; });
    var ps=a.passo({t:"Suporte de transformador",
      f:"Suportes = os da estrutura primária dos postes de transformador, pela tabela de cintas\nTotal de cada diâmetro = soma dos postes",
      v:ss.map(function(d){ return "Ø"+d+" = "+(supDe[d]?junta(supDe[d]):"0"); }).join("\n")||"Nenhum poste com suporte na tabela → 0",
      r:ss.length?ss.map(function(d){ return (sup[d]||0)+" × Ø"+d; }).join(", "):"nenhum suporte",fonte:"Tabelas normativas, Cintas por estrutura"});
    ss.forEach(function(d){ a.confere(ps,"Suportes de "+d+" mm",sup[d]||0,C.suportes[d]||0); });
    return {seletor:seletor};
  }

  var x=C.postes.filter(function(y){ return y.esforco.id===id; })[0], r=x.esforco, k=x.cintas;
  a.sec("Poste "+id+(r.ponto.letra?" ("+String(r.ponto.letra).toUpperCase()+")":""));
  if(!r.nome){
    a.passo({t:"Tipo de poste",f:"Tipo de poste = resultado do esforço mecânico",v:"Poste "+id+" → sem tipo no esforço mecânico",
      alerta:"Este poste ainda não tem tipo: resolva o esforço mecânico dele primeiro."});
    return {seletor:seletor};
  }
  var m=audCintasPoste(o,r);
  a.passo({t:"Tipo de poste e diâmetro do topo",
    f:"Ø do topo = cadastro de diâmetro de poste e cintas pela bitola do poste\nConicidade = 0,02 mm por mm, fixa",
    v:"Tipo de poste = "+r.nome+"   (esforço mecânico)\nØ do topo = "+(m.topo===null?"sem cadastro":num(m.topo,0)+" mm")+"   (cadastro, bitola "+r.nome+")\nConicidade = "+num(m.con,2)+" mm por mm",
    r:m.topo===null?"—":"Ø topo "+num(m.topo,0)+" mm",fonte:"Tabelas normativas, Diâmetro de poste e cintas; conicidade da coluna F da planilha",
    alerta:m.topo===null?"O poste "+r.nome+" não tem diâmetro de topo no cadastro de cintas.":null});
  var le=m.ped.filter(function(q){ return !q.lum; }).map(function(q){
    return q.tipo+": "+r.nome+" + "+q.estrutura+" = "+q.chave+"   (na tabela: "+(q.lin?"sim":"não")+")"; });
  le.push("Luminária: tipo 2 = "+(m.n2||0)+", tipo 1 = "+(m.n1||0)+" → "+(m.lum?m.lum:"nenhuma")+
    (m.lum?(/[0-9]/.test(m.letra)?" → começa com número, sem braço":" → letra "+m.letra+" → "+r.nome+" + "+m.letra+" = "+r.nome+m.letra+
      "   (na tabela: "+(linhaCinta(r.nome,m.letra)?"sim":"não")+")"):""));
  var pe=a.passo({t:"Estruturas montadas no poste",
    f:"Chave = tipo de poste + nome da estrutura (primária, estai, secundária)\nBraço de iluminação = primeira letra do modelo da luminária do poste (a do tipo 2 tem prioridade; com mais de uma, o modelo vira 2x… e não há braço)",
    v:le.join("\n"),r:m.ped.map(function(q){ return q.chave; }).join(" · ")||"nenhuma chave",
    fonte:"Planilha, aba ESFORÇO MECÂNICO, colunas DN a DR; luminária pela coluna AA",
    alerta:m.lum&&/[0-9]/.test(m.letra)?"Mais de uma luminária no poste ("+m.lum+"): sem cinta de braço.":null});
  a.confere(pe,"Chaves do poste",m.ped.filter(function(q){ return !!q.lin; }).map(function(q){ return q.chave; }).join(" · "),
    k.chaves.map(function(c){ return c.chave; }).join(" · "));
  var resumo={}, deQuem={};
  m.ped.forEach(function(q){
    if(!q.lin){ a.passo({t:q.tipo+" "+q.estrutura,f:"Posições = tabela de cintas por estrutura, chave "+q.chave,v:"Chave "+q.chave+" → não está na tabela",
      alerta:"Este item fica sem cinta."}); return; }
    var eng=null; k.chaves.forEach(function(c){ if(c.chave===q.chave) eng=c; });
    var sp=Object.keys(q.lin.suportes||{});
    var pq=a.passo({t:q.tipo+" "+q.estrutura,
      f:"Posições = tabela de cintas por estrutura (chave "+q.chave+")\nØ no ponto = Ø do topo + posição × "+num(m.con,2)+"\nCinta = (Ø − 5) ÷ 10, arredondado para cima, × 10",
      txt:"A cinta é o menor múltiplo de 10 mm que acomoda o diâmetro, com folga de 5 mm.",
      v:"Posições: "+(q.lin.posicoes.map(function(x){ return num(x,0); }).join(", ")||"nenhuma")+" mm\n\n"+
        (q.cintas.map(function(c){ return audContaCinta(m.topo,m.con,c,num(c.pos,0)+" mm: "); }).join("\n\n")||"Sem Ø do topo → sem cinta")+
        (sp.length?"\n\nSuporte de transformador: "+sp.map(function(d){ return q.lin.suportes[d]+" × Ø"+d+" mm"; }).join(", "):""),
      fonte:"Tabelas normativas, Cintas por estrutura"});
    q.cintas.forEach(function(c,j){
      var e=eng&&eng.cintas[j];
      a.confere(pq,q.chave+", posição "+c.pos+": Ø",c.dia,e?e.diametro:null);
      a.confere(pq,q.chave+", posição "+c.pos+": cinta",c.cinta,e?e.cinta:null);
      resumo[c.cinta]=(resumo[c.cinta]||0)+1;
      (deQuem[c.cinta]=deQuem[c.cinta]||{})[q.chave]=((deQuem[c.cinta]||{})[q.chave]||0)+1;
    });
    a.confere(pq,q.chave+": quantidade de cintas",q.cintas.length,eng?eng.cintas.length:0);
    pq.r=q.cintas.map(function(c){ return "Ø"+c.cinta; }).join(", ")||"nenhuma cinta";
  });
  var chavesR=Object.keys(resumo).map(Number).sort(function(x,y){ return x-y; });
  if(chavesR.length){
    var totP=chavesR.reduce(function(s,d){ return s+resumo[d]; },0);
    a.passo({t:"Cintas deste poste",f:"Quantidade de cada diâmetro = contagem das cintas acima",
      v:chavesR.map(function(d){ var q=deQuem[d], ks=Object.keys(q);
        return "Ø"+d+" = "+ks.map(function(c){ return q[c]+" ("+c+")"; }).join(" + ")+(ks.length>1?" = "+resumo[d]:""); }).join("\n")+
        "\nTotal = "+audSoma(chavesR.map(function(d){ return resumo[d]; })).txt,
      r:totP+" cinta"+(totP===1?"":"s")});
  }
  return {seletor:seletor};
}

/* ---------- cadastro de diâmetro de poste e cintas ---------- */
function audCintasCadastro(a,o,aud){
  var l=items("cintas");
  if(!l.length) return {aviso:"A tabela de diâmetro de poste e cintas está vazia."};
  var i=Number(aud.alvo); if(!(i>=0&&i<l.length)) i=0;
  var d=audVazio(aud.sub)||isNaN(Number(aud.sub))?1000:Number(aud.sub);
  aud.alvo=String(i); aud.sub=String(d);
  var r=l[i], con=conicidadePadrao(), topo=Number(r.diamTopo), base=Number(r.diamBase), alt=Number(r.altura);
  var seletor=audSelect("Bitola","alvo",l.map(function(x,j){ return [String(j),x.bitola]; }),i)+
    '<div class="fld"><label>Distância do topo (mm)</label><input type="number" data-aud="sub" value="'+esc(d)+'" step="10" min="0"></div>';
  a.sec("Bitola "+r.bitola);
  a.passo({t:"Linha do cadastro",f:"Valores = linha da bitola no cadastro de diâmetro de poste e cintas",
    v:"Bitola "+r.bitola+" → altura "+num(alt,1)+" m · carga "+(r.carga||"—")+" daN · Ø topo "+num(topo,0)+" mm · Ø base "+num(base,0)+" mm\n"+
      "Comprimento = "+num(alt,1)+" × 1000 = "+num(alt*1000,0)+" mm",
    r:"Ø topo "+num(topo,0)+" mm",fonte:"Tabelas normativas, Diâmetro de poste e cintas"});
  a.passo({t:"Conicidade",
    f:"Conicidade = 0,02 mm por mm, fixa para todas as bitolas (coluna F da planilha: topo + distância × 0,02)",
    v:"Conicidade usada = "+num(con,2)+"\nSó para comparar, pela base e o topo seria ("+num(base,0)+" − "+num(topo,0)+") ÷ "+num(alt*1000,0)+
      " = "+num(base-topo,0)+" ÷ "+num(alt*1000,0)+" = "+num((base-topo)/(alt*1000),5),
    r:num(con,2)+" mm por mm"});
  var dia=topo+d*con, limpo=Math.round(dia*1e6)/1e6, cinta=Math.ceil((limpo-5)/10)*10;
  a.sec("Ponto a "+num(d,0)+" mm do topo","Mesma conta da calculadora Conferir um ponto do poste.");
  var pd=a.passo({t:"Diâmetro no ponto",f:"Ø = Ø do topo + distância × conicidade",
    v:audLinhas("Ø = ",[num(topo,0)+" + "+num(d,0)+" × "+num(con,2),"= "+num(topo,0)+" + "+num(d*con,2),"= "+num(dia,1)+" mm"]),
    r:num(dia,1)+" mm",alerta:d>alt*1000?"A distância passa do comprimento do poste ("+num(alt*1000,0)+" mm).":null});
  a.confere(pd,"Ø no ponto",dia,diametroNoPoste(r.bitola,d));
  var pc=a.passo({t:"Cinta",f:"Cinta = (Ø − 5) ÷ 10, arredondado para cima, × 10",
    v:audLinhas("Cinta = ",["("+num(dia,1)+" − 5) ÷ 10","= "+num(limpo-5,1)+" ÷ 10","= "+num((limpo-5)/10,2)+" → "+(cinta/10)+" (para cima)","= "+(cinta/10)+" × 10 = "+cinta+" mm"]),
    r:"Ø "+cinta+" mm",txt:"O menor múltiplo de 10 mm que acomoda o diâmetro, com folga de 5 mm: até 5 mm acima da dezena fica na dezena de baixo."});
  a.confere(pc,"Cinta no ponto",cinta,cintaPara(dia));

  var tela=pontosDe(r), lp=[];
  var pp=a.passo({t:"Pontos de fixação D1 a D10",f:"Para cada ponto: Ø = Ø do topo + distância × "+num(con,2)+" · cinta = (Ø − 5) ÷ 10, para cima, × 10",
    txt:"Coluna Pontos de fixação da tabela."});
  (r.distancias||[]).forEach(function(dd,j){
    if(audVazio(dd)) return;
    var di=topo+Number(dd)*con, li=Math.round(di*1e6)/1e6, ci=Math.ceil((li-5)/10)*10, e=tela[j]||{};
    a.confere(pp,"D"+(j+1)+": cinta",ci,e.cinta);
    a.confere(pp,"D"+(j+1)+": Ø",Number(di.toFixed(1)),e.diametro);
    lp.push(audContaCinta(topo,con,{pos:Number(dd),dia:di,div:(li-5)/10,cinta:ci},"D"+(j+1)+" a "+num(dd,0)+" mm: "));
  });
  pp.v=lp.join("\n\n")||"Nenhum ponto definido";
  if(!lp.length) pp.r="nenhum ponto definido";

  var faixas=[], atual=null;
  for(var dd=0; dd<=alt*1000; dd+=10){
    var di2=topo+dd*con, c2=Math.ceil((Math.round(di2*1e6)/1e6-5)/10)*10;
    if(!atual||atual.cinta!==c2){ atual={cinta:c2,de:Number(di2.toFixed(1)),ate:Number(di2.toFixed(1))}; faixas.push(atual); }
    else atual.ate=Number(di2.toFixed(1));
  }
  var pf=a.passo({t:"Faixas de cinta da bitola",
    f:"Ø a cada 10 mm, do topo (0) à base (comprimento): Ø = topo + distância × "+num(con,2)+"\nA cinta muda quando o Ø passa de uma dezena + 5 mm",
    v:"Ø no topo = "+num(topo,0)+" + 0 × "+num(con,2)+" = "+num(topo,1)+" mm\n"+
      "Ø na base = "+num(topo,0)+" + "+num(alt*1000,0)+" × "+num(con,2)+" = "+num(topo+alt*1000*con,1)+" mm\n"+
      faixas.map(function(f){ return "Ø "+num(f.de,1)+" a "+num(f.ate,1)+" → cinta "+f.cinta; }).join("\n"),
    r:faixas.length+" faixa"+(faixas.length===1?"":"s")});
  a.confere(pf,"Faixas da bitola",JSON.stringify(faixas),JSON.stringify(r.faixas||[]));
  return {seletor:seletor};
}

/* TAGs de um poste, montadas de novo a partir do esforço e da lista. */
function audTags(a,o,aud){
  if(!(o.trechos||[]).length) return {aviso:"Nenhum vão lançado."};
  var L=calcularLista(o), T=calcularTags(o,L), cfg=T.cfg;
  var alvo=String(aud.alvo||"__quadro");
  if(alvo!=="__quadro"&&!T.linhas.some(function(x){ return x.id===alvo; })) alvo="__quadro";
  aud.alvo=alvo;
  var seletor=audSelect("Ver","alvo",[["__quadro","Quadro de interligação"]].concat(T.linhas.map(function(x){ return [x.id,"Poste "+x.id+(x.trafo?" · "+x.trafo.split(";")[0]:"")]; })),alvo);
  if(alvo==="__quadro"){
    a.sec("Quadro de interligação","Colunas P e Q da aba TAGs PROJETO.");
    T.quadros.forEach(function(q){
      var tr=T.trafos.filter(function(t){ return t.interligacao===q.n; });
      var c1=tr.reduce(function(s,t){ return s+(Number(t.tot.consT1)||0); },0), c2=tr.reduce(function(s,t){ return s+(Number(t.tot.consT2)||0); },0);
      var kva=tr.reduce(function(s,t){ return s+t.pot; },0);
      var p=a.passo({t:"Interligação "+q.n,f:"Consumidores = soma dos consumidores dos circuitos dos transformadores com esse nº · carga = soma das potências",
        v:tr.map(function(t){ return "TR-"+t.n+": "+(t.tot.consT1||0)+" tipo 1, "+(t.tot.consT2||0)+" tipo 2, "+num(t.pot,1)+" kVA"; }).join("\n"),
        r:c1+" + "+c2+" consumidores · "+num(kva,1)+" kVA"});
      a.confere(p,"Interligação "+q.n+" · consumidores tipo 1",c1,q.cons1);
      a.confere(p,"Interligação "+q.n+" · consumidores tipo 2",c2,q.cons2);
      a.confere(p,"Interligação "+q.n+" · carga instalada",kva,q.carga);
    });
    return {seletor:seletor};
  }
  var i=0; T.linhas.forEach(function(x,k){ if(x.id===alvo) i=k; });
  var x=T.linhas[i], P=L.postes[i], r=P.r, eq=String(P.equipamento||""), mi=municipioInfo(o.municipio);
  a.sec("TAGs do poste "+x.id,"Colunas ER a EY do esforço mecânico.");
  // Poste.
  var Y=String(r.estruturaSec||""), cl=mi?Number(mi.classe15_25):null, suf=cl===15?"-1":(cl===25?"-2":"");
  var tp=!r.altura?"":(!Y?"DIGITE A ESTRUTURA SECUNDÁRIA":
    (r.nome?r.nome+"; ":"")+(r.estruturaPrim?r.estruturaPrim+suf+(/BF$/.test(eq)?" [ELO "+(P.elo||"")+"K]":"")+"; ":"")+(/[012C]$/.test(Y)?Y.slice(0,-2):Y)+"; "+(P.eng?String(P.eng).slice(0,2):""));
  var p1=a.passo({t:"TAG do poste",f:"poste; estrutura primária + classe ("+(suf||"sem sufixo")+")"+"; estrutura secundária (sem os 2 últimos caracteres se termina em 0, 1, 2 ou C); 2 primeiras letras do engastamento",
    v:"Poste "+(r.nome||"—")+" · primária "+(r.estruturaPrim||"—")+" · classe "+(cl||"—")+" kV · secundária "+(Y||"—")+" · engastamento "+(P.eng||"—"),r:tp||"(vazio)"});
  a.confere(p1,"TAG do poste",tp,x.poste);
  // Transformador.
  if(ehPotenciaTrafo(eq)){
    var t=null; T.trafos.forEach(function(z){ if(z.ponto===x.id) t=z; });
    var elo=eloDoTrafo(potenciaDoEquip(eq),mi?Number(mi.tensaoPrimNominal):null);
    var tt=(!t||!t.temQueda)?"FAZER CÁLCULO QT":(!elo?"":"TR-"+t.n+"; "+eq.replace(/^CE/,"")+"kVA; ELO "+elo+(cfg.carga?(t.tot.consT1?" [Cons.TP1="+numTag(t.tot.consT1)+"]":"")+
      (t.tot.consT2?" [Cons.TP2="+numTag(t.tot.consT2)+"]":"")+(t.tot.cargaEspecial?" [Carga Esp="+numTag(t.tot.cargaEspecial)+"kVA]":""):""));
    var p2=a.passo({t:"TAG do transformador",f:"TR-nº; potência kVA; ELO pela potência e tensão primária"+(cfg.carga?" + consumidores e carga especial do circuito":""),
      v:t?"TR-"+t.n+" · "+num(t.pot,1)+" kVA · tensão "+(mi?mi.tensaoPrimNominal:"—")+" kV · elo "+(elo||"sem elo")+" · circuito com "+(t.tot.consT1||0)+" consumidores tipo 1, "+(t.tot.consT2||0)+" tipo 2, carga especial "+num(t.tot.cargaEspecial||0,1)+" kVA":"Transformador sem cálculo de queda",r:tt||"(vazio)"});
    a.confere(p2,"TAG do transformador",tt,x.trafo);
  }
  // Esforço, queda e ligações.
  var V=Number(r.R)||0, em=V?"["+arredExcel(V,0)+"kgf]":"";
  var p3=a.passo({t:"Esforço mecânico",f:"[ARRED(resultante; 0) kgf], vazio se a resultante é zero",v:"Resultante "+num(V,4)+" daN",r:em||"(vazio)"});
  if(cfg.em==="separado") a.confere(p3,"TAG de esforço",em,x.em);
  var fins=T.fins.filter(function(f){ return f.poste===x.id; });
  a.passo({t:"Queda de tensão",f:"Queda acumulada no último trecho de cada ramo do circuito (colunas DO e DP da queda de tensão)",
    v:fins.length?fins.map(function(f){ return "TR-"+f.trafo+" trecho "+f.designacao+": "+numTag(f.qt)+"%"; }).join("\n"):"O poste não é fim de circuito",r:x.qt||(cfg.em==="junto"?"(na coluna do esforço)":"(vazio)")});
  var lg=P.ligacoes?"["+P.ligacoes+" lig.]":"";
  var p5=a.passo({t:"Ligações",f:"[consumidores tipo 1 + tipo 2 do ponto lig.]",v:(r.ponto.consT1||0)+" + "+(r.ponto.consT2||0),r:lg||"(vazio)"});
  if(cfg.em==="separado"&&x.numero&&(cfg.exibir==="E.M. LIG."||cfg.exibir==="E.M. Q.T. LIG.")) a.confere(p5,"TAG de ligações",lg,x.lig);
  a.passo({t:"IP e faseamento",f:cfg.ip==="junto"?"luminária + fase, em ciclo ab → ac → bc pela linha de cima":"luminária; fase em ciclo ab → bc → ac pela linha de cima, recomeça em ab depois de poste sem luminária",
    v:"Luminária "+(P.lum||"—")+" · linha de cima: "+(i>0?(T.linhas[i-1].ip||"—")+" / "+(T.linhas[i-1].fase||"—"):"primeira linha"),r:(x.ip||"—")+" / "+(x.fase||"—")});
  return {seletor:seletor};
}
var AUD_MONTA={folha:audFolha,topologia:audDemanda,queda:audQueda,esforco:audEsforco,cintasobra:audCintas,cintas:audCintasCadastro,lista:audLista,custos:audCustos,tags:audTags};

function viewAuditoria(){
  var aud=S.aud, o=S.rascunho, a=novaAuditoria(), sel="", aviso=null;
  try{
    var monta=AUD_MONTA[aud.aba];
    if(!monta) aviso="Esta tela não tem conta para auditar.";
    else if(aud.aba!=="cintas"&&!o) aviso="Obra não encontrada.";
    else { var res=monta(a,o,aud)||{}; sel=res.seletor||""; aviso=res.aviso||null; }
  }catch(e){ aviso="Não foi possível montar a auditoria: "+e.message; }
  var ok=!a.difs.length;
  var rodape=(!aviso&&a.conferidos)?'<div class="aud-conf '+(ok?"ok":"bad")+'">'+
    (ok?"✓ Conferência automática: os "+a.conferidos+" valores refeitos nesta auditoria são iguais aos da tela."
       :"Conferência automática: "+a.difs.length+" de "+a.conferidos+" valores refeitos não batem com a tela. Veja os passos marcados.")+"</div>":"";
  var obra=(aud.aba!=="cintas"&&o&&o.empreendimento)?o.empreendimento+" · ":"";
  return '<div class="modal-bg aud-bg" id="audBg"><div class="modal aud" role="dialog" aria-modal="true" aria-labelledby="audTit">'+
    '<div class="modal-h"><div><h3 id="audTit">Auditoria de cálculo · '+esc(AUD_TITULO[aud.aba]||"")+"</h3>"+
    '<p class="aud-sub">'+esc(obra)+"Gerada em "+esc(fmtDT(new Date().toISOString()))+"</p></div>"+
    '<div class="aud-acoes"><button class="btn ghost sm" id="audImprimir">Imprimir</button>'+
    '<button class="btn ghost sm" id="audFechar">Fechar</button></div></div>'+
    (sel?'<div class="aud-sel">'+sel+"</div>":"")+
    '<div class="modal-b">'+(aviso?'<div class="empty" style="padding:28px"><p>'+esc(aviso)+"</p></div>":
      '<p class="note aud-intro">Cada passo mostra a fórmula, a conta com os números desta obra, linha a linha, o resultado e a fonte. '+
      "Os números aparecem arredondados para leitura; a conta usa o valor completo.</p>"+audCorpo(a))+"</div>"+
    (rodape?'<div class="modal-f">'+rodape+"</div>":"")+"</div></div>";
}

/* A auditoria fica fora do #app: redesenhar a tela por baixo não a fecha nem
   a apaga, e ela só é refeita quando muda o que está sendo auditado. */
function abrirAuditoria(aba,alvo,sub){
  S.aud={aba:aba,alvo:audVazio(alvo)?null:String(alvo),sub:audVazio(sub)?null:String(sub)};
  desenharAuditoria();
}
function fecharAuditoria(){ S.aud=null; desenharAuditoria(); }
function desenharAuditoria(){
  var velho=document.getElementById("audBg");
  if(!S.aud){ if(velho) velho.remove(); document.body.classList.remove("com-aud"); return; }
  var novo=el(viewAuditoria());
  if(velho) velho.parentNode.replaceChild(novo,velho); else document.body.appendChild(novo);
  document.body.classList.add("com-aud");
  novo.querySelector("#audFechar").addEventListener("click",fecharAuditoria);
  novo.querySelector("#audImprimir").addEventListener("click",function(){ window.print(); });
  var desceuNoFundo=false;
  novo.addEventListener("mousedown",function(e){ desceuNoFundo=(e.target===novo); });
  novo.addEventListener("click",function(e){ if(e.target===novo&&desceuNoFundo) fecharAuditoria(); });
  novo.querySelectorAll("[data-aud]").forEach(function(c){
    c.addEventListener("change",function(){
      var k=c.getAttribute("data-aud");
      S.aud[k]=c.value;
      if(k==="alvo"&&S.aud.aba==="queda") S.aud.sub=null;
      desenharAuditoria();
    });
  });
  if(!velho){ var f=novo.querySelector("#audFechar"); if(f) f.focus(); }
}

/* ==========================================================================
   CADASTROS E TABELAS
   ========================================================================== */
var TAB={
 concessionarias:{cat:"concessionarias",t:"Concessionárias",
   d:"As constantes A e B pertencem à concessionária. Alterar aqui vale na hora para todos os municípios dela.",
   cols:[["nome","Concessionária"],["constA","Constante A",function(v){return num(v,4);},1],
         ["constB","Constante B",function(v){return num(v,4);},1],
         ["ufs","UF",function(v){return (v||[]).join(", ");}],
         ["municipios","Municípios",function(v,r){ return num(contarMunicipios(r.nome)); },1],
         ["classesTensao","Classes de tensão",function(v){return (v||[]).join(" / ")+" kV";}],
         ["gedVigente","GED vigente"],
         ["perfil","Cálculo",function(v){ return v==="Elektro"?'<span class="pill">Elektro</span>':"CPFL"; }],
         ["absorveu","Absorveu",function(v){ return (v&&v.length)?v.map(function(x){ return '<span class="pill" style="margin-right:3px">'+esc(x)+"</span>"; }).join(""):"—"; }]],
   busca:["nome","grupo"],perm:"cad",
   novo:{nome:"",grupo:"CPFL Energia",perfil:"CPFL",constA:null,constB:null,ufs:[],classesTensao:[],gedVigente:"",absorveu:[],ativo:true},
   form:[["nome","Concessionária"],["grupo","Grupo"],["constA","Constante A","number"],["constB","Constante B","number"],["gedVigente","GED vigente"]],
   formExtra:function(b){
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c3"><label>Cálculo da queda de tensão</label><select data-perfil>'+
       [["CPFL","Grupo CPFL (constantes A e B, Anexo 1)"],["Elektro","Elektro (DIS-NOR-012, Tabelas 17, 19 e 26)"]].map(function(x){
         return '<option value="'+x[0]+'"'+((b.perfil||"CPFL")===x[0]?" selected":"")+">"+x[1]+"</option>"; }).join("")+"</select>"+
       '<div class="drv">Na Elektro as constantes A e B não são usadas.</div></div></div>'; },
   lerExtra:function(bg,rec){ var s2=bg.querySelector("[data-perfil]"); rec.perfil=s2?s2.value:"CPFL"; }},
 anexo1:{cat:"anexo1",t:"Anexo 1 — previsão de consumo",perm:"norm",busca:["tipo","classe"],
   cols:[["tipo","Tipo de empreendimento"]],
   novo:{tipo:"",classe:"",faixa:null,consumo:{}},
   form:[["tipo","Tipo de empreendimento"],["classe","Classe"]],
   formExtra:function(b){ var c=b.consumo||{};
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c3"><label>Faixa de lote</label><select data-anx="faixa">'+
       [["","Não se aplica"],["ate500","Até 500 m²"],["acima500","Acima de 500 m²"]].map(function(x){
         return '<option value="'+x[0]+'"'+((b.faixa||"")===x[0]?" selected":"")+">"+x[1]+"</option>"; }).join("")+"</select>"+
       '<div class="drv">Usada para conferir o tamanho médio dos lotes na folha de dados.</div></div>'+
       anexo1Ligacoes().map(function(l){ var v=c[l.codigo];
         return '<div class="fld c2"><label>'+esc(l.nome)+' (kWh)</label><input type="number" step="any" min="0" data-anxc="'+esc(l.codigo)+
           '" value="'+(v===null||v===undefined?"":v)+'"></div>'; }).join("")+"</div>"+
       '<p class="note" style="margin-top:10px">Deixe em branco a ligação que o Anexo 1 não prevê para este tipo. '+
       "A mudança vale na hora para o cálculo de todas as obras que usam este tipo. Trocar o nome deixa essas obras com o campo para escolher de novo na folha de dados.</p>"; },
   lerExtra:function(bg,rec){
     var f=bg.querySelector("[data-anx]"); rec.faixa=f&&f.value?f.value:null;
     var c={}; bg.querySelectorAll("[data-anxc]").forEach(function(i){ if(i.value!=="") c[i.getAttribute("data-anxc")]=Number(i.value); });
     rec.consumo=c; }},
 municipios:{cat:"municipios",t:"Municípios e constantes",
   d:"Tensões e concessionária por município. As constantes A e B vêm da concessionária e são editadas lá.",
   cols:[["municipio","Município"],["uf","UF"],["concessionaria","Concessionária"],
         ["constA","Constante A",function(v,r){ return '<span class="derivado">'+num(constantesDe(r).constA,4)+"</span>"; },1],
         ["constB","Constante B",function(v,r){ return '<span class="derivado">'+num(constantesDe(r).constB,4)+"</span>"; },1],
         ["tensaoPrimNominal","Tensão prim. (kV)",function(v){return num(v,1);},1],
         ["classe15_25","Classe (kV)",function(v){return num(v,0);},1],
         ["tensaoSecFF","Tensão sec. (V)",function(v,r){return num(v,0)+" / "+num(r.tensaoSecFN,0);},1],
         ["concessionariaAnterior","Era",function(v){ return v?'<span class="pill">'+esc(v)+"</span>":"—"; }]],
   busca:["municipio","uf","concessionaria"],perm:"cad",
   novo:{municipio:"",uf:"",concessionaria:"",tensaoPrimNominal:null,classe15_25:null,tensaoSecFF:null,tensaoSecFN:null},
   form:[["municipio","Município"],["uf","UF"],["concessionaria","Concessionária"],
         ["tensaoPrimNominal","Tensão primária nominal (kV)","number"],
         ["classe15_25","Classe de tensão (kV)","number"],["tensaoSecFF","Tensão secundária fase-fase (V)","number"],
         ["tensaoSecFN","Tensão secundária fase-neutro (V)","number"]]},
 materiais:{cat:"materiais",t:"Materiais",d:"Cadastro próprio, independente dos projetos. O preço unitário entra com a tabela vigente.",
   cols:[["codigo","Código",function(v){ return v?'<span class="mono">'+esc(v)+"</span>":'<span class="pill">sem código</span>'; }],
         ["descricao","Descrição"],["grupo","Classe"],["unidade","Un."],["fabricante","Fabricante"],["fornecedor","Fornecedor"],
         ["ged","GED"],["codigoElektro","Código Elektro",function(v){ return v?'<span class="mono">'+esc(v)+"</span>":"—"; }],["precoUnitario","Preço unitário",function(v){ return v===null||v===undefined?'<span class="pill">pendente</span>':num(v,2); },1],
         ["descricao","Pagamento",function(v,r){ var c=categoriaMaterial(v); return '<span style="font-size:12px">'+esc(c)+(r.categoria?"":' <span class="pill" title="Pela descrição; escolha no Editar para fixar">regra</span>')+"</span>"; }]],
   busca:["codigo","descricao","grupo","fabricante","fornecedor","ged","codigoElektro"],perm:"cad",
   novo:{codigo:"",descricao:"",grupo:"DIVERSOS",unidade:"pç",fabricante:"",fornecedor:"",ged:"",precoUnitario:null},
   clonar:true,
   nota:"O código é opcional. Ao mudar a descrição de um material, as composições, as linhas da lista e os preços de referência que usam o nome antigo passam para o novo.",
   obrigatorio:"descricao",
   validar:function(rec,idx,lista){ var d=String(rec.descricao||"").trim(); if(lista.some(function(x,i){ return i!==idx&&String(x.descricao||"").trim()===d; })) return "Já existe um material com essa descrição"; return null; },
   form:[["codigo","Código (até 12 caracteres)","text",12],["descricao","Descrição"],["grupo","Classe"],
         ["unidade","Unidade"],["fabricante","Fabricante"],["fornecedor","Fornecedor"],["ged","GED"],
         ["precoUnitario","Preço unitário (R$)","number"],["codigoElektro","Código Elektro (lista das obras Elektro)"]],
   formExtra:function(b){
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c3"><label>Grupo no cronograma de pagamentos</label><select data-mat-cat><option value="">Pela descrição ('+esc(categoriaPorRegra(b.descricao))+")</option>"+
       CATEGORIAS_CRONO.map(function(c){ return "<option"+(b.categoria===c?" selected":"")+">"+esc(c)+"</option>"; }).join("")+"</select></div></div>"; },
   lerExtra:function(bg,rec){ var v=bg.querySelector("[data-mat-cat]").value; if(v) rec.categoria=v; else delete rec.categoria; },
   aposAlterar:renomearMaterial},
 servicos:{cat:"servicos",t:"Serviços",d:"Serviços com código, descrição, unidade e preço unitário.",
   cols:[["codigo","Código"],["descricao","Descrição"],["unidade","Un."],["classe","Classe"],
         ["precoUnitario","Preço unitário",function(v){ return v===null||v===undefined?'<span class="pill">pendente</span>':num(v,2); },1]],
   busca:["codigo","descricao","classe"],perm:"cad",novo:{codigo:"",descricao:"",unidade:"vb",classe:"",precoUnitario:null},
   form:[["codigo","Código"],["descricao","Descrição"],["unidade","Unidade"],["classe","Classe"],["precoUnitario","Preço unitário (R$)","number"]]},
 precos_referencia:{cat:"precos_referencia",t:"Preços, fabricantes e fornecedores",
   d:"Por material, as colunas Z, G e I da lista de materiais da planilha: preço de referência (aparece ao lado da cotação para comparar e não entra no total), fabricante (sai na planilha de custos do Anexo 2) e fornecedor (sai no cronograma físico-financeiro).",
   cols:[["material","Material"],["preco","Preço (R$)",function(v){ return v===null||v===undefined||v===""?"—":num(v,4); },1],["fabricante","Fabricante"],["fornecedor","Fornecedor"]],
   busca:["material","fabricante","fornecedor"],perm:"cad",novo:{material:"",preco:null,fabricante:"",fornecedor:""},
   form:[["material","Material (como no cadastro de materiais)"],["preco","Preço de referência (R$)","number"],["fabricante","Fabricante"],["fornecedor","Fornecedor"]],
   validar:function(rec,idx,lista){
     var cad=items("materiais").some(function(m){ return m.descricao===rec.material; });
     if(!cad) return "Material fora do cadastro de materiais";
     if(lista.some(function(x,i){ return i!==idx&&x.material===rec.material; })) return "Este material já está na lista";
     return null; }},
 fornecedores:{cat:"fornecedores",t:"Fornecedores",d:"Fornecedores usados na cotação de materiais.",
   cols:[["nome","Fornecedor"],["tipo","Tipo"]],busca:["nome","tipo"],perm:"cad",
   novo:{nome:"",tipo:"Distribuidor",ativo:true},form:[["nome","Fornecedor"],["tipo","Tipo"]]},
 fabricantes:{cat:"fabricantes",t:"Fabricantes",d:"Fabricantes homologados pela concessionária.",
   cols:[["nome","Fabricante"],["homologado","Homologado",function(v){ return v?'<span class="chip ok">sim</span>':'<span class="chip">não</span>'; }]],
   busca:["nome"],perm:"cad",novo:{nome:"",homologado:true},form:[["nome","Fabricante"]]},
 unidades:{cat:"unidades",t:"Unidades de medida",d:"Unidades usadas nos cadastros de materiais e serviços.",
   cols:[["sigla","Sigla"],["descricao","Descrição"],["grandeza","Grandeza"]],busca:["sigla","descricao"],perm:"cad",
   novo:{sigla:"",descricao:"",grandeza:""},form:[["sigla","Sigla"],["descricao","Descrição"],["grandeza","Grandeza"]]},
 ged:{cat:"ged",t:"GED aplicável ao projeto",d:"Documentos da concessionária que regem o projeto, com data de revisão editável.",
   cols:[["ged","GED"],["descricao","Descrição"],["data","Revisão",function(v){ return v?v.split("-").reverse().join("/"):"—"; }],
         ["pgs","Págs.",null,1],["categoria","Categoria"]],
   busca:["ged","descricao","categoria"],perm:"norm",novo:{ged:"",descricao:"",data:"",pgs:null,categoria:"OPERAC."},
   form:[["ged","GED"],["descricao","Descrição"],["data","Data de revisão","date"],["pgs","Páginas","number"],["categoria","Categoria"]]},
 normas:{cat:"normas",t:"Normas técnicas",d:"Normas técnicas aplicáveis ao projeto.",
   cols:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]],busca:["numero","descricao"],perm:"norm",
   novo:{tipo:"GED",numero:"",descricao:""},form:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]]},
 padroes:{cat:"padroes",t:"Padrões de instalação",d:"Padrões de montagem das estruturas.",
   cols:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]],busca:["numero","descricao"],perm:"norm",
   novo:{tipo:"GED",numero:"",descricao:""},form:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]]},
 especificacoes:{cat:"especificacoes",t:"Especificações técnicas",d:"Especificações dos materiais aplicados no projeto.",
   cols:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]],busca:["numero","descricao"],perm:"norm",
   novo:{tipo:"GED",numero:"",descricao:""},form:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]]},
 aprovados:{cat:"fornecedores_aprovados",t:"Fornecedores aprovados",d:"Documentos que definem fabricantes e fornecedores homologados.",
   cols:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]],busca:["numero","descricao"],perm:"norm",
   novo:{tipo:"GED",numero:"",descricao:""},form:[["tipo","Tipo"],["numero","Número"],["descricao","Descrição"]]},
 cintas:{cat:"cintas",t:"Diâmetro de poste e cintas",d:"Parâmetros de cada bitola de poste. O diâmetro em cada ponto é o do topo mais a distância do topo × 0,02, como na tabela da planilha; as faixas de cinta são recalculadas a cada gravação.",
   cols:[["bitola","Bitola"],["altura","Altura (m)",function(v){return num(v,1);},1],["carga","Carga (daN)",null,1],
         ["diamTopo","Ø topo (mm)",function(v){return num(v,0);},1],["diamBase","Ø base (mm)",function(v){return num(v,0);},1],
         ["conicidade","Conicidade (mm/mm)",function(v){return num(v,5);},1],

         ["distancias","Pontos de fixação (D1 a D10)",function(v,r){
            var ps=pontosDe(r), tem=ps.filter(function(p){ return p.d!==null; }).length;
            if(!tem) return '<span class="pill">nenhum definido</span>';
            return '<div class="pontos">'+ps.filter(function(p){ return p.d!==null; }).map(function(p){
              return '<span class="ponto'+(p.fora?" fora":"")+'" title="'+(p.fora?"Além do comprimento do poste":"Ø "+num(p.diametro,1)+" mm")+'">'+
                '<b>D'+p.n+"</b>"+num(p.d,0)+' <i>Ø'+p.cinta+"</i></span>"; }).join("")+"</div>"; }]],
   busca:["bitola","carga"],perm:"norm",derivar:recalcularBitola,
   novo:{bitola:"",altura:9,carga:"",diamTopo:null,diamBase:null,distancias:[10,null,null,null,null,null,null,null,null,null]},
   form:[["bitola","Bitola (ex.: 9/300)"],["altura","Altura (m)","number"],["carga","Carga nominal (daN)"],
         ["diamTopo","Diâmetro do topo (mm)","number"],["diamBase","Diâmetro da base (mm)","number"]],
   formExtra:formPontos, lerExtra:lerPontos},

 /* ---------- usados no cálculo elétrico (entrega 2.1) ---------- */
 cabos_qt:{cat:"cabos_qt",t:"Cabos — queda de tensão",
   d:"Coeficiente de queda de tensão por bitola, da GED 3667 Tab. 4.1, e amperagem máxima. O cálculo escolhe a coluna pela tensão da rede e pelo fator de potência.",
   cols:[["bitola","Bitola",function(v,r){ return '<span class="mono">'+esc(v)+"</span> "+esc(r.unidade||""); }],
         ["amperagem","Amperagem (A)",function(v){ return v===null||v===undefined?"—":num(v,0); },1],
         ["coef","220 V · fp 1",function(v){ return v&&v["220_1"]!==null&&v["220_1"]!==undefined?num(v["220_1"],4):"—"; },1],
         ["coef","220 V · fp 0,92",function(v){ return v&&v["220_092"]!==null&&v["220_092"]!==undefined?num(v["220_092"],4):"—"; },1],
         ["coef","380 V · fp 1",function(v){ return v&&v["380_1"]!==null&&v["380_1"]!==undefined?num(v["380_1"],4):"—"; },1],
         ["coef","380 V · fp 0,92",function(v){ return v&&v["380_092"]!==null&&v["380_092"]!==undefined?num(v["380_092"],4):"—"; },1]],
   busca:["bitola","unidade"],perm:"norm",
   novo:{bitola:"",unidade:"mm²",amperagem:null,coef:{"220_1":null,"220_092":null,"380_1":null,"380_092":null}},
   form:[["bitola","Bitola"],["unidade","Unidade"],["amperagem","Amperagem máxima (A)","number"]],
   formExtra:function(b){ var c=b.coef||{};
     return '<div class="fgrid" style="margin-top:10px">'+[["220_1","220 V · fp 1"],["220_092","220 V · fp 0,92"],["380_1","380 V · fp 1"],["380_092","380 V · fp 0,92"]]
       .map(function(x){ var v=c[x[0]]; return '<div class="fld c3"><label>Coeficiente '+x[1]+'</label><input type="number" step="any" data-coef="'+x[0]+
         '" value="'+(v===null||v===undefined?"":v)+'"></div>'; }).join("")+"</div>"; },
   lerExtra:function(bg,rec){ var c=Object.assign({},rec.coef||{});
     bg.querySelectorAll("[data-coef]").forEach(function(i){ c[i.getAttribute("data-coef")]=i.value===""?null:Number(i.value); }); rec.coef=c; }},
 trafos:{cat:"trafos",t:"Transformadores",
   d:"Potências nominais e carregamento máximo por tipo de empreendimento. O fator de carregamento também pode ser definido por obra, nos parâmetros da folha de dados.",
   cols:[["nominal","Potência nominal (kVA)",function(v){ return num(v,1); },1],
         ["maxNucleo","Máximo núcleo habitacional (kVA)",function(v){ return v===null||v===undefined?"—":num(v,3); },1],
         ["maxLoteamento","Máximo loteamento (kVA)",function(v){ return v===null||v===undefined?"—":num(v,3); },1]],
   busca:["nominal"],perm:"norm",novo:{nominal:null,maxNucleo:null,maxLoteamento:null},
   form:[["nominal","Potência nominal (kVA)","number"],["maxNucleo","Máximo núcleo habitacional (kVA)","number"],["maxLoteamento","Máximo loteamento (kVA)","number"]]},
 luminarias:{cat:"luminarias",t:"Luminárias",d:"Modelos de luminária e consumo em kVA, usados na carga de iluminação pública.",
   cols:[["modelo","Modelo",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],["consumo","Consumo (kVA)",function(v){ return num(v,3); },1],
         ["tipo","Tipo"],["braco","Braço"]],
   busca:["modelo","tipo"],perm:"norm",novo:{modelo:"",consumo:null,tipo:"",braco:""},
   form:[["modelo","Modelo"],["consumo","Consumo (kVA)","number"],["tipo","Tipo"],["braco","Braço"]]},
 empreendimentos:{cat:"empreendimentos",t:"Tipos de empreendimento",d:"Fator de potência e fator de carregamento do transformador por tipo de empreendimento.",
   cols:[["tipo","Tipo"],["fatorPotencia","Fator de potência",function(v){ return num(v,2); },1],
         ["kvatAdmissivel","Carregamento (× KVAN)",function(v){ return v===null||v===undefined?"—":num(v,3); },1]],
   busca:["tipo"],perm:"norm",novo:{tipo:"",fatorPotencia:1,kvatAdmissivel:null},
   form:[["tipo","Tipo de empreendimento"],["fatorPotencia","Fator de potência","number"],["kvatAdmissivel","Fator de carregamento (KVAT ÷ KVAN)","number"]]},
 est_sec:{cat:"estruturas",campo:"secundarias",t:"Estruturas secundárias por ângulo",
   d:"Tabela de consulta da aba TABELAS da planilha. Não entra no cálculo, nem na planilha: a estrutura secundária do esforço sai das tabelas Estrutura secundária, códigos e por deflexão.",
   nota:"Para mudar a estrutura secundária calculada, altere a tabela Estrutura secundária, por deflexão, ou escolha a estrutura no poste, na grade Postes do esforço mecânico.",
   validar:function(rec){ return Number(rec.de)>Number(rec.ate)?"O ângulo inicial não pode ser maior que o final":null; },
   cols:[["de","De (°)",null,1],["ate","Até (°)",null,1],["estrutura","Estrutura",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],
         ["inferida","Origem",function(v){ return v?'<span class="chip warn">inferida, a confirmar</span>':"planilha"; }]],
   busca:["estrutura"],perm:"norm",novo:{de:null,ate:null,estrutura:"",inferida:false},
   form:[["estrutura","Estrutura"],["de","Ângulo inicial (°)","number"],["ate","Ângulo final (°)","number"]]},
 est_prim:{cat:"estruturas",campo:"primarias",t:"Estruturas primárias por ângulo",
   d:"Tabela de consulta da aba TABELAS da planilha. Não entra no cálculo: no esforço mecânico a estrutura primária sai da tabela Estruturas da rede compacta, que considera também o equipamento e o número de vãos primários.",
   validar:function(rec){ return Number(rec.de)>Number(rec.ate)?"O ângulo inicial não pode ser maior que o final":null; },
   cols:[["de","De (°)",null,1],["ate","Até (°)",null,1],["estrutura","Estrutura",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }]],
   busca:["estrutura"],perm:"norm",novo:{de:null,ate:null,estrutura:""},
   form:[["estrutura","Estrutura"],["de","Ângulo inicial (°)","number"],["ate","Ângulo final (°)","number"]]},

 /* ---------- usados no esforço mecânico (entrega 2.2) ---------- */
 tracao:{cat:"tracao",t:"Tração de cabos — GED 3648",
   d:"Tração de projeto em kgf por cabo, UF, classe de tensão primária e vão básico. É a força que cada cabo aplica ao poste.",
   cols:[["tag","Tag",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],["bitola","Bitola"],
         ["tipo","Tipo",function(v){ return esc(String(v||"").replace(/^\d-/,"")); }],["uf","UF"],
         ["kv","Classe (kV)",null,1],["vao","Vão básico (m)",null,1],["tracao","Tração (kgf)",function(v){ return num(v,0); },1]],
   busca:["tag","bitola","tipo","uf"],perm:"norm",novo:{tag:"",bitola:"",tipo:"",uf:"SP",kv:15,vao:35,tracao:null},
   form:[["tag","Tag do cabo"],["bitola","Bitola"],["tipo","Tipo"],["uf","UF"],["kv","Classe de tensão (kV)","number"],
         ["vao","Vão básico (m)","number"],["tracao","Tração de projeto (kgf)","number"]]},
 postes_cap:{cat:"postes",campo:"capacidades",t:"Postes — capacidade útil",
   d:"O poste escolhido é o de menor capacidade nominal cuja capacidade útil (nominal × tolerância) comporta a resultante. A planilha tem uma segunda tabela com 0,85 para 600 daN; o cálculo dela usa esta, com 0,91.",
   cols:[["nominal","Capacidade nominal (daN)",null,1],["tolerancia","Tolerância",function(v){ return num(v,2); },1],
         ["util","Capacidade útil (kgf)",function(v,r){ return '<span class="derivado">'+num(Number(r.nominal)*Number(r.tolerancia),0)+"</span>"; },1]],
   busca:["nominal"],perm:"norm",novo:{nominal:null,tolerancia:1},
   form:[["nominal","Capacidade nominal (daN)","number"],["tolerancia","Tolerância (0 a 1)","number"]]},
 postes_geo:{cat:"postes",campo:"geometria",t:"Postes — geometria",
   d:"Engastamento, altura livre e altura dos cabos por altura de poste. A força de cada cabo é reduzida ao topo pela razão entre a altura dele e a altura livre.",
   cols:[["altura","Altura (m)",function(v){ return fmtAltura(v); },1],["engastamento","Engastamento (m)",function(v){ return num(v,2); },1],
         ["livre","Altura livre (m)",function(v){ return num(v,2); },1],["primario","Primário (m)",function(v){ return v?num(v,2):"—"; },1],
         ["secundario","Secundário (m)",function(v){ return num(v,2); },1],["estai","Estai (m)",function(v){ return num(v,2); },1]],
   busca:["altura"],perm:"norm",novo:{altura:null,engastamento:null,livre:null,primario:null,secundario:null,estai:null},
   form:[["altura","Altura do poste (m)","number"],["engastamento","Engastamento (m)","number"],["livre","Altura livre (m)","number"],
         ["primario","Altura do primário (m)","number"],["secundario","Altura do secundário (m)","number"],["estai","Altura do estai (m)","number"]]},
 postes_disp:{cat:"postes",campo:"disponiveis",t:"Postes — alturas disponíveis",
   d:"Capacidades nominais que existem em cada altura. O sistema avisa quando a conta pede um poste que não está nesta lista.",
   cols:[["altura","Altura (m)",function(v){ return fmtAltura(v); },1],
         ["nominais","Capacidades (daN)",function(v){ return (v||[]).map(function(n){ return '<span class="pill" style="margin-right:3px">'+n+"</span>"; }).join(""); }]],
   busca:["altura"],perm:"norm",novo:{altura:null,nominais:[]},
   form:[["altura","Altura do poste (m)","number"]],
   formExtra:function(b){ return '<div class="fgrid" style="margin-top:10px"><div class="fld c6"><label>Capacidades nominais (daN), separadas por vírgula</label>'+
     '<input type="text" data-nominais value="'+esc((b.nominais||[]).join(", "))+'"></div></div>'; },
   lerExtra:function(bg,rec){ var i=bg.querySelector("[data-nominais]");
     rec.nominais=String(i.value||"").split(/[,;\s]+/).filter(Boolean).map(Number).filter(function(n){ return !isNaN(n); }); }},
 estruturas_rc:{cat:"estruturas_rc",t:"Estruturas da rede compacta",
   d:"Escolhe a estrutura primária de cada poste da rede compacta pelo equipamento, pela alteração (coluna G do esforço), pelo número de vãos primários e pela deflexão (|ângulo − 180|). Dela vêm a altura do poste, quando a altura com primário é a padrão, a capacidade mínima do poste e, pela composição da estrutura, os materiais da lista.",
   nota:"A planilha repete cada linha para cada posição dos vãos primários no poste (PP--, P-P-, P--P), sempre com os mesmos valores. Aqui as repetidas aparecem numa linha só e a edição vale para todas. Mudar a capacidade mínima só muda o poste quando a resultante pede menos que o novo mínimo.",
   chave:function(x){ return [x.equipamento,x.variante||"X",x.primarios,String(x.faixa)].join("|"); },
   ignorar:function(x){ return !!x.igual; },
   manterNoIrmao:function(x){ return {posicoes:x.posicoes}; },
   cols:[["equipamento","Equipamento",function(v){ return v==="X"?"Sem equipamento":(/^\d/.test(String(v))?"Transformador "+esc(v)+" kVA":esc(v)); }],
         ["variante","Alteração",function(v){ return v&&v!=="X"?'<span class="mono">'+esc(v)+"</span>":"—"; }],
         ["primarios","Vãos prim.",null,1],["faixa","Deflexão",function(v){ return v==="FL"?"fim de linha":(v==="INT"?"interligação":"até "+esc(v)+"°"); }],
         ["estrutura","Estrutura CPFL",function(v){ return '<span class="mono">'+esc(v&&v.CPFL||"—")+"</span>"; }],
         ["descricao","Descrição"],["altura","Altura (m)",null,1],["capacidadeMin","Mínimo (daN)",null,1],
         ["posicoes","Posições dos vãos",function(v,r){ var cfg=TAB.estruturas_rc, l=listaTab(cfg);
           return '<span class="mono" style="font-size:11.5px">'+esc(irmaosTab(cfg,l,r).map(function(j){ return l[j].posicoes||"—"; }).join(" · "))+"</span>"; }]],
   busca:["equipamento","variante","descricao","faixa"],perm:"norm",
   novo:{equipamento:"X",variante:"X",posicoes:"",primarios:2,faixa:"0",igual:false,estrutura:{CPFL:""},descricao:"",altura:11,capacidadeMin:200},
   form:[["descricao","Descrição"],["equipamento","Equipamento (X, potência do trafo ou sigla: NBF, MBF, CFH…)"],["variante","Alteração (X quando não tem)"],["primarios","Vãos primários","number"],
         ["faixa","Deflexão (0, 6, 30, 60, 135 ou FL)"],["altura","Altura do poste (m)","number"],["capacidadeMin","Capacidade mínima (daN)","number"]],
   formExtra:function(b){ return '<div class="fgrid" style="margin-top:10px"><div class="fld c3"><label>Estrutura CPFL</label>'+
     '<input type="text" data-estcpfl value="'+esc((b.estrutura&&b.estrutura.CPFL)||"")+'"></div></div>'; },
   lerExtra:function(bg,rec){ rec.estrutura=Object.assign({},rec.estrutura||{},{CPFL:bg.querySelector("[data-estcpfl]").value}); }},

 /* ---------- usados nas cintas (entrega 2.3) ---------- */
 cintas_est:{cat:"cintas_estruturas",t:"Cintas por estrutura",
   d:"Posições de cinta, medidas do topo, para cada tipo de poste e estrutura montada nele. Estruturas de transformador trazem também o suporte.",
   cols:[["bitola","Poste",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],["tipo","Tipo"],
         ["estrutura","Estrutura",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],
         ["posicoes","Posições do topo (mm)",function(v){ return (v||[]).map(function(n){ return '<span class="pill" style="margin-right:3px">'+n+"</span>"; }).join(""); }],
         ["suportes","Suporte de trafo",function(v){ var k=Object.keys(v||{}); return k.length?k.map(function(d){ return v[d]+"× Ø"+d; }).join(", "):"—"; }]],
   busca:["bitola","estrutura","tipo"],perm:"norm",novo:{bitola:"",estrutura:"",tipo:"secundária",posicoes:[],suportes:{}},
   form:[["estrutura","Estrutura"],["bitola","Tipo de poste (ex.: 11/6)"],["tipo","Tipo (primária, secundária, estai ou braço de IP)"]],
   formExtra:function(b){ var sp=b.suportes||{};
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c6"><label>Posições das cintas, em mm do topo, separadas por vírgula</label>'+
       '<input type="text" data-posicoes value="'+esc((b.posicoes||[]).join(", "))+'"></div>'+
       '<div class="fld c6"><label>Suportes de trafo, como diâmetro:quantidade (ex.: 240:2)</label>'+
       '<input type="text" data-suportes value="'+esc(Object.keys(sp).map(function(d){ return d+":"+sp[d]; }).join(", "))+'"></div></div>'; },
   lerExtra:function(bg,rec){
     rec.posicoes=String(bg.querySelector("[data-posicoes]").value||"").split(/[,;\s]+/).filter(Boolean).map(Number).filter(function(n){ return n>0; });
     var sp={}; String(bg.querySelector("[data-suportes]").value||"").split(/[,;\s]+/).filter(Boolean).forEach(function(x){
       var m=x.split(":"); if(m.length===2&&Number(m[1])>0) sp[String(Number(m[0]))]=Number(m[1]); });
     rec.suportes=sp; }},
 elk_demanda:{cat:"elektro",campo:"demanda",t:"Elektro — demanda diversificada por unidade (Tab. 17)",
   d:"DIS-NOR-012, Tabela 17: demanda diversificada por unidade residencial, em kVA, pela quantidade de unidades e pelo tipo de consumidor. Vale a linha da menor quantidade que comporta as unidades do trecho ou do transformador.",
   cols:[["qtd","Até (unidades)",function(v){ return num(v,0); },1],["A","Tipo A (kVA)",function(v){ return num(v,2); },1],
         ["B","Tipo B (kVA)",function(v){ return num(v,2); },1],["C","Tipo C (kVA)",function(v){ return num(v,2); },1],
         ["D","Tipo D (kVA)",function(v){ return num(v,2); },1]],
   busca:["qtd"],perm:"norm",novo:{qtd:null,A:null,B:null,C:null,D:null},
   form:[["qtd","Até quantas unidades","number"],["A","Tipo A (kVA)","number"],["B","Tipo B (kVA)","number"],["C","Tipo C (kVA)","number"],["D","Tipo D (kVA)","number"]]},
 elk_trafos:{cat:"elektro",campo:"trafos",t:"Elektro — limite de potência do transformador (Tab. 19)",
   d:"DIS-NOR-012, Tabela 19: o transformador é o de menor potência cujo limite comporta o carregamento.",
   cols:[["potencia","Potência (kVA)",function(v){ return num(v,1); },1],["limite","Limite de potência (kVA)",function(v){ return num(v,1); },1]],
   busca:["potencia"],perm:"norm",novo:{potencia:null,limite:null},
   form:[["potencia","Potência do transformador (kVA)","number"],["limite","Limite de potência (kVA)","number"]]},
 elk_cabos:{cat:"elektro",campo:"cabos",t:"Elektro — condutores multiplexados de BT (Tab. 26)",
   d:"DIS-NOR-012, Tabela 26 (parcial): queda unitária do cabo em % por kVA × 100 m, usada na queda de tensão das obras da Elektro.",
   cols:[["bitola","Bitola (mm²)"],["formacao","Formação"],["coef","Queda unitária",function(v){ return num(v,4); },1]],
   busca:["bitola","formacao"],perm:"norm",novo:{bitola:"",formacao:"",coef:null},
   form:[["bitola","Bitola (mm²)"],["formacao","Formação"],["coef","Queda unitária (% por kVA × 100 m)","number"]]},
 /* ---------- padrão Elektro: listas do Proredis (homologação parte 03) ---------- */
 elektro_mat:{cat:"elektro_materiais",t:"Elektro — materiais",
   d:"Relação de materiais do padrão Elektro, do Proredis. Na obra Elektro, a lista de materiais sai com estes códigos e descrições.",
   nota:"O preço unitário daqui entra nos custos da obra Elektro; sem ele, vale o do material equivalente da planilha (o que tem este código no campo Código Elektro do cadastro de materiais).",
   cols:[["codigo","Código",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],["descricao","Descrição"],["unidade","Un."],["tipo","Tipo"],["grupo","Classe"],
         ["codigo","Equivale a",function(v){ var c=elkIndices().cpflDe[String(v)]; return c?'<span style="font-size:12px">'+esc(c)+"</span>":"—"; }],
         ["precoUnitario","Preço unitário",function(v){ return v===null||v===undefined?'<span class="pill">pendente</span>':num(v,2); },1]],
   busca:["codigo","descricao","tipo","grupo"],perm:"norm",obrigatorio:"codigo",clonar:true,
   novo:{codigo:"",descricao:"",unidade:"PC",tipo:"Outros",grupo:"DIVERSOS",precoUnitario:null},
   validar:function(rec,idx,lista){ var c=String(rec.codigo||"").trim(); if(lista.some(function(x,i){ return i!==idx&&String(x.codigo).trim()===c; })) return "Já existe um material com esse código";
     if(!String(rec.descricao||"").trim()) return "Preencha a descrição"; return null; },
   form:[["codigo","Código"],["descricao","Descrição"],["unidade","Unidade"],["tipo","Tipo"],["grupo","Classe (margem de cotação)"],["precoUnitario","Preço unitário (R$)","number"]]},
 elektro_est:{cat:"elektro_estruturas",t:"Elektro — estruturas (fichas dos componentes)",
   d:"Fichas dos componentes do padrão Elektro, do Proredis: materiais de cada estrutura, com a quantidade para poste circular, duplo T e de madeira.",
   nota:"A cinta de diâmetro adequado (código CINTA) não entra na lista: as cintas saem do cálculo de cintas por diâmetro. As fixações vêm do Proredis e ficam só para consulta.",
   cols:[["componente","Componente",function(v){ return '<span class="mono"><strong>'+esc(v)+"</strong></span>"; }],["descricao","Descrição"],["tipo","Rede"],
         ["materiais","Materiais (circular)",function(v){ var l=v||[], I=elkIndices(); if(!l.length) return '<span class="pill">nenhum</span>';
           return '<span style="font-size:12px">'+l.length+" materia"+(l.length===1?"l":"is")+": "+esc(l.slice(0,3).map(function(m){ var e=I.mapaM[String(m.codigo)]; return num(m.circular)+"× "+(e?e.descricao:m.codigo); }).join(" · "))+(l.length>3?" …":"")+"</span>"; }]],
   busca:["componente","descricao","tipo"],perm:"norm",clonar:true,
   novo:{componente:"",descricao:"",tipo:"Primária",classe:"",observacao:"",materiais:[],fixacoes:[]},
   form:[["componente","Componente (código da Elektro)"],["descricao","Descrição"],["tipo","Rede (Primária ou Secundária)"],["observacao","Observação"]],
   formExtra:function(b){
     return '<div style="margin-top:14px"><label style="font-size:12px;font-weight:600;color:var(--muted)">Materiais da ficha</label>'+
       '<div class="tbl-wrap" style="margin-top:6px;max-height:360px;overflow:auto"><table><thead><tr><th>Código Elektro</th><th>Descrição</th><th class="num" style="width:90px">Circular</th><th class="num" style="width:90px">Duplo T</th><th class="num" style="width:90px">Madeira</th><th style="width:60px"></th></tr></thead>'+
       '<tbody data-elk>'+(b.materiais||[]).map(linhaFichaElk).join("")+"</tbody></table></div>"+
       '<button class="btn ghost sm" type="button" data-eadd style="margin-top:8px">Incluir material</button>'+
       '<datalist id="dlElkMat">'+items("elektro_materiais").map(function(m){ return '<option value="'+esc(m.codigo)+'">'+esc(m.descricao)+"</option>"; }).join("")+"</datalist></div>"; },
   aoAbrir:function(bg){
     var tb=bg.querySelector("[data-elk]");
     bg.querySelector("[data-eadd]").addEventListener("click",function(){ tb.insertAdjacentHTML("beforeend",linhaFichaElk({codigo:"",circular:1,duploT:1,madeira:1}));
       var l=tb.querySelectorAll("[data-ec]"); if(l.length) l[l.length-1].focus(); });
     tb.addEventListener("click",function(e){ var b=e.target.closest("[data-erm]"); if(b) b.closest("tr").remove(); });
     tb.addEventListener("change",function(e){ var i=e.target.closest("[data-ec]"); if(!i) return; var m=elkIndices().mapaM[String(i.value).trim()];
       i.closest("tr").querySelector("[data-ed]").textContent=m?m.descricao+" ("+m.unidade+")":"fora do cadastro da Elektro"; }); },
   lerExtra:function(bg,rec){
     var l=[]; bg.querySelectorAll("[data-elk] tr").forEach(function(tr){
       var c=String(tr.querySelector("[data-ec]").value||"").trim(), q=function(k){ var v=Number(tr.querySelector("[data-eq="+k+"]").value); return v>0?v:0; };
       if(c) l.push({codigo:c,circular:q("circular"),duploT:q("duploT"),madeira:q("madeira")}); });
     rec.materiais=l; },
   validar:function(rec,idx,lista){
     var I=elkIndices(), fora=(rec.materiais||[]).filter(function(m){ return !I.mapaM[m.codigo]; }).map(function(m){ return m.codigo; });
     if(fora.length) return "Fora do cadastro de materiais da Elektro: "+fora.slice(0,3).join(", ")+(fora.length>3?"…":"");
     var vis={}, rep=(rec.materiais||[]).filter(function(m){ if(vis[m.codigo]) return true; vis[m.codigo]=1; return false; });
     if(rep.length) return "Material repetido na ficha: "+rep[0].codigo;
     if(lista.some(function(x,i){ return i!==idx&&String(x.componente)===String(rec.componente); })) return "Já existe o componente "+rec.componente;
     return null; }},
 elektro_eq:{cat:"elektro_equivalencias",t:"Elektro — equivalência de estruturas",
   d:"Para a obra Elektro: cada estrutura que o esforço mecânico escolhe (nome da planilha) e o componente da Elektro que entra no lugar dela na lista de materiais. No secundário, uma linha por bitola do cabo no poste.",
   nota:"Mais de um componente: separe com + (ex.: STBIT35 + FLBIT35); 2x na frente conta duas vezes. Bitola vazia vale para qualquer bitola. Estrutura sem linha aqui sai na lista com a composição da planilha, com os materiais trocados pelo código Elektro do cadastro de materiais. Marque Conferido nas linhas que o engenheiro confirmar.",
   cols:[["cpfl","Estrutura (planilha)",function(v){ return '<span class="mono"><strong>'+esc(v)+"</strong></span>"; }],["bitola","Bitola",function(v){ return v?esc(v):"qualquer"; }],
         ["elektro","Componente Elektro",function(v){ return '<span class="mono">'+esc(v||"—")+"</span>"; }],
         ["conferido","Situação",function(v){ return v?'<span class="chip ok">conferido</span>':'<span class="pill">a conferir</span>'; }],["nota","Nota"]],
   busca:["cpfl","elektro","bitola","nota"],perm:"norm",clonar:true,
   novo:{cpfl:"",bitola:"",elektro:"",conferido:false,nota:""},
   form:[["cpfl","Estrutura da planilha (como sai no esforço mecânico)"],["elektro","Componente(s) da Elektro"],["nota","Nota"]],
   formExtra:function(b){
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c2"><label>Bitola do cabo secundário no poste</label><select data-eqb><option value="">Qualquer (primária e demais)</option>'+
       BITOLAS_ELK.map(function(x){ return '<option value="'+x+'"'+(String(b.bitola||"")===x?" selected":"")+">"+(x==="misto"?"Misto (120 com 50 ou 70)":x+" mm²")+"</option>"; }).join("")+"</select></div>"+
       '<div class="fld c2"><label>Situação</label><select data-eqc><option value="">A conferir</option><option value="1"'+(b.conferido?" selected":"")+">Conferido</option></select></div></div>"; },
   lerExtra:function(bg,rec){ rec.bitola=bg.querySelector("[data-eqb]").value; rec.conferido=bg.querySelector("[data-eqc]").value==="1"; },
   validar:function(rec,idx,lista){
     var I=elkIndices(), fora=String(rec.elektro||"").split("+").map(function(p){ return p.trim().replace(/^\d+\s*x\s*/i,""); }).filter(function(p){ return p&&!I.mapaE[p]; });
     if(fora.length) return "Componente sem ficha nas estruturas da Elektro: "+fora.join(", ");
     if(lista.some(function(x,i){ return i!==idx&&String(x.cpfl)===String(rec.cpfl)&&String(x.bitola||"")===String(rec.bitola||""); })) return "Já existe a equivalência de "+rec.cpfl+(rec.bitola?" para "+rec.bitola:"");
     return null; }},
 est_sec_cod:{cat:"estruturas_sec",campo:"configuracoes",t:"Estrutura secundária — códigos",
   d:"Primeira etapa da estrutura secundária: os cabos secundários dos vãos 1 a 3 viram um código. I são bitolas iguais, D diferentes, N vão de neutro; o dígito é o final da tag do cabo.",
   cols:[["t1","Vão 1",function(v){ return v?'<span class="mono">'+esc(v)+"</span>":"—"; }],["t2","Vão 2",function(v){ return v?'<span class="mono">'+esc(v)+"</span>":"—"; }],
         ["t3","Vão 3",function(v){ return v?'<span class="mono">'+esc(v)+"</span>":"—"; }],["codigo","Código",function(v){ return '<span class="mono"><strong>'+esc(v)+"</strong></span>"; }]],
   chave:function(x){ return (x.t1||"")+(x.t2||"")+(x.t3||""); },
   busca:["t1","t2","t3","codigo"],perm:"norm",novo:{t1:"",t2:"",t3:"",t4:"",codigo:""},
   form:[["codigo","Código"],["t1","Cabo do vão 1"],["t2","Cabo do vão 2"],["t3","Cabo do vão 3"]]},
 est_sec_tab:{cat:"estruturas_sec",campo:"estruturas",t:"Estrutura secundária — por deflexão",
   d:"Segunda etapa: o código dos cabos e a faixa de deflexão (|ângulo 1–2 + ângulo 2–3 − 180|) dão a estrutura secundária.",
   cols:[["t1","Código",function(v,r){ return '<span class="mono">'+esc((r.alteracao?r.alteracao+" · ":"")+r.t1+r.t2+r.t3)+"</span>"; }],
         ["deflexao","Deflexão",function(v){ return v==="FL"?"fim de linha":(v==="INT"?"intermediária":"até "+esc(v)+"°"); }],
         ["estrutura","Estrutura",function(v){ return '<span class="mono"><strong>'+esc(v)+"</strong></span>"; }]],
   chave:function(x){ return (x.alteracao||"")+(x.t1||"")+(x.t2||"")+(x.t3||"")+(x.deflexao||""); },
   nota:"É esta tabela, com a de códigos, que dá a estrutura secundária no esforço mecânico. Para trocar a estrutura de um poste só, use a coluna Estrutura secundária da grade Postes, na aba Esforço mecânico.",
   busca:["t1","t2","t3","estrutura","deflexao"],perm:"norm",novo:{alteracao:"",t1:"",t2:"",t3:"",estrutura:"",deflexao:"0"},
   form:[["estrutura","Estrutura"],["t1","Código do vão 1"],["t2","Código do vão 2"],["t3","Código do vão 3"],["deflexao","Deflexão (FL, 0, 45 ou 90)"]]},

 /* ---------- usados na lista de materiais (entrega 3.1) ---------- */
 composicao:{cat:"composicao",t:"Composição das estruturas",
   d:"Materiais de cada estrutura e a quantidade por estrutura, da matriz da aba LISTA DE MATERIAIS da planilha. Na lista da obra, cada quantidade é multiplicada pelo número de vezes que a estrutura aparece nos postes.",
   nota:"O nome da estrutura é o que sai no esforço mecânico (primária, secundária, engastamento, luminária, aterramento, estai, fly-tap). Trocar o nome aqui troca também na rede compacta, na estrutura secundária, nas cintas e nas ferragens: o sistema pergunta antes. O material tem de existir no cadastro de materiais, com a mesma descrição.",
   cols:[["estrutura","Estrutura",function(v){ return '<span class="mono"><strong>'+esc(v)+"</strong></span>"; }],["grupo","Grupo"],["aplicacao","Aplicação"],
         ["materiais","Materiais",function(v){ var l=v||[]; if(!l.length) return '<span class="pill">nenhum</span>';
           return '<span style="font-size:12px">'+l.length+" materia"+(l.length===1?"l":"is")+": "+esc(l.slice(0,3).map(function(m){ return num(m.qtd)+"× "+m.material; }).join(" · "))+(l.length>3?" …":"")+"</span>"; }]],
   busca:["estrutura","grupo","aplicacao"],perm:"norm",
   novo:{estrutura:"",grupo:"",aplicacao:"",materiais:[]},
   form:[["estrutura","Estrutura (como sai no esforço mecânico)"],["grupo","Grupo"],["aplicacao","Aplicação"]],
   formExtra:function(b){
     return '<div style="margin-top:14px"><label style="font-size:12px;font-weight:600;color:var(--muted)">Materiais da estrutura</label>'+
       '<div class="tbl-wrap" style="margin-top:6px;max-height:340px;overflow:auto"><table><thead><tr><th>Material (do cadastro)</th><th class="num" style="width:110px">Qtd. por estrutura</th><th style="width:70px"></th></tr></thead>'+
       '<tbody data-comp>'+(b.materiais||[]).map(linhaComposicao).join("")+"</tbody></table></div>"+
       '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn ghost sm" type="button" data-cadd>Incluir material</button>'+
       (can("cad.edit")?'<button class="btn ghost sm" type="button" data-cnovo>Cadastrar material novo</button>':"")+"</div>"+
       '<div data-cnovo-box hidden style="margin-top:10px;padding:10px 12px;border:1px dashed var(--line);border-radius:8px">'+
       '<p class="note" style="margin:0 0 8px">Para um material que ainda não existe no cadastro (ex.: Estribo para Jampe). Ele entra no cadastro de materiais e, se escolher a seção, também numa linha da lista.</p>'+
       '<div class="fgrid"><div class="fld c3"><label>Descrição</label><input type="text" data-cn-desc></div>'+
       '<div class="fld c1"><label>Unidade</label><input type="text" data-cn-un value="pç"></div>'+
       '<div class="fld c2"><label>Seção da lista</label><select data-cn-sec><option value="">Rede de distribuição (automática)</option>'+SECOES_LISTA.map(function(x){ return "<option>"+esc(x)+"</option>"; }).join("")+"</select></div></div>"+
       '<button class="btn primary sm" type="button" data-cn-ok style="margin-top:8px">Cadastrar e incluir na composição</button></div>'+
       '<datalist id="dlMateriais">'+items("materiais").map(function(m){ return '<option value="'+esc(m.descricao)+'">'; }).join("")+"</datalist></div>"; },
   aoAbrir:function(bg){
     var tb=bg.querySelector("[data-comp]");
     bg.querySelector("[data-cadd]").addEventListener("click",function(){
       tb.insertAdjacentHTML("beforeend",linhaComposicao({material:"",qtd:1}));
       var ins=tb.querySelectorAll("[data-cm]"); if(ins.length) ins[ins.length-1].focus(); });
     tb.addEventListener("click",function(e){ var b=e.target.closest("[data-crm]"); if(b) b.closest("tr").remove(); });
     var bn=bg.querySelector("[data-cnovo]"), box=bg.querySelector("[data-cnovo-box]");
     if(bn) bn.addEventListener("click",function(){
       box.hidden=!box.hidden; if(box.hidden) return;
       // Traz o primeiro material digitado que não está no cadastro.
       var fora=null; tb.querySelectorAll("[data-cm]").forEach(function(i){ var v=String(i.value||"").trim(); if(!fora&&v&&!materialCad(v)) fora=v; });
       var d=box.querySelector("[data-cn-desc]"); if(fora&&!d.value) d.value=fora; d.focus(); });
     var ok=bg.querySelector("[data-cn-ok]");
     if(ok) ok.addEventListener("click",async function(){
       var desc=String(box.querySelector("[data-cn-desc]").value||"").trim(), un=String(box.querySelector("[data-cn-un]").value||"").trim()||"pç", sec=box.querySelector("[data-cn-sec]").value;
       if(!desc){ toast("Digite a descrição do material"); return; }
       if(materialCad(desc)){ toast("Esse material já está no cadastro"); }
       else {
         try{ await gravarCadastro("materiais",function(d){ d.items=(d.items||[]).concat([{codigo:"",descricao:desc,grupo:"DIVERSOS",unidade:un,fabricante:"",fornecedor:"",ged:"",precoUnitario:null}]); }); }
         catch(e){ toast(falhaGravacao(e)); return; }
         await Store.registrar("Incluiu registro","materiais","Materiais · "+desc+" (pela composição)");
         if(sec){
           // A linha da lista é tabela normativa: entra no rascunho, junto com a composição.
           var rl=abrirRascunho("lista_modelo"), lm=rl.items=rl.items||[], ord=lm.reduce(function(m,x){ return Math.max(m,Number(x.ordem)||0); },0)+1;
           if(!lm.some(function(x){ return x.material===desc; })) lm.push({ordem:ord,material:desc,secao:sec,composicao:true,arred:true,extras:[]});
         }
         var dl=document.getElementById("dlMateriais"); if(dl) dl.insertAdjacentHTML("beforeend",'<option value="'+esc(desc)+'">');
       }
       // Põe o material na linha que tinha o nome digitado, ou numa linha nova.
       var alvo=null; tb.querySelectorAll("[data-cm]").forEach(function(i){ if(!alvo&&String(i.value||"").trim()===desc) alvo=i; });
       if(!alvo){ tb.insertAdjacentHTML("beforeend",linhaComposicao({material:desc,qtd:1})); var l=tb.querySelectorAll("[data-cm]"); alvo=l[l.length-1]; }
       box.hidden=true; box.querySelector("[data-cn-desc]").value="";
       toast("Material cadastrado: "+desc+". Ajuste a quantidade e salve a composição.");
       var q=alvo.closest("tr").querySelector("[data-cq]"); if(q) q.focus(); }); },
   lerExtra:function(bg,rec){
     var l=[]; bg.querySelectorAll("[data-comp] tr").forEach(function(tr){
       var m=String(tr.querySelector("[data-cm]").value||"").trim(), q=Number(tr.querySelector("[data-cq]").value);
       if(m&&q>0) l.push({material:m,qtd:q}); });
     rec.materiais=l; },
   validar:function(rec,idx,lista){
     /* Só trava material novo (incluído ou com o nome trocado agora) que não existe no
        cadastro. O que a estrutura já tinha não impede salvar outra mudança, como a
        quantidade. Nome igual ao do cadastro a menos de maiúscula ou espaço é corrigido. */
     var norm=function(x){ return String(x||"").trim().replace(/\s+/g," ").toLowerCase(); };
     var cad={}, cadN={}; items("materiais").forEach(function(m){ cad[m.descricao]=1; cadN[norm(m.descricao)]=m.descricao; });
     var antes={}; ((idx>=0&&lista[idx]&&lista[idx].materiais)||[]).forEach(function(m){ antes[m.material]=1; });
     (rec.materiais||[]).forEach(function(m){ if(!cad[m.material]&&cadN[norm(m.material)]) m.material=cadN[norm(m.material)]; });
     var fora=(rec.materiais||[]).filter(function(m){ return !cad[m.material]&&!antes[m.material]; }).map(function(m){ return m.material; });
     if(fora.length) return "Fora do cadastro de materiais: "+fora.slice(0,3).join("; ")+(fora.length>3?"…":"")+". Use Cadastrar material novo, abaixo da lista.";
     var vis={}, rep=(rec.materiais||[]).filter(function(m){ if(vis[m.material]) return true; vis[m.material]=1; return false; }).map(function(m){ return m.material; });
     if(rep.length) return "Material repetido na composição: "+rep[0]+". Deixe uma linha só, com a quantidade total.";
     var dup=lista.some(function(x,i){ return i!==idx&&x.estrutura===rec.estrutura; });
     if(dup) return "Já existe a estrutura "+rec.estrutura;
     return null; }},
 lista_modelo:{cat:"lista_modelo",t:"Lista de materiais — linhas e origem",
   d:"Uma linha por material, na ordem e na seção da planilha (rede de distribuição, iluminação pública, mergulho primário), com a origem da quantidade. A quantidade para cotação é a de projeto mais a margem do grupo.",
   nota:function(){ var m=(cat("lista_modelo")&&cat("lista_modelo").margemCotacao)||{};
     return "Margem para cotação: "+Object.keys(m).map(function(g){ return g+" "+num(m[g]*100,0)+"%"; }).join(" · ")+". As regras seguem as fórmulas da coluna C da planilha. Código, preço, fabricante e fornecedor vêm do cadastro de materiais. Material incluído numa composição entra na lista mesmo sem linha aqui."; },
   topo:function(){ return can("norm.edit")?'<button class="btn ghost sm" id="btnMargens">Margens para cotação</button>':""; },
   ligar:function(){ var b=document.getElementById("btnMargens"); if(b) b.addEventListener("click",editarMargensLista); },
   ordenar:true,
   cols:[["ordem","Nº",null,1],
         ["material","Código",function(v){ var m=materialCad(v); return m&&m.codigo?'<span class="mono">'+esc(m.codigo)+"</span>":'<span class="pill">sem código</span>'; }],
         ["material","Material",function(v){ return esc(v)+(materialCad(v)?"":' <span class="chip bad">fora do cadastro</span>'); }],["secao","Seção"],
         ["composicao","Origem da quantidade",function(v,r){ return '<span style="font-size:12px">'+esc(textoRegra(r))+"</span>"; }],
         ["material","Preço unitário",function(v){ var m=materialCad(v), r=precoRefDe(v);
           return m&&temValor(m.precoUnitario)?num(m.precoUnitario,2):(r?'<span title="Preço de referência da planilha, coluna Z">'+num(r,2)+' <span class="pill">ref.</span></span>':'<span class="pill">pendente</span>'); },1],
         ["material","Fabricante",function(v){ var m=materialCad(v); return esc(m&&m.fabricante||"—"); }],
         ["material","Fornecedor",function(v){ var m=materialCad(v); return esc(m&&m.fornecedor||"—"); }]],
   busca:["material","secao"],perm:"norm",
   novo:{ordem:null,material:"",secao:"Rede de distribuição",composicao:true,arred:true,extras:[]},
   form:[["material","Material (como no cadastro de materiais)"],["ordem","Nº da linha (posição na lista)","number"]],
   formExtra:function(b){
     return '<div class="fgrid" style="margin-top:10px"><div class="fld c3"><label>Seção</label><select data-lm-secao>'+SECOES_LISTA.map(function(x){ return "<option"+(x===b.secao?" selected":"")+">"+esc(x)+"</option>"; }).join("")+"</select></div>"+
       '<div class="fld c3"><label>Arredondamento</label><select data-lm-arred><option value="1"'+(b.arred?" selected":"")+'>Para cima (inteiro)</option><option value="0"'+(b.arred?"":" selected")+">Sem arredondar</option></select></div></div>"+
       '<label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px"><input type="checkbox" data-lm-comp'+(b.composicao?" checked":"")+'> Soma a quantidade das composições das estruturas</label>'+
       ((b.extras||[]).length?'<p class="note" style="margin-top:10px">Outras origens desta linha, pelas regras da planilha: '+esc(textoRegra(Object.assign({},b,{composicao:false})))+". Ficam como estão.</p>":"")+
       '<datalist id="dlMateriaisLista">'+items("materiais").map(function(m){ return '<option value="'+esc(m.descricao)+'">'; }).join("")+"</datalist>"; },
   aoAbrir:function(bg){ var i=bg.querySelector('[data-f="material"]'); if(i) i.setAttribute("list","dlMateriaisLista"); },
   lerExtra:function(bg,rec){ rec.secao=bg.querySelector("[data-lm-secao]").value; rec.arred=bg.querySelector("[data-lm-arred]").value==="1";
     rec.composicao=bg.querySelector("[data-lm-comp]").checked; rec.extras=rec.extras||[];
     if(!(Number(rec.ordem)>0)){ var mx=0; items("lista_modelo").forEach(function(x){ mx=Math.max(mx,Number(x.ordem)||0); }); rec.ordem=mx+1; } },
   validar:function(rec,idx,lista){
     if(!materialCad(rec.material)) return "O material tem de existir no cadastro de materiais, com a mesma descrição";
     if(lista.some(function(x,i){ return i!==idx&&x.material===rec.material; })) return "Este material já tem linha na lista";
     return null; }},
 lista_sec:{cat:"lista_tabelas",campo:"secundario",t:"Lista — ferragens do secundário",
   d:"Alças, laços, conectores de perfuração e cunhas de cada poste, pela estrutura secundária e pelos cabos dos vãos 1 a 3 (tag com o final 0 ou 1; N para neutro). Tabela MT:NL da planilha.",
   cols:[["chave","Chave",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],["v1","Vão 1",null,1],["v2","Vão 2",null,1],["v3","Vão 3",null,1],
         ["qtd","Materiais",function(v){ var k=Object.keys(v||{}); return k.length?k.map(function(x){ return v[x]+"× "+(NOME_FERRAGEM[x]||x); }).join(" · "):"—"; }]],
   busca:["chave"],perm:"norm",novo:{chave:"",estrutura:null,v1:"",v2:"",v3:"",v4:"",qtd:{}},
   form:[["chave","Chave (estrutura secundária + cabos, como na planilha)"],["v1","Cabo do vão 1"],["v2","Cabo do vão 2"],["v3","Cabo do vão 3"]],
   formExtra:function(b){ return formQtdItens(Object.keys(NOME_FERRAGEM),NOME_FERRAGEM,b.qtd); },
   lerExtra:function(bg,rec){ rec.qtd=lerQtdItens(bg); },
   validar:function(rec,idx,lista){ return lista.some(function(x,i){ return i!==idx&&x.chave===rec.chave; })?"Já existe a chave "+rec.chave:null; }},
 lista_term:{cat:"lista_tabelas",campo:"terminais",t:"Lista — terminais do transformador",
   d:"Conectores terminais e parafusos inox do poste de transformador, pela quantidade de vãos de cada bitola que saem dele (neutro A1/0, 35, 50, 70 e 120 mm²). Tabela DI:DU da planilha.",
   cols:[["chave","Chave",function(v){ return '<span class="mono">'+esc(v)+"</span>"; }],
         ["qtd","Materiais",function(v){ var k=Object.keys(v||{}); return k.length?k.map(function(x){ return v[x]+"× "+x; }).join(" · "):"—"; }]],
   busca:["chave"],perm:"norm",novo:{chave:"",v1:null,v2:null,v3:null,v4:null,qtd:{}},
   form:[["chave","Chave (vãos de cada bitola que saem do transformador, como na planilha)"]],
   formExtra:function(b){ var ks=TERMINAIS_ITENS.slice(); Object.keys(b.qtd||{}).forEach(function(k){ if(ks.indexOf(k)<0) ks.push(k); });
     var nomes={}; ks.forEach(function(k){ nomes[k]=k; }); return formQtdItens(ks,nomes,b.qtd); },
   lerExtra:function(bg,rec){ rec.qtd=lerQtdItens(bg); },
   validar:function(rec,idx,lista){ return lista.some(function(x,i){ return i!==idx&&x.chave===rec.chave; })?"Já existe a chave "+rec.chave:null; }}
};
var TERMINAIS_ITENS=["KL3","KL4","KL5","KLOK4","KLOK5","M10X45","M10X60","M10X75"];
function formQtdItens(chaves,nomes,qtd){
  qtd=qtd||{};
  return '<div style="margin-top:12px"><label style="font-size:12px;font-weight:600;color:var(--muted)">Quantidade de cada material (deixe em branco o que não entra)</label>'+
    '<div class="fgrid" style="margin-top:6px">'+chaves.map(function(k){ return '<div class="fld c1"><label>'+esc(nomes[k]||k)+'</label><input type="number" step="any" min="0" data-qi="'+esc(k)+'" value="'+(qtd[k]===undefined?"":esc(qtd[k]))+'"></div>'; }).join("")+"</div></div>";
}
function lerQtdItens(bg){ var q={}; bg.querySelectorAll("[data-qi]").forEach(function(i){ var v=Number(i.value); if(i.value!==""&&v>0) q[i.getAttribute("data-qi")]=v; }); return q; }
/* Material do cadastro pela descrição, com o mapa refeito só quando o cadastro muda. */
var _matCache={ref:null,mapa:{}};
function materialCad(desc){
  var c=items("materiais"); if(_matCache.ref!==c){ var m={}; items("materiais").forEach(function(x){ m[x.descricao]=x; }); _matCache={ref:c,mapa:m}; }
  return _matCache.mapa[desc]||materialElk(desc)||null;
}
var _refCache={ref:null,mapa:{}};
function precoRefDe(desc){
  var c=items("precos_referencia"); if(_refCache.ref!==c){ var m={}; items("precos_referencia").forEach(function(x){ if(Number(x.preco)>0) m[x.material]=Number(x.preco); }); _refCache={ref:c,mapa:m}; }
  return _refCache.mapa[desc]||null;
}
function editarMargensLista(){
  var lm=catTela("lista_modelo")||{}, mg=lm.margemCotacao||{};
  var gs=Object.keys(mg); items("materiais").forEach(function(m){ if(m.grupo&&gs.indexOf(m.grupo)<0) gs.push(m.grupo); });
  modal("Margens para cotação",'<p class="note" style="margin:0 0 10px">Quantidade para cotação = quantidade de projeto + margem do grupo do material, arredondada para cima.</p><div class="fgrid">'+
    gs.map(function(g){ return '<div class="fld c2"><label>'+esc(g)+' (%)</label><input type="number" step="any" min="0" data-mg="'+esc(g)+'" value="'+(mg[g]===undefined?"":esc(num(mg[g]*100,2).replace(",",".")))+'"></div>'; }).join("")+"</div>",
    async function(bg){
      // Tabela normativa: as margens vão para o rascunho e valem depois de publicadas.
      var n={}; bg.querySelectorAll("[data-mg]").forEach(function(i){ if(i.value!=="") n[i.getAttribute("data-mg")]=Number(i.value)/100; });
      abrirRascunho("lista_modelo").margemCotacao=n;
      toast("Margens guardadas no rascunho da lista. Publique a revisão para valer."); render();
    });
}
var NOME_FERRAGEM={perf120:"conector perfuração 120",CN6:"cunha CN6",CN10:"cunha CN10",CN13:"cunha CN13",
  alca10:"alça 1/0",alca35:"alça 35",alca50:"alça 50",alca70:"alça 70",laco10:"laço 1/0",laco35:"laço 35",laco50:"laço 50",laco70:"laço 70"};
function linhaFichaElk(m){
  var e=elkIndices().mapaM[String(m.codigo||"")], q=function(k){ return '<td class="num"><input type="number" step="any" min="0" data-eq="'+k+'" value="'+esc(m[k]===undefined||m[k]===null?"":m[k])+'" style="width:80px;text-align:right"></td>'; };
  return '<tr><td><input type="text" list="dlElkMat" data-ec value="'+esc(m.codigo||"")+'" style="width:110px"></td><td data-ed style="font-size:12px">'+esc(e?e.descricao+" ("+e.unidade+")":(m.codigo?"fora do cadastro da Elektro":""))+"</td>"+
    q("circular")+q("duploT")+q("madeira")+'<td style="text-align:right"><button class="btn danger sm" type="button" data-erm>Tirar</button></td></tr>';
}
function linhaComposicao(m){
  return '<tr><td><input type="text" list="dlMateriais" data-cm value="'+esc(m.material||"")+'" style="width:100%"></td>'+
    '<td class="num"><input type="number" step="any" min="0" data-cq value="'+esc(m.qtd===undefined?"":m.qtd)+'" style="width:90px;text-align:right"></td>'+
    '<td style="text-align:right"><button class="btn danger sm" type="button" data-crm>Tirar</button></td></tr>';
}
/* A origem da quantidade de uma linha da lista, em palavras. */
function textoRegra(it){
  var p=[];
  if(it.composicao) p.push("composição das estruturas");
  (it.extras||[]).forEach(function(e){
    var t={cabo:"vãos de "+e.bitola+" mm² + 10% (e rabichos)",primario:e.fator?"cabo primário da obra ÷ 3":"vãos primários × 3 fases + 5%",
      neutroKg:"vãos de neutro + 10%, em kg",tabSec:"ferragens do secundário ("+(NOME_FERRAGEM[e.col]||e.col)+")",
      cunhaRamal:"cunha do ramal "+e.cn,terminal:"terminais do transformador ("+e.col+")",terminalSub:"terminais dos circuitos subterrâneos ("+e.col+")",
      rabicho:"ramais com rabicho"+(e.fator&&e.fator<1?" ÷ 3":""),conector4:e.so?"ramais, só com conector de 4 derivações":"ramais (3 por conjunto)",
      perfIP:"2 por ramal de iluminação pública",espacadores:"espaçadores dos vãos primários",
      trafos:"transformadores "+(e.ate?"até "+e.ate:"acima de "+e.acima)+" kVA × "+e.fator,cinta:"cintas de Ø"+e.diametro+" mm",
      suporte:"suporte de transformador Ø"+e.diametro+" mm",poste:"postes "+e.poste,trafo:"transformadores de "+num(e.potencia)+" kVA",
      elo:"elo "+e.numero+" na coluna Elos e alterações × 3",eloTrafo:"elo dos transformadores × 3",lamina:"LD na coluna Elos e alterações × 3",
      cobreSub:"circuitos subterrâneos",mergulho:"mergulho: pelos vãos com a classificação Mergulho (comprimento + 3%)",tora:"tora: zero, como na planilha"}[e.t];
    if(t) p.push(t);
  });
  return (p.join(" + ")||"—")+(it.arred?", arredondado para cima":"");
}

function barraRevisao(chave){
  var base=S.cat[chave], hoje=hojeISO(), vig=versaoEm(base,{data:hoje,instante:null}), r=(vig&&vig.revisao)||null;
  var pode=can("norm.edit")&&ehNormativa(chave);
  var agendadas=((base&&base.versoes)||[]).filter(function(v){ return v.vigenteDesde>hoje; });
  var rasc=rascunhoDe(chave);
  var h='<div class="revbar'+(r&&r.versao?"":" vazia")+'"><div>'+
    "<strong>Revisão vigente:</strong> "+esc(r&&r.versao?r.versao:"não informada")+
    (vig&&vig.vigenteDesde?' <span class="note">· desde '+esc(dataBR(vig.vigenteDesde))+"</span>"
      :(r&&r.atualizadoEm?' <span class="note">· informada por '+esc(r.atualizadoPor||"—")+" em "+fmtDT(r.atualizadoEm)+"</span>":""))+
    agendadas.map(function(v){ return ' <span class="chip warn">Agendada: '+esc((v.revisao&&v.revisao.versao)||"sem nome")+
      " a partir de "+esc(dataBR(v.vigenteDesde))+"</span>"; }).join("")+
    '</div><div class="actions">'+
    (base&&base.versoes&&base.versoes.length?'<button class="btn ghost sm" data-hist="'+esc(chave)+'">Histórico</button>':"")+
    (pode&&!rasc?'<button class="btn ghost sm" data-rev="'+esc(chave)+'">Informar revisão</button>':"")+
    "</div></div>";
  var juntas=tabelasDaTroca(), ligada=juntas.length>1&&juntas.indexOf(chave)>=0;
  if(rasc&&pode) h+='<div class="revbar rascunho"><div><strong>Alterações não publicadas.</strong> '+
    '<span class="note">Só entram no cálculo depois de publicadas, a partir da data de vigência que você escolher. Obras concluídas não mudam.'+
    (ligada?" Inclui a troca de nome "+esc(S.trocasEstrutura.map(function(t){ return t.de+" → "+t.para; }).join(", "))+
      ", publicada junto com "+esc(juntas.filter(function(k){ return k!==chave; }).map(function(k){ return NOME_TABELA[k]||k; }).join(", "))+".":"")+"</span></div>"+
    '<div class="actions"><button class="btn ghost sm" data-desc-rasc="'+esc(chave)+'">Descartar</button>'+
    '<button class="btn sm" data-pub="'+esc(chave)+'">Publicar revisão</button></div></div>';
  return h;
}
/* Dá nome à revisão vigente, sem mexer nos dados nem na data. */
function editarRevisao(chave){
  var base=S.cat[chave]||{}, vig=versaoEm(base,{data:hojeISO(),instante:null}), alvo=null;
  (base.versoes||[]).forEach(function(v){ if(vig&&v.vigenteDesde===vig.vigenteDesde&&v.revisao===vig.revisao) alvo=v; });
  var r=(alvo?alvo.revisao:base.revisao)||{};
  modal("Revisão de "+(NOME_TABELA[chave]||chave),
    '<div class="fgrid">'+
    '<div class="fld c6"><label>Identificação da revisão</label><input type="text" data-f="versao" value="'+esc(r.versao||"")+
      '" placeholder="REV. 09/11/23"></div>'+
    '<div class="fld c3"><label>Data da revisão</label><input type="date" data-f="data" value="'+esc(r.data||"")+'"></div>'+
    "</div>"+
    '<p class="note" style="margin-top:12px">Só dá nome à revisão que está vigente. Para mudar valores, edite os registros e publique uma revisão nova com data de vigência.</p>',
    async function(bg){
      var v={}; bg.querySelectorAll("[data-f]").forEach(function(x){ v[x.getAttribute("data-f")]=x.value; });
      if(!v.versao.trim()){ toast("Informe a identificação da revisão"); return false; }
      var rev={versao:v.versao.trim(),data:v.data||null,atualizadoEm:new Date().toISOString(),atualizadoPor:S.sess.nome};
      var antes=S.cat[chave]?JSON.parse(JSON.stringify(S.cat[chave])):null;
      S.cat[chave]=S.cat[chave]||{items:[]};
      if(alvo) alvo.revisao=rev; else S.cat[chave].revisao=rev;
      try{ await Store.salvarCatalogo(chave); }catch(e){ if(antes) S.cat[chave]=antes; toast(e.message); return false; }
      await Store.registrar("Atualizou revisão",chave,(NOME_TABELA[chave]||chave)+" · "+v.versao.trim());
      toast("Revisão registrada"); render();
    });
}
function publicarRevisao(chave){
  var hoje=hojeISO(), juntas=tabelasDaTroca();
  if(juntas.indexOf(chave)<0) juntas=[chave]; else juntas=[chave].concat(juntas.filter(function(k){ return k!==chave; }));
  modal("Publicar revisão de "+(NOME_TABELA[chave]||chave),
    (juntas.length>1?'<div class="consist warn" style="margin-bottom:12px"><div><strong>Publica junto</strong><div class="note">A troca de nome '+
      esc(S.trocasEstrutura.map(function(t){ return t.de+" → "+t.para; }).join(", "))+" mexeu também em: "+
      esc(juntas.slice(1).map(function(k){ return NOME_TABELA[k]||k; }).join(", "))+
      ". Todas saem com a mesma revisão e a mesma vigência, para os nomes baterem.</div></div></div>":"")+
    '<div class="fgrid">'+
    '<div class="fld c6"><label>Identificação da revisão</label><input type="text" data-f="versao" placeholder="REV. 12/2026"></div>'+
    '<div class="fld c3"><label>Data da revisão</label><input type="date" data-f="data"></div>'+
    '<div class="fld c3"><label>Vigente a partir de</label><input type="date" data-f="vigencia" min="'+hoje+'" value="'+hoje+'"></div>'+
    "</div>"+
    '<p class="note" style="margin-top:12px">Obras em andamento passam a usar esta revisão a partir da data de vigência, inclusive as que forem concluídas depois dela. '+
    "Obras concluídas antes continuam com a revisão da época. A data não pode ser anterior a hoje, para não mudar obra já concluída.</p>",
    async function(bg){
      var v={}; bg.querySelectorAll("[data-f]").forEach(function(x){ v[x.getAttribute("data-f")]=x.value; });
      if(!v.versao.trim()){ toast("Informe a identificação da revisão"); return false; }
      if(!v.vigencia){ toast("Informe a data de início de vigência"); return false; }
      if(v.vigencia<hoje){ toast("A vigência não pode começar antes de hoje"); return false; }
      var rev={versao:v.versao.trim(),data:v.data||null,atualizadoEm:new Date().toISOString(),atualizadoPor:S.sess.nome};
      for(var i=0;i<juntas.length;i++){
        try{ await publicarRascunho(juntas[i],rev,v.vigencia); }
        catch(err){ toast((i?"Publicadas "+i+" de "+juntas.length+". ":"")+err.message); render(); return false; }
        await Store.registrar("Publicou revisão",juntas[i],(NOME_TABELA[juntas[i]]||juntas[i])+" · "+rev.versao+" · vigente a partir de "+dataBR(v.vigencia)+
          (S.trocasEstrutura.length&&juntas.length>1?" · troca de nome "+S.trocasEstrutura.map(function(t){ return t.de+" → "+t.para; }).join(", "):""));
      }
      if(!rascunhoDe("composicao")) S.trocasEstrutura=[];
      toast(juntas.length>1?"Revisão publicada em "+juntas.length+" tabelas":"Revisão publicada"); render();
    },"Publicar");
}
function historicoRevisoes(chave){
  var base=S.cat[chave]||{}, hoje=hojeISO(), vig=versaoEm(base,{data:hoje,instante:null});
  var linhas=[{vigenteDesde:null,revisao:base.revisao,publicadoPor:"Carga inicial"}].concat(base.versoes||[]);
  modal("Histórico de "+(NOME_TABELA[chave]||chave),
    '<div class="tbl-wrap"><table><thead><tr><th>Vigente a partir de</th><th>Revisão</th><th>Publicada por</th><th></th></tr></thead><tbody>'+
    linhas.slice().reverse().map(function(v){
      var atual=vig&&(vig.vigenteDesde||null)===(v.vigenteDesde||null)&&(!v.vigenteDesde||vig.revisao===v.revisao);
      return "<tr><td>"+(v.vigenteDesde?esc(dataBR(v.vigenteDesde)):"Original")+"</td><td>"+esc((v.revisao&&v.revisao.versao)||"não informada")+
        "</td><td>"+esc(v.publicadoPor||"—")+(v.publicadoEm?' <span class="note">'+fmtDT(v.publicadoEm)+"</span>":"")+"</td><td>"+
        (atual?'<span class="chip ok">vigente</span>':(v.vigenteDesde&&v.vigenteDesde>hoje?'<span class="chip warn">agendada</span>':""))+"</td></tr>"; }).join("")+
    "</tbody></table></div>",function(){},"Fechar");
}
function viewTabela(rota){
  var cfg=TAB[rota], lista=listaTab(cfg), c=catTela(cfg.cat);
  var q=S.q.trim().toLowerCase();
  var vis=cfg.chave?lista.filter(function(r,i){ return !linhaOcultaTab(cfg,lista,r,i); }):lista;
  var fil=!q?vis:vis.filter(function(r){ return cfg.busca.some(function(k){ return String(r[k]||"").toLowerCase().indexOf(q)>=0; }); });
  var editavel=!cfg.somenteLeitura&&can(cfg.perm+".edit");
  var h='<div class="phead"><div><h2>'+esc(cfg.t)+'</h2><p class="desc">'+esc(cfg.d)+"</p></div>"+
    '<div class="actions"><input type="text" class="search" id="qBusca" placeholder="Buscar" value="'+esc(S.q)+'">'+
    (editavel?'<button class="btn" id="btnNovo">Adicionar</button>':"")+"</div></div>";
  if(TABELAS_NORMATIVAS.indexOf(cfg.cat)>=0) h+=barraRevisao(cfg.cat);
  if(cfg.nota) h+='<p class="note" style="margin:-4px 0 14px">'+esc(typeof cfg.nota==="function"?cfg.nota():cfg.nota)+"</p>";
  if(cfg.topo){ var tp=cfg.topo(); if(tp) h+='<div style="margin:-4px 0 14px">'+tp+"</div>"; }
  if(!lista.length) return h+'<div class="panel"><div class="empty"><h4>Cadastro vazio</h4>'+
    "<p>Nenhum registro importado. A carga inicial é feita pelo script de importação do sistema.</p></div></div>";
  h+='<div class="panel"><div class="tbl-wrap"><table><thead><tr>'+
    cfg.cols.map(function(col){ return "<th"+(col[3]?' class="num"':"")+">"+esc(col[1])+"</th>"; }).join("")+
    (editavel?"<th></th>":"")+"</tr></thead><tbody>";
  fil.slice(0,400).forEach(function(r){
    var idx=lista.indexOf(r);
    h+="<tr>"+cfg.cols.map(function(col){
      var v=r[col[0]], txt=col[2]?col[2](v,r):(v===null||v===undefined||v===""?"—":esc(v));
      return "<td"+(col[3]?' class="num"':"")+">"+txt+"</td>"; }).join("")+
      (editavel?'<td style="text-align:right;white-space:nowrap"><button class="btn ghost sm" data-edit="'+idx+'">Editar</button> '+
        (cfg.clonar?'<button class="btn ghost sm" data-clone="'+idx+'">Clonar</button> ':"")+
        '<button class="btn danger sm" data-rm="'+idx+'">Excluir</button></td>':"")+"</tr>";
  });
  return h+'</tbody></table></div><div class="tbl-foot"><span>'+fil.length+" de "+vis.length+" registro"+
    (vis.length>1?"s":"")+(fil.length>400?" · mostrando 400":"")+(vis.length<lista.length?" · "+(lista.length-vis.length)+" linhas repetidas da planilha agrupadas":"")+"</span><span>"+
    (c&&c.origem?"Origem: "+esc(c.origem):"")+"</span></div></div>";
}

function viewCabos(){
  var l=items("cabos");
  var h='<div class="phead"><div><h2>Dados técnicos de cabos</h2>'+
    '<p class="desc">Características construtivas, dimensionais e elétricas do cabo protegido de média tensão e do cabo isolado de baixa tensão.</p></div></div>';
  h+=barraRevisao("cabos");
  if(!l.length) return h+'<div class="panel"><div class="empty"><h4>Tabela não importada</h4></div></div>';
  function bloco(titulo,campo,valor){
    return '<div class="panel"><div class="panel-h"><h3>'+titulo+'</h3></div><div class="panel-b">'+
      l.filter(function(r){ return r[campo]; }).map(function(r){
        if(!r[valor]) return '<div style="font-size:11.5px;color:var(--muted);margin:12px 0 5px;border-bottom:1px solid var(--line-2);padding-bottom:4px">'+esc(r[campo])+"</div>";
        return '<div class="kv"><span>'+esc(r[campo])+'</span><span class="mono">'+esc(r[valor])+"</span></div>"; }).join("")+"</div></div>";
  }
  return h+'<div class="grid g2">'+bloco("Cabo protegido — média tensão","mtCampo","mtValor")+
    bloco("Cabo isolado — baixa tensão","btCampo","btValor")+"</div>";
}

function viewCintas(){
  var l=items("cintas");
  var h=viewTabela("cintas");
  if(!l.length) return h;
  var calc='<div class="panel" style="margin-bottom:14px"><div class="panel-h"><div><h3>Conferir um ponto do poste</h3>'+
    '<p class="sub">Ø no ponto = Ø do topo + distância do topo × conicidade. A cinta é o menor múltiplo de 10 mm que acomoda o diâmetro, com folga de 5 mm.</p></div>'+
    '<div style="display:flex;gap:8px;align-items:flex-end"><div class="fld"><label>Bitola</label><select id="ciB">'+
    l.map(function(r,i){ return '<option value="'+i+'">'+esc(r.bitola)+"</option>"; }).join("")+"</select></div>"+
    '<div class="fld"><label>Distância do topo (mm)</label><input type="number" id="ciD" value="1000" step="10" min="0"></div>'+
    '<button class="btn" id="ciCalc">Calcular</button><button class="btn ghost" id="btnAuditoria">Auditoria de cálculo</button></div></div>'+
    '<div class="panel-b" id="ciOut"></div></div>';
  // insere a calculadora logo abaixo do cabeçalho, antes da tabela
  var corte=h.indexOf('<div class="panel">');
  return h.slice(0,corte)+calc+h.slice(corte);
}

function viewAnexo1(){
  var c=catTela("anexo1"), l=(c&&c.items)||[], lig=(c&&c.ligacoes)||[];
  var editavel=can("norm.edit");
  var h='<div class="phead"><div><h2>Anexo 1 — previsão de consumo</h2>'+
    '<p class="desc">'+esc((c&&c.referencia)||"")+". Substitui a GED 3738 como base do cálculo de kVA.</p></div>"+
    (editavel?'<div class="actions"><button class="btn" id="btnNovo">Adicionar</button></div>':"")+"</div>";
  h+=barraRevisao("anexo1");
  if(!l.length) return h+'<div class="panel"><div class="empty"><h4>Tabela vazia</h4><p>Nenhum tipo de empreendimento cadastrado.</p></div></div>';
  h+='<div class="panel"><div class="tbl-wrap"><table><thead><tr><th>Tipo de empreendimento</th>'+
    lig.map(function(x){ return '<th class="num">'+esc(x.nome)+"</th>"; }).join("")+(editavel?"<th></th>":"")+"</tr></thead><tbody>"+
    l.map(function(r,i){ return "<tr><td>"+esc(r.tipo)+"</td>"+lig.map(function(x){
      var v=(r.consumo||{})[x.codigo];
      return '<td class="num">'+(v===undefined||v===null?'<span style="color:var(--line-strong)">—</span>':num(v)+" kWh")+"</td>"; }).join("")+
      (editavel?'<td style="text-align:right;white-space:nowrap"><button class="btn ghost sm" data-edit="'+i+'">Editar</button> '+
        '<button class="btn danger sm" data-rm="'+i+'">Excluir</button></td>':"")+"</tr>"; }).join("")+
    '</tbody></table></div><div class="tbl-foot"><span>'+l.length+" tipos · "+lig.length+" ligações</span>"+
    "<span>Os traços são combinações que o Anexo 1 não prevê</span></div></div>";
  h+='<p class="note" style="margin-top:10px">'+(editavel?"Alterar abre um rascunho. Ele só entra no cálculo depois de publicado, a partir da data de vigência escolhida; obras concluídas antes dessa data não mudam.":
    "Tabela publicada pela concessionária. Só Administrador e Engenharia alteram.")+"</p>";
  return h;
}
function viewGed3738(){
  var l=items("ged3738"), lig=(cat("ged3738")&&cat("ged3738").ligacoes)||[], c=cat("ged3738");
  var q=S.q.trim().toLowerCase();
  var fil=!q?l:l.filter(function(r){ return r.atividade.toLowerCase().indexOf(q)>=0; });
  var h='<div class="phead"><div><h2>GED 3738 — consumo por atividade</h2><p class="desc">'+
    "Base anterior ao Anexo 1, mantida para consulta e para conferir obras calculadas antes da troca. Não alimenta mais o cálculo.</p></div>"+
    '<div class="actions"><input type="text" class="search" id="qBusca" placeholder="Buscar atividade" value="'+esc(S.q)+'"></div></div>';
  h+=barraRevisao("ged3738");
  h+='<p class="note" style="margin:-4px 0 14px">Tabela publicada pela concessionária, mantida somente leitura. Quando a GED for revisada, o caminho é reimportar o documento inteiro.</p>';
  if(!l.length) return h+'<div class="panel"><div class="empty"><h4>Tabela não importada</h4></div></div>';
  h+='<div class="panel"><div class="tbl-wrap"><table><thead><tr><th>Atividade</th>'+
    lig.map(function(x){ return '<th class="num" title="'+esc((x.fases||"")+" "+(x.tensao||"")+" · renda "+(x.renda||""))+'">'+esc(x.codigo)+"</th>"; }).join("")+
    "</tr></thead><tbody>"+
    fil.map(function(r){ return "<tr><td>"+esc(r.atividade)+"</td>"+lig.map(function(x){
      var v=r.consumo[x.codigo];
      return '<td class="num">'+(v===undefined?'<span style="color:var(--line-strong)">·</span>':num(v,0))+"</td>"; }).join("")+"</tr>"; }).join("")+
    '</tbody></table></div><div class="tbl-foot"><span>'+fil.length+" de "+l.length+" atividades · "+lig.length+
    " tipos de ligação</span></div></div>";
  return h;
}

/* ==========================================================================
   USUÁRIOS E REGISTRO
   ========================================================================== */
function viewUsuarios(){
  var h='<div class="phead"><div><h2>Usuários e perfis</h2>'+
    '<p class="desc">Até cinco usuários com senha e perfil de permissão, separando quem edita cadastro de quem lança e consulta obras.</p></div>'+
    (can("user.edit")&&S.usuarios.length<5?'<div class="actions"><button class="btn" id="btnNovoUser">Adicionar usuário</button></div>':"")+"</div>";
  h+='<div class="panel" style="margin-bottom:14px"><div class="tbl-wrap"><table><thead><tr><th>Nome</th><th>Usuário</th>'+
    "<th>Perfil</th><th>Situação</th><th>Criado em</th>"+(can("user.edit")?"<th></th>":"")+"</tr></thead><tbody>";
  S.usuarios.forEach(function(u,i){
    h+="<tr><td><strong>"+esc(u.nome)+'</strong></td><td class="mono">'+esc(u.login)+"</td><td>"+
      esc((PERFIS[u.perfil]||{}).nome||u.perfil)+"</td><td>"+
      (u.ativo===false?'<span class="chip">inativo</span>':'<span class="chip ok">ativo</span>')+
      '</td><td class="num" style="font-size:12px;color:var(--muted)">'+fmtDT(u.criadoEm)+"</td>"+
      (can("user.edit")?'<td style="text-align:right;white-space:nowrap"><button class="btn ghost sm" data-eu="'+i+'">Editar</button>'+
        (u._id!==S.sess.id?' <button class="btn danger sm" data-du="'+i+'">Excluir</button>':"")+"</td>":"")+"</tr>";
  });
  h+='</tbody></table></div><div class="tbl-foot"><span>'+S.usuarios.length+" de 5 usuários</span></div></div>";
  h+='<div class="panel"><div class="panel-h"><div><h3>O que cada perfil alcança</h3></div></div>'+
    '<div class="tbl-wrap"><table><thead><tr><th>Perfil</th><th>Cadastros</th><th>Tabelas normativas</th><th>Obras</th>'+
    "<th>Usuários</th><th>Registro</th></tr></thead><tbody>"+
    Object.keys(PERFIS).map(function(k){
      function m(p){ var l=PERMS[k];
        if(l.indexOf(p+".edit")>=0) return '<span class="chip ok">edita</span>';
        if(l.indexOf(p+".ler")>=0) return '<span class="chip">consulta</span>';
        return '<span style="color:var(--line-strong)">—</span>'; }
      return "<tr><td><strong>"+esc(PERFIS[k].nome)+'</strong><div class="note">'+esc(PERFIS[k].desc)+"</div></td><td>"+
        m("cad")+"</td><td>"+m("norm")+"</td><td>"+m("obra")+"</td><td>"+m("user")+"</td><td>"+m("log")+"</td></tr>"; }).join("")+
    "</tbody></table></div></div>";
  return h;
}
function viewRegistro(){
  var h='<div class="phead"><div><h2>Registro de operações</h2>'+
    '<p class="desc">Log das operações sensíveis, com identificação de quem as executou.</p></div>'+
    '<div class="actions"><button class="btn ghost" id="btnRecarregarLog">Atualizar</button></div></div>';
  if(!S.log.length) return h+'<div class="panel"><div class="empty"><h4>Nenhuma operação registrada</h4>'+
    "<p>Entradas no sistema, alterações de cadastro, de obra e de usuário aparecem aqui.</p></div></div>";
  return h+'<div class="panel"><div class="tbl-wrap"><table><thead><tr><th>Quando</th><th>Quem</th><th>Perfil</th>'+
    "<th>Operação</th><th>Detalhe</th></tr></thead><tbody>"+
    S.log.map(function(r){ return '<tr><td class="num" style="font-size:12px">'+fmtDT(r.quando)+"</td><td>"+esc(r.quem||"—")+
      "</td><td>"+esc((PERFIS[r.perfil]||{}).nome||r.perfil||"—")+"</td><td><strong>"+esc(r.acao)+
      '</strong></td><td style="color:var(--text-2)">'+esc(r.detalhe||r.alvo||"")+"</td></tr>"; }).join("")+
    '</tbody></table></div><div class="tbl-foot"><span>'+S.log.length+" operações (200 mais recentes)</span></div></div>";
}

/* ==========================================================================
   MODAIS
   ========================================================================== */
function modal(titulo,corpo,onOk,okLabel){
  var bg=el('<div class="modal-bg"><div class="modal"><div class="modal-h"><h3>'+esc(titulo)+
    '</h3><button class="linkbtn" data-x>Fechar</button></div><div class="modal-b">'+corpo+
    '</div><div class="modal-f"><button class="btn ghost" data-x>Cancelar</button>'+
    '<button class="btn" data-ok>'+esc(okLabel||"Salvar")+"</button></div></div></div>");
  document.body.appendChild(bg);
  function fecha(){ bg.remove(); }
  bg.querySelectorAll("[data-x]").forEach(function(b){ b.addEventListener("click",fecha); });
  bg.addEventListener("click",function(e){ if(e.target===bg) fecha(); });
  bg.querySelector("[data-ok]").addEventListener("click",async function(){ if(await onOk(bg)!==false) fecha(); });
  var first=bg.querySelector("input,select,textarea"); if(first) first.focus();
  return bg;
}
function formPontos(r){
  var ps=pontosDe(r);
  return '<div style="margin-top:16px;border-top:1px solid var(--line-2);padding-top:14px">'+
    '<div style="font-size:12.5px;margin-bottom:4px"><strong>Pontos de fixação</strong></div>'+
    '<p class="note" style="margin:0 0 10px">Distância a partir do topo, em milímetros, mínimo de 10. '+
    'Cada estrutura da concessionária usa o ponto que lhe corresponde. Deixe em branco os que ainda não forem usados.</p>'+
    '<div class="fgrid">'+ps.map(function(p){
      return '<div class="fld c1"><label>D'+p.n+'</label><input type="number" data-p="'+p.n+'" min="10" step="10" value="'+
        (p.d===null?"":p.d)+'">'+
        (p.d===null?"":'<div class="drv">'+(p.fora?'<span style="color:var(--alert)">além do poste</span>':"Ø "+num(p.diametro,1)+" → cinta Ø"+p.cinta)+"</div>")+
        "</div>"; }).join("")+"</div></div>";
}
function lerPontos(bg,rec){
  var d=[];
  for(var i=1;i<=QTD_PONTOS;i++){
    var inp=bg.querySelector('[data-p="'+i+'"]');
    var v=inp?inp.value:"";
    d.push(v===""?null:Number(v));
  }
  rec.distancias=d;
  return d;
}
function formCampos(defs,valores){
  return '<div class="fgrid">'+defs.map(function(d){
    var t=d[2]||"text";
    return '<div class="fld c3"><label>'+esc(d[1])+'</label><input type="'+t+'" data-f="'+d[0]+'" value="'+
      esc(valores[d[0]]===null||valores[d[0]]===undefined?"":valores[d[0]])+'"'+(t==="number"?' step="any"':"")+
      (d[3]?' maxlength="'+d[3]+'"':"")+"></div>"; }).join("")+"</div>";
}
function lerForm(bg){ var o={};
  bg.querySelectorAll("[data-f]").forEach(function(i){
    var v=i.value; if(i.type==="number") v=v===""?null:Number(v); o[i.getAttribute("data-f")]=v; });
  return o; }

/* Com "clonar", abre o formulário de inclusão já preenchido com uma cópia do
   registro: grava um registro novo e o original fica como estava. */
function editarRegistro(rota,idx,clonar){
  var cfg=TAB[rota], lista=listaTab(cfg);
  var novo=idx<0||!!clonar;
  var base=idx<0?Object.assign({},cfg.novo):JSON.parse(JSON.stringify(lista[idx]));
  var aviso=clonar?'<p class="note" style="margin:0 0 12px">Cópia de <strong>'+esc(String(lista[idx][cfg.form[1]?cfg.form[1][0]:cfg.form[0][0]]||""))+
    "</strong>. Ajuste o código e o que mudar antes de salvar; o registro original não é alterado.</p>":"";
  var bgm=modal((clonar?"Clonar registro de ":(novo?"Adicionar em ":"Editar registro de "))+cfg.t.toLowerCase(),
    aviso+formCampos(cfg.form,base)+(cfg.formExtra?cfg.formExtra(base):""),async function(bg){
    var rec=Object.assign({},base,lerForm(bg));
    if(cfg.lerExtra) cfg.lerExtra(bg,rec);
    var obrig=cfg.obrigatorio?cfg.form.filter(function(f){ return f[0]===cfg.obrigatorio; })[0]:cfg.form[0];
    if(!String(rec[obrig[0]]||"").trim()){ toast("Preencha "+obrig[1].toLowerCase()); return false; }
    if(cfg.validar){ var erro=cfg.validar(rec,novo?-1:idx,lista); if(erro){ toast(erro); return false; } }
    if(cfg.cat==="materiais"&&String(rec.codigo||"").length>12){ toast("O código aceita no máximo 12 caracteres"); return false; }
    if(cfg.cat==="concessionarias"&&rec.perfil!=="Elektro"&&(rec.constA===null||rec.constB===null)){ toast("Informe as constantes A e B"); return false; }
    if(cfg.derivar){
      if(!(Number(rec.diamBase)>Number(rec.diamTopo))){ toast("O diâmetro da base tem que ser maior que o do topo"); return false; }
      var ruim=null, alem=null;
      (rec.distancias||[]).forEach(function(d,i){
        if(d===null||d===undefined) return;
        if(!(Number(d)>=10)) ruim=ruim||("D"+(i+1));
        if(Number(d)>Number(rec.altura)*1000) alem=alem||("D"+(i+1));
      });
      if(ruim){ toast("O ponto "+ruim+" está abaixo do mínimo de 10 mm"); return false; }
      if(alem){ toast("O ponto "+alem+" passa do comprimento do poste"); return false; }
      cfg.derivar(rec);
    }
    /* Tabela normativa: vai para o rascunho e só vale publicada, com data de
       vigência. Cadastro comum: vale na hora, sem mexer em obra concluída.
       Linhas repetidas da planilha (irmãs) recebem a mesma alteração. */
    var campo=cfg.campo||"items";
    var antes=lista.slice(), irm=novo?[]:irmaosTab(cfg,antes,antes[idx]);
    var aplicar=function(arr){
      if(novo) arr.push(rec);
      else { arr[idx]=rec; irm.forEach(function(j){ if(j!==idx) arr[j]=Object.assign({},rec,cfg.manterNoIrmao?cfg.manterNoIrmao(antes[j]):{}); }); }
      if(cfg.ordenar) arr.sort(function(a,b){ return (Number(a.ordem)||1e9)-(Number(b.ordem)||1e9); });
      return arr;
    };
    if(ehNormativa(cfg.cat)){
      var ee=estruturaEmTab(cfg), velho=!novo&&ee?lerNomeEst(ee,lista[idx]).trim():"", nn=ee?lerNomeEst(ee,rec).trim():"";
      var r=abrirRascunho(cfg.cat); r[campo]=aplicar((r[campo]||[]).slice());
      toast("Alteração guardada no rascunho. Publique a revisão para valer."); render();
      if(velho&&nn&&velho!==nn) perguntarTrocaEstrutura(velho,nn);
      return;
    }
    try{ await gravarCadastro(cfg.cat,function(d){ d[campo]=aplicar((d[campo]||[]).slice()); }); }
    catch(e){ toast(falhaGravacao(e)); return false; }
    await Store.registrar(clonar?"Clonou registro":(novo?"Incluiu registro":"Alterou registro"),cfg.cat,cfg.t+" · "+String(rec[obrig[0]])+(irm.length>1?" ("+irm.length+" linhas iguais)":""));
    if(!novo&&cfg.aposAlterar){ try{ await cfg.aposAlterar(antes[idx],rec); } catch(e){ toast(falhaGravacao(e)); } }
    toast(clonar?"Registro clonado":(novo?"Registro incluído":"Registro alterado")); render();
  });
  if(cfg.aoAbrir) cfg.aoAbrir(bgm,base);
}
/* Material renomeado no cadastro: as composições, as linhas da lista e os preços de
   referência que usam a descrição antiga passam para a nova, para nada ficar
   "fora do cadastro" (ex.: parafuso M10 corrigido para M12). */
async function renomearMaterial(velho,novo){
  var de=String(velho&&velho.descricao||""), para=String(novo&&novo.descricao||"");
  if(!de||!para||de===para) return;
  /* Composição e lista são normativas. Para não ficarem com o nome antigo (o que
     trava o Salvar delas e tira o preço da lista), a troca é publicada na hora como
     revisão vigente hoje, quando a tabela não tem outra alteração pendente. Se tem,
     a troca vai para o rascunho e o sistema avisa que falta publicar (07/12/2026). */
  var rasc=[], gravou=[], publicou=[];
  var trocaRasc=function(k,fn){ var c=catTela(k), l=(c&&c.items)||[], a=JSON.stringify(l), tinha=!!rascunhoDe(k);
    var n=l.map(function(x){ x=JSON.parse(JSON.stringify(x)); fn(x); return x; });
    if(JSON.stringify(n)===a) return;
    abrirRascunho(k).items=n;
    if(tinha){ rasc.push(k); return; }
    return publicarRascunho(k,{versao:"Troca de nome: "+de+" → "+para,data:hojeISO(),atualizadoEm:new Date().toISOString(),atualizadoPor:S.sess.nome},hojeISO())
      .then(function(){ publicou.push(k); }).catch(function(e){ rasc.push(k); toast(falhaGravacao(e)); }); };
  await trocaRasc("composicao",function(x){ (x.materiais||[]).forEach(function(m){ if(m.material===de) m.material=para; }); });
  await trocaRasc("lista_modelo",function(x){ if(x.material===de) x.material=para; });
  if(items("precos_referencia").some(function(x){ return x.material===de; })){
    try{ await gravarCadastro("precos_referencia",function(d){ (d.items||[]).forEach(function(x){ if(x.material===de) x.material=para; }); }); gravou.push("precos_referencia"); }
    catch(e){ toast(falhaGravacao(e)); }
  }
  var todas=gravou.concat(publicou).concat(rasc);
  if(todas.length){ await Store.registrar("Renomeou material","materiais",de+" → "+para+" (também em "+todas.map(function(k){ return NOME_TABELA[k]||k; }).join(", ")+")");
    toast("Descrição trocada também em "+todas.map(function(k){ return NOME_TABELA[k]||k; }).join(", ")+(rasc.length?". Publique a revisão de "+rasc.map(function(k){ return NOME_TABELA[k]||k; }).join(" e ")+" para valer.":"")); render(); }
}
/* Mensagem quando o servidor não grava: a alteração volta na tela, para não parecer salva. */
function falhaGravacao(e){
  var m=String(e&&e.message||e||"");
  if(/sess|401|login/i.test(m)) return "Não foi gravado: a sua sessão terminou. Entre de novo e repita a alteração.";
  return "Não foi gravado ("+m+"). A tela voltou ao que está no banco; tente de novo.";
}
function excluirRegistro(rota,idx){
  var cfg=TAB[rota], lista=listaTab(cfg), r=lista[idx];
  modal("Excluir registro","<p>Excluir <strong>"+esc(String(r[cfg.obrigatorio||cfg.form[0][0]]))+"</strong> de "+esc(cfg.t.toLowerCase())+
    '?</p><p class="note">A operação fica registrada no log com o seu usuário.</p>',async function(){
    var campo=cfg.campo||"items";
    var irm=irmaosTab(cfg,lista,r); if(!irm.length) irm=[idx];
    var tirar=function(arr){ return (arr||[]).filter(function(_,j){ return irm.indexOf(j)<0; }); };
    if(ehNormativa(cfg.cat)){
      var ra=abrirRascunho(cfg.cat); ra[campo]=tirar(ra[campo]);
      toast("Exclusão guardada no rascunho. Publique a revisão para valer."); render(); return;
    }
    try{ await gravarCadastro(cfg.cat,function(d){ d[campo]=tirar(d[campo]); }); }
    catch(e){ toast(falhaGravacao(e)); return false; }
    await Store.registrar("Excluiu registro",cfg.cat,cfg.t+" · "+String(r[cfg.obrigatorio||cfg.form[0][0]]));
    toast("Registro excluído"); render();
  },"Excluir");
}
function editarUsuario(i){
  var novo=i<0, u=novo?{nome:"",login:"",perfil:"projetista",ativo:true}:Object.assign({},S.usuarios[i]);
  var corpo='<div class="fgrid">'+
    '<div class="fld c3"><label>Nome completo</label><input type="text" data-f="nome" value="'+esc(u.nome)+'"></div>'+
    '<div class="fld c3"><label>Usuário</label><input type="text" data-f="login" value="'+esc(u.login)+'"></div>'+
    '<div class="fld c3"><label>Perfil</label><select data-f="perfil">'+
      Object.keys(PERFIS).map(function(k){ return '<option value="'+k+'"'+(u.perfil===k?" selected":"")+">"+esc(PERFIS[k].nome)+"</option>"; }).join("")+
      "</select></div>"+
    '<div class="fld c3"><label>Situação</label><select data-f="ativo"><option value="1"'+(u.ativo!==false?" selected":"")+
      '>Ativo</option><option value="0"'+(u.ativo===false?" selected":"")+">Inativo</option></select></div>"+
    '<div class="fld c6"><label>'+(novo?"Senha":"Nova senha (deixe em branco para manter)")+
      '</label><input type="password" data-f="senha"></div></div>';
  modal(novo?"Adicionar usuário":"Editar usuário",corpo,async function(bg){
    var v={}; bg.querySelectorAll("[data-f]").forEach(function(x){ v[x.getAttribute("data-f")]=x.value; });
    if(!v.nome.trim()||!v.login.trim()){ toast("Nome e usuário são obrigatórios"); return false; }
    if(novo&&v.senha.length<6){ toast("A senha precisa de pelo menos 6 caracteres"); return false; }
    var rec={ _id:novo?uid():u._id, nome:v.nome.trim(), login:v.login.trim().toLowerCase(),
              perfil:v.perfil, ativo:v.ativo==="1", criadoEm:u.criadoEm||new Date().toISOString() };
    if(v.senha) rec.senha=v.senha;
    try{
      var salvo=await Store.salvarUsuario(rec);
      if(novo) S.usuarios.push(salvo); else S.usuarios[i]=salvo;
    }catch(e){ toast(e.message); return false; }
    toast(novo?"Usuário criado":"Usuário alterado");
    if(can("log.ler")) await lerLog();
    render();
  });
}

/* ==========================================================================
   RENDER
   ========================================================================== */
/* Botão que precisa agir antes de o campo perder o foco.

   Sair de um campo redesenha a tela, e isso acontece entre o apertar e o soltar
   do botão: no clique o elemento já foi substituído e nada acontece. Agindo no
   mousedown o botão responde antes. O clique continua ligado para teclado e
   para quem aciona por script, e a janela de tempo evita a ação dobrada. */
var ultimoAcionamento={chave:"",quando:0};
function aoAcionar(el,fn,chave){
  var k=chave||el.id||el.getAttribute("data-aba")||el.textContent||"";
  var h=function(e){
    var agora=Date.now();
    // Só ignora a repetição do mesmo botão; outro botão age normalmente.
    if(ultimoAcionamento.chave===k&&agora-ultimoAcionamento.quando<350) return;
    ultimoAcionamento={chave:k,quando:agora};
    if(e.preventDefault) e.preventDefault();
    fn(e);
  };
  el.addEventListener("mousedown",h);
  el.addEventListener("click",h);
}

/* Trocar o HTML tira o foco do campo que estava aberto, e isso dispara o blur,
   que chama render de novo no meio da troca. A trava abaixo faz a chamada de
   dentro ser ignorada: quem está desenhando já vai mostrar o estado mais novo. */
var desenhando=false;
function render(){
  if(desenhando) return;
  desenhando=true;
  var rol=lerRolagem();
  try{ desenhar(); } finally { desenhando=false; }
  voltarRolagem(rol);
  ajustarTopo();
}
/* A tela é redesenhada a cada alteração. As tabelas com rolagem própria (Pontos,
   Vãos...) voltavam para a primeira linha; agora ficam onde estavam (homologação 11/12).
   Cada tabela é achada pelo título do quadro e pela ordem dentro dele. */
function chavesRolagem(){
  var vistos={};
  return Array.prototype.map.call(document.querySelectorAll(".tbl-wrap"),function(e){
    var pn=e.closest?e.closest(".panel"):null, h=pn?pn.querySelector("h3"):null;
    var t=(h?h.textContent:"").split(" · ")[0].trim(), n=vistos[t]=(vistos[t]||0)+1;
    return {k:t+"#"+n, e:e};
  });
}
function lerRolagem(){
  try{
    var r={tela:S.route+"|"+(S.rascunho&&S.rascunho._id||""), y:window.pageYOffset||0, x:{}};
    chavesRolagem().forEach(function(c){ if(c.e.scrollTop||c.e.scrollLeft) r.x[c.k]=[c.e.scrollTop,c.e.scrollLeft]; });
    return r;
  }catch(e){ return null; }
}
function voltarRolagem(r){
  try{
    if(!r||r.tela!==S.route+"|"+(S.rascunho&&S.rascunho._id||"")) return;
    chavesRolagem().forEach(function(c){ var v=r.x[c.k]; if(v){ c.e.scrollTop=v[0]; c.e.scrollLeft=v[1]; } });
    if(Math.abs((window.pageYOffset||0)-r.y)>1) window.scrollTo(0,r.y);
  }catch(e){}
}
/* Escolha da concessionária antes de ver ou criar obras: as tabelas e as
   contas mudam com ela. Usuários e registro não dependem dela. */
var ROTAS_SEM_CONCESSIONARIA=["usuarios","registro"];
function viewEscolhaConcessionaria(){
  var l=concessionariasAtivas();
  var h='<div class="phead"><div><h2>Escolha a concessionária</h2>'+
    '<p class="desc">As obras, as tabelas e as contas mudam conforme a concessionária. A obra criada fica presa a ela.</p></div></div>';
  if(!l.length) return h+'<div class="panel"><div class="empty"><h4>Nenhuma concessionária cadastrada</h4></div></div>';
  return h+'<div class="conc-grid">'+l.map(function(c){
    var n=S.obras.filter(function(o){ return o.concessionaria===c.nome; }).length;
    return '<button class="conc-card" data-conc="'+esc(c.nome)+'"><span class="nome">'+esc(c.nome)+"</span>"+
      '<span class="grupo">'+esc(c.grupo||"")+"</span>"+
      '<span class="norma">'+esc(c.gedVigente?(/^\d+$/.test(c.gedVigente)?"GED "+c.gedVigente:c.gedVigente):"")+"</span>"+
      '<span class="n">'+n+" obra"+(n===1?"":"s")+"</span></button>"; }).join("")+"</div>";
}
function desenhar(){
  var app=document.getElementById("app");
  if(!S.ready){ app.innerHTML='<div class="loading">Carregando…</div>'; return; }
  if(!S.sess){ app.innerHTML=viewLogin(); ligarLogin(); return; }
  var corpo="";
  if(!S.concessionaria&&!S.rascunho&&ROTAS_SEM_CONCESSIONARIA.indexOf(S.route)<0&&concessionariasAtivas().length){
    app.innerHTML='<div class="shell">'+viewRail()+'<div class="main">'+viewTop()+'<div class="content">'+viewEscolhaConcessionaria()+"</div></div></div>";
    ligarEventos(); return;
  }
  switch(S.route){
    case "painel": corpo=viewPainel(); break;
    case "obras": corpo=viewObras(); break;
    case "folha": corpo=viewFolha(); break;
    case "topologia": corpo=viewTopologia(); break;
    case "queda": corpo=viewQueda(); break;
    case "esforco": corpo=viewEsforco(); break;
    case "cintasobra": corpo=viewCintasObra(); break;
    case "lista": corpo=viewLista(); break;
    case "custos": corpo=viewCustos(); break;
    case "tags": corpo=viewTags(); break;
    case "cronograma": corpo=viewCronograma(); break;
    case "documentos": corpo=viewDocumentos(); break;
    case "modelos_documentos": corpo=viewModelosDocumentos(); break;
    case "validacao": corpo=viewValidacao(); break;
    case "custos_padrao": corpo=viewCustosPadrao(); break;
    case "lista_apoio": corpo=viewListaApoio(); break;
    case "usuarios": corpo=can("user.ler")?viewUsuarios():'<div class="empty"><h4>Sem permissão</h4></div>'; break;
    case "registro": corpo=can("log.ler")?viewRegistro():'<div class="empty"><h4>Sem permissão</h4></div>'; break;
    case "cabos": corpo=viewCabos(); break;
    case "cintas": corpo=viewCintas(); break;
    case "anexo1": corpo=viewAnexo1(); break;
    case "ged3738": corpo=viewGed3738(); break;
    default: corpo=TAB[S.route]?viewTabela(S.route):viewPainel();
  }
  app.innerHTML='<div class="shell">'+viewRail()+'<div class="main">'+viewTop()+'<div class="content">'+corpo+"</div></div></div>";
  ligarEventos();
  // Trocou de tela com a auditoria aberta: ela era da tela anterior.
  if(S.aud&&S.aud.aba!==S.route) fecharAuditoria();
}

async function irPara(destino){
  S.route=destino; S.q="";
  MENU.forEach(function(g){ if(g.itens.some(function(i){ return i.r===destino; })) S.grupos[g.grp]=true; });
  if(destino==="registro"){ await lerLog(); }
  render();
}
/* Põe o foco no campo que o Enter escolheu, depois que a tela foi redesenhada. */
function focarGuardado(){
  if(S.focoSeq){
    S.focoSeq=false;
    var sq=document.getElementById("seqVaos");
    if(sq){ sq.focus(); try{ sq.setSelectionRange(sq.value.length,sq.value.length); }catch(e){} }
  }
  var fg=S.focoGrade;
  if(fg){
    S.focoGrade=null;
    var cel=document.querySelector('[data-g="'+fg.g+'"][data-i="'+fg.i+'"][data-k="'+fg.k+'"]');
    if(cel&&!cel.disabled){ cel.focus(); if(cel.select) try{ cel.select(); }catch(e){} }
  }
  var k=S.focoCampo;
  if(!k) return;
  S.focoCampo=null;
  var alvo=(k==="__salvar")?document.getElementById("btnSalvar")
                           :document.querySelector('.sect-b [data-k="'+k+'"]:not([disabled])');
  if(!alvo||alvo.disabled) return;
  alvo.focus();
  if(alvo.select) try{ alvo.select(); }catch(e){}
}

function ligarEventos(){
  document.querySelectorAll(".rail .grp").forEach(function(gh){
    gh.addEventListener("click",function(){
      var nome=gh.getAttribute("data-grp"), g=grupoPorNome(nome);
      if(!g) return;
      S.grupos[nome]=!grupoAberto(g);
      render();
    });
  });
  document.querySelectorAll(".rail a").forEach(function(a){
    a.addEventListener("click",async function(){
      var destino=a.getAttribute("data-r");
      if(emObra()&&folhaAlterada()){
        confirmarSaida(function(){ irPara(destino); });
        return;
      }
      fecharFolha();
      irPara(destino);
    });
  });
  document.querySelectorAll("[data-conc]").forEach(function(b){
    b.addEventListener("click",function(){ lembrarConcessionaria(b.getAttribute("data-conc")); render(); }); });
  var btc=document.getElementById("btnTrocarConc");
  if(btc) btc.addEventListener("click",function(){
    var n=Object.keys(S.rascunhoTab).length;
    var trocar=function(){ S.rascunhoTab={}; lembrarConcessionaria(null); render(); };
    if(n) modal("Trocar de concessionária","<p>Há alterações não publicadas em "+n+" tabela"+(n>1?"s":"")+". Elas serão perdidas.</p>",trocar,"Trocar");
    else trocar();
  });
  var sair=document.getElementById("btnSair");
  if(sair) sair.addEventListener("click",async function(){ await Store.sair(); S.sess=null; S.route="painel"; render(); });

  var q=document.getElementById("qBusca");
  if(q) q.addEventListener("input",function(){
    S.q=q.value; var pos=q.selectionStart; render();
    var n=document.getElementById("qBusca"); if(n){ n.focus(); n.setSelectionRange(pos,pos); } });

  var nova=document.getElementById("btnNovaObra");
  if(nova) nova.addEventListener("click",async function(){
    if(!S.concessionaria) return toast("Escolha a concessionária antes de criar a obra");
    var o=Object.assign({_id:uid(),criadoEm:new Date().toISOString(),criadoPor:S.sess.nome},PADROES,
      {concessionaria:S.concessionaria,status:"andamento"});
    /* A empreiteira costuma ser sempre a mesma, então já vem preenchida da obra
       anterior. O usuário pode trocar qualquer campo depois. */
    var fonte=null, melhor="";
    S.obras.forEach(function(x){
      if(!x.empreiteira) return;
      var q=x.atualizadoEm||x.criadoEm||"";
      if(!fonte||q>melhor){ fonte=x; melhor=q; }
    });
    if(fonte) FD.forEach(function(s){
      if(s.id!=="empreiteira") return;
      s.campos.forEach(function(c){ if(fonte[c.k]!==undefined&&fonte[c.k]!=="") o[c.k]=fonte[c.k]; });
    });
    if(fonte&&fonte.logoEmp) o.logoEmp=fonte.logoEmp;
    try{ await Store.salvarObra(o); }catch(e){ return toast(e.message); }
    S.obras.push(o);
    await Store.registrar("Criou obra",o._id,"Nova obra");
    abrirFolha(o._id); render();
  });
  document.querySelectorAll("[data-obra]").forEach(function(b){
    b.addEventListener("click",function(){ abrirFolha(b.getAttribute("data-obra")); render(); }); });
  document.querySelectorAll("[data-del-obra]").forEach(function(b){
    b.addEventListener("click",function(){
      var id=b.getAttribute("data-del-obra"), o=null;
      S.obras.forEach(function(x){ if(x._id===id) o=x; });
      modal("Excluir obra","<p>Excluir <strong>"+esc(o.empreendimento||"(sem nome)")+"</strong> e a folha de dados associada?</p>",async function(){
        try{ await Store.excluirObra(id); }catch(e){ toast(e.message); return false; }
        S.obras=S.obras.filter(function(x){ return x._id!==id; });
        await Store.registrar("Excluiu obra",id,o.empreendimento||"");
        toast("Obra excluída"); render();
      },"Excluir");
    });
  });
  /* Concluir: a obra passa a calcular com as tabelas vigentes neste momento e
     fica só leitura. Reabrir é do administrador e mantém a base da conclusão
     até a obra ser concluída de novo. */
  var bcon=document.getElementById("btnConcluir");
  if(bcon) aoAcionar(bcon,function(){
    var o=S.rascunho; if(!o) return;
    var pend=validarObra(o).filter(function(e){ return e.tipo==="obrigatorio"; }).length, hoje=hojeISO();
    modal("Concluir obra",
      "<p>A obra será concluída em <strong>"+esc(dataBR(hoje))+"</strong>. O cálculo fica preso às tabelas vigentes neste momento "+
      "e não muda mais quando elas forem revisadas. A obra fica só leitura; só o administrador pode reabrir.</p>"+
      (folhaAlterada()?'<p class="note">As alterações ainda não salvas serão gravadas junto.</p>':"")+
      (pend?'<p class="chip warn" style="display:inline-block;margin-top:8px">'+pend+" campo"+(pend>1?"s":"")+" obrigatório"+(pend>1?"s":"")+" ainda em branco</p>":""),
      async function(){
        var antes={status:o.status,dataConclusao:o.dataConclusao,concluidaEm:o.concluidaEm,concluidaPor:o.concluidaPor,baseReaberta:o.baseReaberta};
        o.status="concluida"; o.dataConclusao=hoje; o.concluidaEm=new Date().toISOString(); o.concluidaPor=S.sess.nome; delete o.baseReaberta;
        var ok=await salvarFolha();
        if(!ok){ Object.keys(antes).forEach(function(k){ if(antes[k]===undefined) delete o[k]; else o[k]=antes[k]; }); render(); return false; }
        await Store.registrar("Concluiu obra",o._id,(o.empreendimento||"")+" · "+dataBR(hoje));
        render();
      },"Concluir");
  },"concluir");
  var brea=document.getElementById("btnReabrir");
  if(brea) aoAcionar(brea,function(){
    var o=S.rascunho; if(!o) return;
    modal("Reabrir obra",
      "<p>A obra volta a ser editável. Até ser concluída de novo, continua calculando com as tabelas de <strong>"+
      esc(dataBR(o.dataConclusao))+"</strong>. Na nova conclusão, passa para as tabelas vigentes naquele momento.</p>",
      async function(){
        var antes={status:o.status,dataConclusao:o.dataConclusao,concluidaEm:o.concluidaEm,concluidaPor:o.concluidaPor,baseReaberta:o.baseReaberta};
        o.baseReaberta={data:o.dataConclusao,instante:o.concluidaEm||null};
        o.status="andamento"; delete o.dataConclusao; delete o.concluidaEm; delete o.concluidaPor;
        var ok=await salvarFolha();
        if(!ok){ Object.keys(antes).forEach(function(k){ if(antes[k]===undefined) delete o[k]; else o[k]=antes[k]; }); render(); return false; }
        await Store.registrar("Reabriu obra",o._id,o.empreendimento||"");
        render();
      },"Reabrir");
  },"reabrir");
  var volta=document.getElementById("btnVoltar");
  if(volta) volta.addEventListener("click",function(){
    confirmarSaida(function(){ S.route="obras"; render(); }); });

  /* Auditoria de cálculo da tela aberta. No cadastro de cintas ela parte da
     bitola e da distância que estão na calculadora. */
  var bau=document.getElementById("btnAuditoria");
  if(bau) aoAcionar(bau,function(){
    if(S.route==="cintas"){
      var cb=document.getElementById("ciB"), cd=document.getElementById("ciD");
      abrirAuditoria("cintas",cb?cb.value:null,cd?cd.value:null);
    } else abrirAuditoria(S.route,null,null);
  });

  // abas da obra — o rascunho segue aberto, não precisa confirmar nada
  document.querySelectorAll("[data-aba]").forEach(function(b){
    // Com o painel congelado dá para trocar de aba rolado: a aba nova abre do começo.
    aoAcionar(b,function(){ var nova=b.getAttribute("data-aba"), mudou=nova!==S.route; S.route=nova; render(); if(mudou){ window.scrollTo(0,0); ajustarTopo(); } });
  });

  // grades de topologia
  /* Adicionar e Excluir agem no mousedown: com o cursor numa célula, o clique
     comum se perdia no redesenho que a saída da célula provoca. */
  document.querySelectorAll("[data-add]").forEach(function(b){
    aoAcionar(b,function(){
      var o=S.rascunho, chave=b.getAttribute("data-add");
      if(!o) return;
      o[chave]=o[chave]||[];
      if(chave==="trafos") o[chave].push({id:proximoId(o[chave],"T"),ponto:"",potencia:""});
      else if(chave==="pontos") o[chave].push({id:proximoId(o[chave],""),consT1:0,consT2:0,lumT1:0,lumT2:0,cargaEspecial:0});
      else if(chave==="circuitosSub") o[chave].push({nome:"",comprimento:"",quantidade:1,fase:"",neutro:""});
      else{
        // O vão novo continua do anterior: mesmo trafo, classificação e bitola, saindo de onde o último chegou.
        var ult=o[chave][o[chave].length-1];
        // Bitola em branco é automática: o cabo secundário da folha (homologação 11/12).
        var clA=ult&&ult.classificacao&&ult.classificacao!=="M"?ult.classificacao:"S";
        o[chave].push(ult?{trafo:ult.trafo||"",de:ult.para||"",para:"",comprimento:"",classificacao:clA,bitola:clA==="S"||clA==="P"||clA==="IP"?"auto":""}
                        :{trafo:(o.trafos&&o.trafos[0]&&o.trafos[0].id)||"",de:"",para:"",comprimento:"",classificacao:"S",bitola:"auto"});
      }
      marcarSujo(); render();
    },"add-"+b.getAttribute("data-add"));
  });
  var bsq=document.getElementById("btnSeqVaos"), isq=document.getElementById("seqVaos");
  var rodarSeq=function(){
    var o=S.rascunho; if(!o||!isq) return;
    var r=gerarVaosSequencia(o,isq.value);
    if(r.erro) return toast(r.erro);
    if(!r.novos) return toast(r.repetidos?"Esses vãos já existem.":"Nenhum vão gerado.");
    toast(r.novos+" vão"+(r.novos>1?"s":"")+" gerado"+(r.novos>1?"s":"")+(r.repetidos?", "+r.repetidos+" já existia"+(r.repetidos>1?"m":""):"")+". Falta só o comprimento, na grade de Pontos.");
    S.seqTexto="";
    // O comprimento é digitado nos Pontos: o foco vai para o ponto onde o primeiro vão novo chega.
    var AVs=arvoreVaos(o), alvo=null; Object.keys(AVs.chegada).forEach(function(pid){ if(AVs.chegada[pid]===r.primeiro) alvo=pid; });
    var ip=-1; (o.pontos||[]).forEach(function(p,j){ if(ip<0&&String(p.id)===alvo) ip=j; });
    S.focoGrade=ip>=0?{g:"pontos",i:String(ip),k:"compVao"}:(AVs.extra[r.primeiro]?{g:"trechos",i:String(r.primeiro),k:"comprimento"}:null);
    marcarSujo(); render();
  };
  if(bsq) aoAcionar(bsq,rodarSeq,"seqvaos");
  if(isq){
    isq.addEventListener("input",function(){ S.seqTexto=isq.value; });
    isq.addEventListener("keydown",function(e){ if(e.key==="Enter"){ e.preventDefault(); S.seqTexto=isq.value; rodarSeq(); } });
  }
  document.querySelectorAll("[data-del]").forEach(function(b){
    aoAcionar(b,function(){
      var o=S.rascunho, chave=b.getAttribute("data-del"), i=Number(b.getAttribute("data-i"));
      if(!o||!o[chave]) return;
      var alvo=o[chave][i];
      if(chave==="pontos"&&alvo){
        var usado=(o.trechos||[]).some(function(t){ return String(t.de)===String(alvo.id)||String(t.para)===String(alvo.id); })
               || (o.trafos||[]).some(function(t){ return String(t.ponto)===String(alvo.id); });
        if(usado) return toast("O ponto "+alvo.id+" está em uso em um trecho ou transformador");
      }
      if(chave==="trafos"&&alvo){
        var comTrecho=(o.trechos||[]).some(function(t){ return String(t.trafo)===String(alvo.id); });
        if(comTrecho) return toast("O transformador "+alvo.id+" ainda tem trechos ligados a ele");
      }
      o[chave].splice(i,1); marcarSujo(); render();
    },"del-"+b.getAttribute("data-del")+"-"+b.getAttribute("data-i"));
  });
  /* Inserir linha abaixo (Pontos e Trechos, homologação 11/12). */
  document.querySelectorAll("[data-ins]").forEach(function(b){
    aoAcionar(b,function(){
      var o=S.rascunho, chave=b.getAttribute("data-ins"), i=Number(b.getAttribute("data-i"));
      if(!o||!o[chave]) return;
      var base=o[chave][i]||{}, novo;
      if(chave==="pontos") novo={id:proximoId(o.pontos,""),consT1:0,consT2:0,lumT1:0,lumT2:0,cargaEspecial:0};
      else { var clI=base.classificacao&&base.classificacao!=="M"?base.classificacao:"S";
        novo={trafo:base.trafo||"",de:base.para||"",para:"",comprimento:"",classificacao:clI,bitola:clI==="S"||clI==="P"||clI==="IP"?"auto":""}; }
      o[chave].splice(i+1,0,novo);
      S.focoGrade={g:chave,i:String(i+1),k:chave==="pontos"?"id":"para"};
      marcarSujo(); render();
    },"ins-"+b.getAttribute("data-ins")+"-"+b.getAttribute("data-i"));
  });
  document.querySelectorAll("[data-g]").forEach(function(inp){
    var ev=(inp.tagName==="SELECT")?"change":"input";
    inp.addEventListener(ev,function(){
      var o=S.rascunho; if(!o) return;
      var chave=inp.getAttribute("data-g"), i=Number(inp.getAttribute("data-i")), k=inp.getAttribute("data-k");
      var v=inp.value;
      if(inp.type==="number") v=v===""?"":Number(v);
      // Vem do ponto e Comprimento nos Pontos gravam no vão que chega no ponto.
      if(chave==="pontos"&&(k==="vemDe"||k==="compVao")){
        var rv=ajustarVaoDoPonto(o,i,k,v);
        if(rv.erro){ toast(rv.erro); render(); return; }
        // Digitando o comprimento, a tela só é redesenhada ao sair da célula (o vão novo já
        // existe na próxima tecla, então não duplica).
        marcarSujo(); if(ev==="change") render();
        return;
      }
      o[chave][i][k]=v;
      if(inp.getAttribute("data-destaque")) inp.classList.toggle("tem-valor",Number(v)>0);
      if(ev==="change") render();
      else marcarSujo();
    });
    /* Sair da célula redesenha a grade; a célula para onde o foco ia é
       devolvida depois, senão o que se digita a seguir cai no vazio. */
    inp.addEventListener("blur",function(e){
      if(inp.tagName==="SELECT") return;
      var indo=e&&e.relatedTarget;
      if(indo&&indo.getAttribute&&indo.getAttribute("data-g"))
        S.focoGrade={g:indo.getAttribute("data-g"),i:indo.getAttribute("data-i"),k:indo.getAttribute("data-k")};
      if(indo&&indo.id==="seqVaos") S.focoSeq=true;
      render();
    });
  });

  ligarCustos();
  ligarTags();
  ligarListaApoio();
  ligarCronograma();
  ligarDocumentos();
  ligarModelosDocumentos();
  var bx=document.getElementById("btnExcel"); if(bx) bx.addEventListener("click",exportarExcelObra);
  var bpa=document.getElementById("btnPdfAba"); if(bpa) bpa.addEventListener("click",imprimirAbaObra);
  var ctc=document.getElementById("chkQuedaTC");
  if(ctc) ctc.addEventListener("change",function(){ S.quedaTC=ctc.checked; try{ localStorage.setItem("gpo.quedaTC",S.quedaTC?"1":"0"); }catch(e){} render(); });
  document.querySelectorAll("[data-imp-trafo]").forEach(function(b){ b.addEventListener("click",function(){ if(S.rascunho) imprimirQuedaObra(S.rascunho,b.getAttribute("data-imp-trafo")); }); });
  var fpq=document.querySelector("[data-fpq]");
  if(fpq) fpq.addEventListener("change",function(){ if(!S.rascunho) return; S.rascunho.fpCabos=fpq.value; render(); });
  var bie=document.getElementById("btnImpEsforco"); if(bie) bie.addEventListener("click",function(){ if(S.rascunho) imprimirEsforcoObra(S.rascunho); });
  document.querySelectorAll("[data-ir-aba]").forEach(function(b){ b.addEventListener("click",function(){ S.route=b.getAttribute("data-ir-aba"); render(); }); });
  var bcp=document.getElementById("btnCustosPadrao"); if(bcp) bcp.addEventListener("click",salvarCustosPadrao);

  /* Lista de materiais: o que mostrar, ajuste manual e origem de cada quantidade. */
  document.querySelectorAll("[data-ui]").forEach(function(sel){
    sel.addEventListener("change",function(){ S[sel.getAttribute("data-ui")]=sel.value; render(); }); });
  document.querySelectorAll("[data-ajuste]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var o=S.rascunho, it=o?calcularLista(o).linhas[Number(inp.getAttribute("data-ajuste"))]:null;
      if(!o||!it) return;
      o.lista=o.lista||{}; o.lista.ajustes=o.lista.ajustes||{};
      if(inp.value===""||isNaN(Number(inp.value))) delete o.lista.ajustes[it.material];
      else o.lista.ajustes[it.material]=Number(inp.value);
      render();
    });
  });
  document.querySelectorAll("[data-origem]").forEach(function(b){
    b.addEventListener("click",function(){ abrirOrigem(Number(b.getAttribute("data-origem"))); }); });

  /* Parâmetros do esforço mecânico, gravados na própria obra. */
  document.querySelectorAll("[data-mec]").forEach(function(sel){
    sel.addEventListener("change",function(){
      var o=S.rascunho; if(!o) return;
      var k=sel.getAttribute("data-mec"), v=sel.value;
      if(k==="alturaPostePrim"||k==="alturaPosteSec") v=v===""?"":Number(v);
      o[k]=v;
      render();
    });
  });

  var bs=document.getElementById("btnSalvar");
  if(bs) aoAcionar(bs,async function(){
    if(bs.disabled) return;
    render(); await salvarFolha(); render(); });
  var bd=document.getElementById("btnDescartar");
  if(bd) bd.addEventListener("click",function(){
    modal("Descartar alterações","<p>As alterações feitas desde a última gravação serão perdidas.</p>",function(){
      S.rascunho=JSON.parse(S.original); render();
    },"Descartar"); });

  document.querySelectorAll(".sect-h").forEach(function(hd){
    hd.addEventListener("click",function(e){ if(e.target.closest("input,select")) return; hd.parentNode.classList.toggle("closed"); }); });

  document.querySelectorAll(".sect-b [data-k]").forEach(function(inp){
    var ev=(inp.tagName==="SELECT")?"change":"input";
    inp.addEventListener(ev,function(){
      var o=S.rascunho;
      if(!o) return;
      var k=inp.getAttribute("data-k"), v=inp.value;
      if(inp.getAttribute("data-data")){
        // Data digitada: vai pondo as barras e grava em AAAA-MM-DD.
        var pos=inp.selectionStart, antes=v;
        v=mascaraData(v);
        if(v!==antes){ inp.value=v; try{ inp.setSelectionRange(pos+(v.length-antes.length),pos+(v.length-antes.length)); }catch(e){} }
        o[k]=dataISO(v);
      } else {
        if(inp.type==="number") v=v===""?"":Number(v);
        o[k]=v;
      }
      var ehMunicipio=(k==="municipio"||k==="municipioCli"||k==="munEmp");
      if(ehMunicipio) sincronizarDerivados(o);
      /* Município virou campo de digitação. Escolher da lista de sugestões não
         dispara "change" em todo navegador, então quando o nome digitado bate
         com um do cadastro a tela é redesenhada na hora, para as constantes
         aparecerem sem precisar sair do campo. */
      if(ehMunicipio&&municipioInfo(v)){ S.focoCampo=k; render(); return; }
      if(ev==="change"){ render(); }
      else{
        var pend=validarObra(o), barra=document.querySelector(".consist .bar i");
        var tc=totalCampos(o);
        if(barra) barra.style.width=Math.round((tc-pend.filter(function(e){return e.tipo==="obrigatorio";}).length)/tc*100)+"%";
        var bar=document.querySelector(".salvabar");
        if(bar&&!bar.classList.contains("sujo")){
          bar.classList.add("sujo");
          bar.querySelector(".estado").innerHTML='<span class="ponto"></span>Alterações não salvas';
          bar.querySelectorAll("button").forEach(function(b){ b.disabled=false; });
        }
      }
    });
    inp.addEventListener("blur",function(e){
      if(inp.tagName==="SELECT") return;
      /* Sair de um campo redesenha a tela para atualizar os painéis derivados,
         e o redesenho troca o campo que acabou de receber o foco. Sem isto,
         quem sai de um campo clicando no seguinte digita no vazio. Guardamos
         para onde o foco estava indo e o devolvemos depois do redesenho. */
      var indo=e&&e.relatedTarget;
      if(indo&&indo.getAttribute&&indo.getAttribute("data-k"))
        S.focoCampo=indo.getAttribute("data-k");
      // Campo numérico não formata, mas precisa redesenhar os painéis derivados.
      if(inp.type==="number"){ render(); return; }
      var o=S.rascunho; if(!o) return;
      var k=inp.getAttribute("data-k"), def=null;
      FD.forEach(function(s){ s.campos.forEach(function(c){ if(c.k===k) def=c; }); });
      if(def&&def.fmt){
        var formatado=aplicarFormato(def,o[k],o);
        if(formatado!==o[k]){ o[k]=formatado; inp.value=formatado; }
      }
      render();
    });

    /* Enter anda para o campo seguinte, como o Tab. Quem preenche a folha
       inteira no teclado não precisa trocar de tecla no meio.

       Sair do campo redesenha a tela, o que apagaria o foco recém-posto. Por
       isso guardamos para onde ir e o foco é devolvido depois do redesenho. */
    inp.addEventListener("keydown",function(e){
      if(e.key!=="Enter"||e.shiftKey) return;
      if(inp.tagName==="TEXTAREA") return;
      e.preventDefault();
      var campos=Array.prototype.slice.call(
        document.querySelectorAll(".sect-b [data-k]:not([disabled])"));
      var alvo=campos[campos.indexOf(inp)+1];
      S.focoCampo=alvo?alvo.getAttribute("data-k"):"__salvar";
      /* Sair do campo dispara o redesenho, e redesenhar no meio do evento de
         teclado quebra o DOM. Por isso o blur só acontece depois que o evento
         termina; o foco é posto no fim do redesenho. */
      setTimeout(function(){ inp.blur(); if(S.focoCampo) focarGuardado(); },0);
    });
  });
  focarGuardado();

  /* Logo da folha timbrada: a imagem é reduzida e guardada na própria obra. */
  document.querySelectorAll("[data-img]").forEach(function(inp){
    inp.addEventListener("change",function(){
      var f=inp.files&&inp.files[0], k=inp.getAttribute("data-img"), o0=S.rascunho;
      if(!f) return;
      if(inp.getAttribute("data-img-pdf")&&ehPdf(f)){
        toast("Abrindo o PDF...");
        return abrirPdf(f,function(doc,erro){
          if(!doc) return toast(erro);
          escolherPaginasPdf(doc,f.name,function(pags){
            if(pags.length>1) toast("Convertendo "+pags.length+" páginas...");
            paginasPdfEmImagens(doc,pags,function(urls,erro2){
              doc.destroy();
              if(!urls) return toast(erro2);
              var o=S.rascunho; if(!o||o!==o0) return;
              o[k]=urls.join("\n"); o[k+"Pdf"]="PDF "+f.name+", "+(pags.length===1?"página "+pags[0]:"páginas "+pags.join(", "));
              render();
            });
          });
        });
      }
      if(!/^image\//.test(f.type||"")) return toast(inp.getAttribute("data-img-pdf")?"Escolha uma imagem PNG ou JPG, ou um PDF.":"Escolha uma imagem PNG ou JPG.");
      // Logo: até 900 × 300. Figuras do Anexo 3: até 1000 × 1000, em JPEG, para a obra não pesar.
      var ehLogo=k==="logoEmp";
      reduzirImagem(f,ehLogo?900:1000,ehLogo?300:1000,function(url){
        if(!url) return toast("Não foi possível ler essa imagem.");
        var o=S.rascunho; if(!o||o!==o0) return;
        o[k]=url; if(o[k+"Pdf"]) o[k+"Pdf"]=""; render();
      },!ehLogo);
    });
  });
  document.querySelectorAll("[data-img-tirar]").forEach(function(b){
    b.addEventListener("click",function(){ var o=S.rascunho, k=b.getAttribute("data-img-tirar"); if(!o) return; o[k]=""; if(o[k+"Pdf"]) o[k+"Pdf"]=""; render(); });
  });

  /* Repete os dados da empreiteira da obra gravada mais recentemente. */
  var bre=document.getElementById("btnRepetirEmp");
  if(bre) bre.addEventListener("click",function(){
    var o=S.rascunho; if(!o) return;
    var campos=["logoEmp"]; FD.forEach(function(s){ if(s.id==="empreiteira") campos=campos.concat(s.campos.map(function(c){ return c.k; })); });
    var fonte=null, melhor="";
    S.obras.forEach(function(x){
      if(x._id===o._id||!x.empreiteira) return;
      var q=x.atualizadoEm||"";
      if(!fonte||q>melhor){ fonte=x; melhor=q; }
    });
    if(!fonte) return toast("Nenhuma outra obra com empreiteira preenchida ainda.");
    campos.forEach(function(k){ if(fonte[k]!==undefined) o[k]=fonte[k]; });
    sincronizarDerivados(o);
    render();
    toast("Empreiteira trazida de "+(fonte.empreendimento||"obra anterior")+".");
  });

  document.querySelectorAll("[data-pub]").forEach(function(b){
    b.addEventListener("click",function(){ publicarRevisao(b.getAttribute("data-pub")); }); });
  document.querySelectorAll("[data-hist]").forEach(function(b){
    b.addEventListener("click",function(){ historicoRevisoes(b.getAttribute("data-hist")); }); });
  document.querySelectorAll("[data-desc-rasc]").forEach(function(b){
    b.addEventListener("click",function(){
      var k=b.getAttribute("data-desc-rasc"), juntas=tabelasDaTroca(), grupo=juntas.length>1&&juntas.indexOf(k)>=0?juntas:[k];
      modal("Descartar alterações",grupo.length>1?
        "<p>Esta tabela faz parte da troca de nome de estrutura. Descartar desfaz a troca nas "+grupo.length+" tabelas: "+
          esc(grupo.map(function(x){ return NOME_TABELA[x]||x; }).join(", "))+".</p>":
        "<p>As alterações não publicadas desta tabela serão perdidas.</p>",function(){
        grupo.forEach(descartarRascunho); render(); },"Descartar"); }); });
  document.querySelectorAll("[data-rev]").forEach(function(b){
    b.addEventListener("click",function(){ editarRevisao(b.getAttribute("data-rev")); }); });

  if(TAB[S.route]&&TAB[S.route].ligar) TAB[S.route].ligar();
  var bn=document.getElementById("btnNovo");
  if(bn) bn.addEventListener("click",function(){ editarRegistro(S.route,-1); });
  document.querySelectorAll("[data-clone]").forEach(function(b){
    b.addEventListener("click",function(){ editarRegistro(S.route,Number(b.getAttribute("data-clone")),true); }); });
  document.querySelectorAll("[data-edit]").forEach(function(b){
    b.addEventListener("click",function(){ editarRegistro(S.route,Number(b.getAttribute("data-edit"))); }); });
  document.querySelectorAll("[data-rm]").forEach(function(b){
    b.addEventListener("click",function(){ excluirRegistro(S.route,Number(b.getAttribute("data-rm"))); }); });

  var bu=document.getElementById("btnNovoUser");
  if(bu) bu.addEventListener("click",function(){ editarUsuario(-1); });
  document.querySelectorAll("[data-eu]").forEach(function(b){
    b.addEventListener("click",function(){ editarUsuario(Number(b.getAttribute("data-eu"))); }); });
  document.querySelectorAll("[data-du]").forEach(function(b){
    b.addEventListener("click",function(){
      var i=Number(b.getAttribute("data-du")), u=S.usuarios[i];
      modal("Excluir usuário","<p>Excluir o acesso de <strong>"+esc(u.nome)+"</strong>?</p>",async function(){
        try{ await Store.excluirUsuario(u._id); }catch(e){ toast(e.message); return false; }
        S.usuarios.splice(i,1);
        toast("Usuário excluído");
        if(can("log.ler")) await lerLog();
        render();
      },"Excluir");
    });
  });
  var rl=document.getElementById("btnRecarregarLog");
  if(rl) rl.addEventListener("click",async function(){ await lerLog(); render(); });

  var cc=document.getElementById("ciCalc");
  if(cc) cc.addEventListener("click",function(){
    var l=items("cintas"), r=l[Number(document.getElementById("ciB").value)];
    var d=Number(document.getElementById("ciD").value), out=document.getElementById("ciOut");
    if(d<0||d>r.altura*1000){ out.innerHTML='<span class="chip bad">Distância fora do comprimento do poste ('+num(r.altura*1000,0)+" mm)</span>"; return; }
    var dia=r.diamTopo+d*r.conicidade, cinta=cintaPara(dia);
    out.innerHTML='<div class="grid g3" style="gap:10px">'+
      '<div><div style="font-size:11.5px;color:var(--muted)">Diâmetro no ponto</div><div class="mono" style="font-size:20px">'+num(dia,1)+" mm</div></div>"+
      '<div><div style="font-size:11.5px;color:var(--muted)">Cinta indicada</div><div class="mono" style="font-size:20px;color:var(--accent)">Ø '+cinta+" mm</div></div>"+
      '<div><div style="font-size:11.5px;color:var(--muted)">Poste</div><div class="mono" style="font-size:20px">'+esc(r.bitola)+"</div></div></div>";
  });
}

/* ==========================================================================
   INÍCIO
   ========================================================================== */
document.addEventListener("keydown",function(e){
  if(e.key==="Escape"&&S.aud) fecharAuditoria();
});
window.addEventListener("beforeunload",function(e){
  if((emObra()&&folhaAlterada())||Object.keys(S.rascunhoTab||{}).length){ e.preventDefault(); e.returnValue=""; }
});

(async function(){
  render();
  Store=await criarStore();
  await carregar();
  if(S.sess&&can("log.ler")) await lerLog();
  render();
})();

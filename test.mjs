import worker, { todaySP } from "./worker.js";
import assert from "node:assert";

class KV {
  constructor() { this.m = new Map(); }
  async get(k) { return this.m.get(k) ?? null; }
  async put(k, v) { this.m.set(k, v); }
  async list({ prefix }) {
    return { keys: [...this.m.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })), list_complete: true };
  }
}
const env = { POSTS: new KV() };
const req = (path, method = "GET", body) => new Request("https://hoje.test" + path, {
  method, headers: { "content-type": "application/json" },
  body: body ? JSON.stringify(body) : undefined
});
const call = async (...a) => { const r = await worker.fetch(req(...a), env); return { status: r.status, body: await r.json() }; };

// post de ontem semeado direto no KV — não pode aparecer
const yesterday = todaySP(new Date(Date.now() - 864e5));
await env.POSTS.put(`post:${yesterday}:old1`, JSON.stringify({
  id: "old1", date: yesterday, type: "oferta", category: "Comida", title: "Bolo de ontem",
  desc: "", price: "", city: "Ibiá", reach: "local", name: "Ontem", phone: "34999990000",
  createdAt: Date.now() - 864e5, resolved: false, removed: false, reports: 0
}));

// oferta de hoje
let r = await call("/api/posts", "POST", { type: "oferta", category: "Comida",
  title: "Bolo de cenoura fresquinho", desc: "Bolo caseiro para retirar hoje", price: "R$ 35",
  name: "Nay", city: "Ibiá", reach: "local", whatsapp: "(34) 98888-1111", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.ok(r.body.removalCode, "código de remoção gerado");
const offerId = r.body.id, removalCode = r.body.removalCode;

// segundo post do mesmo contato no mesmo dia — recusado
r = await call("/api/posts", "POST", { type: "oferta", category: "Comida",
  title: "Outro bolo", name: "Nay", city: "Ibiá", whatsapp: "5534988881111", consent: true });
assert.equal(r.status, 409);
assert.match(r.body.error, /1 post por pessoa por dia/);

// demanda compatível de outra pessoa — gera match com motivo
r = await call("/api/posts", "POST", { type: "demanda", category: "Comida",
  title: "Procuro bolo para hoje", desc: "Preciso de bolo caseiro em Ibiá", name: "Ana",
  city: "Ibiá", reach: "local", whatsapp: "34977772222", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.equal(r.body.matches.length, 1);
assert.match(r.body.matches[0].reason, /Encontro de hoje/);
assert.match(r.body.matches[0].reason, /Comida/);

// mural: só hoje, sem contato público, com match e motivo
r = await call("/api/posts");
assert.equal(r.body.posts.length, 2, "só os 2 posts de hoje");
assert.ok(!r.body.posts.some(p => p.id === "old1"), "post de ontem fora do mural");
assert.ok(!JSON.stringify(r.body).includes("988881111"), "WhatsApp fora do card");
assert.equal(r.body.matches.length, 1);
assert.match(r.body.matches[0].reason, /procura e .* oferece/);
assert.equal(r.body.stats.encontros, 1);

// contato só ao pedir conversa
r = await call("/api/contact", "POST", { id: offerId });
assert.match(r.body.whatsapp, /^https:\/\/wa\.me\/5534988881111/);

// resolvido com código sai do mural; código errado recusado
r = await call("/api/resolve", "POST", { id: offerId, code: "000000" });
assert.equal(r.status, 403);
r = await call("/api/resolve", "POST", { id: offerId, code: removalCode });
assert.equal(r.status, 200);
r = await call("/api/posts");
assert.equal(r.body.posts.length, 1);

// validações básicas
r = await call("/api/posts", "POST", { type: "oferta", category: "Comida", title: "Sem consentimento",
  whatsapp: "34966663333", consent: false });
assert.equal(r.status, 400);


// alcance por perfil/categoria: Agro local para produtores rurais (exemplo do Jonny)
r = await call("/api/posts", "POST", { type: "oferta", category: "Agro",
  title: "Trator usado para venda hoje", desc: "Trator revisado, ver em Ibiá", price: "R$ 85.000",
  name: "Fazenda Boa Vista", city: "Ibiá", reach: "perfil", audience: "Produtores rurais",
  whatsapp: "34955554444", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
r = await call("/api/posts", "POST", { type: "demanda", category: "Agro",
  title: "Procuro trator usado hoje", desc: "Sou produtor rural e preciso de trator", name: "Seu Zé",
  city: "Ibiá", reach: "local", audience: "Produtores rurais", whatsapp: "34944443333", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.equal(r.body.matches.length, 1);
assert.match(r.body.matches[0].reason, /Agro/);
assert.match(r.body.matches[0].reason, /para Produtores rurais/);

// mural expõe público; base do alcance "perfil" é local
r = await call("/api/posts");
const trator = r.body.posts.find(p => /Trator usado/.test(p.title));
assert.equal(trator.audience, "Produtores rurais");
assert.equal(trator.reach, "local");

// públicos específicos diferentes não casam
r = await call("/api/posts", "POST", { type: "oferta", category: "Digital",
  title: "Planilha de estudos hoje", name: "Lia", city: "Ibiá", reach: "online",
  audience: "Estudantes", whatsapp: "34933332222", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
r = await call("/api/posts", "POST", { type: "demanda", category: "Digital",
  title: "Procuro planilha de coleção", name: "Rui", city: "Ibiá", reach: "online",
  audience: "Colecionadores", whatsapp: "34922221111", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.equal(r.body.matches.length, 0, "públicos diferentes não geram encontro");

// alcance perfil sem público específico é recusado com aviso claro
r = await call("/api/posts", "POST", { type: "oferta", category: "Agro",
  title: "Colheitadeira hoje", name: "Sem Público", city: "Ibiá", reach: "perfil",
  audience: "Todos", whatsapp: "34911110000", consent: true });
assert.equal(r.status, 400);
assert.match(r.body.error, /para quem é isso/);

// página tem seletor de público e filtro por público
{
  const page = await (await worker.fetch(req("/"), env)).text();
  assert.match(page, /Para quem é isso/);
  assert.match(page, /Produtores rurais/);
  assert.match(page, /faudience/);
  assert.match(page, /Para um perfil\/categoria/);
}
console.log("✓ alcance local + público (Agro/trator para Produtores rurais) com match citando o público");
console.log("✓ públicos específicos diferentes não casam; perfil sem público recusado");

console.log("OK — todos os testes do piloto HOJE passaram:");
console.log("✓ oferta e demanda de hoje aparecem no mural");
console.log("✓ segundo post do mesmo contato/dia recusado (409)");
console.log("✓ post de ontem não aparece");
console.log("✓ match oferta×demanda com motivo visível");
console.log("✓ contato fora do card, só ao pedir conversa");
console.log("✓ resolvido hoje com código; código errado recusado");

// ---- Vitrine HOJE ----
// vitrine de ontem semeada — não aparece (expira à meia-noite)
await env.POSTS.put(`vitrine:${yesterday}:oldv`, JSON.stringify({
  id: "oldv", date: yesterday, isVitrine: true, type: "oferta", category: "Comida",
  name: "Mercado Ontem", title: "Mercado Ontem — 1 oferta HOJE", desc: "Arroz R$ 20",
  city: "Ibiá", reach: "local", audience: "Todos", price: "",
  items: [{ id: "i1", label: "Arroz 5kg R$ 20,00", price: "R$ 20,00", limit: "", soldOut: false }],
  phone: "34999990001", createdAt: Date.now() - 864e5, resolved: false, removed: false, reports: 0
}));

// item genérico sem preço/condição é recusado (anti-isca)
r = await call("/api/vitrine", "POST", { name: "Mercado Central", category: "Comida", city: "Ibiá",
  itemsText: "Tudo em promoção, venha conferir", whatsapp: "34988887777", consent: true });
assert.equal(r.status, 400);
assert.match(r.body.error, /preço\/condição/);

// cadastro em lote: 4 linhas viram 4 itens, 1 card agregado no mural
r = await call("/api/vitrine", "POST", { name: "Mercado Central", category: "Comida", city: "Ibiá",
  itemsText: "Frango inteiro R$ 9,99/kg\nArroz 5kg R$ 21,90 | limite 2 por cliente\nBanana prata R$ 4,99/kg\nLeite 1L R$ 4,49",
  whatsapp: "(34) 98888-7777", consent: true });
assert.equal(r.status, 201, JSON.stringify(r.body));
assert.equal(r.body.itemCount, 4);
const vitrineId = r.body.id, vitrineCode = r.body.removalCode;

r = await call("/api/posts");
const cards = r.body.posts.filter(p => p.isVitrine);
assert.equal(cards.length, 1, "1 card agregado por empresa, nunca N cards");
assert.match(cards[0].title, /Mercado Central — 4 ofertas HOJE/);
assert.equal(cards[0].items.length, 4);
assert.ok(!r.body.posts.some(p => p.id === "oldv"), "vitrine de ontem fora do mural");
assert.ok(!JSON.stringify(r.body).includes("988887777"), "WhatsApp da empresa fora do card");

// mesmo WhatsApp não posta avulso nem cria outra vitrine no dia
r = await call("/api/posts", "POST", { type: "oferta", category: "Comida", title: "Oferta avulsa",
  whatsapp: "34988887777", consent: true });
assert.equal(r.status, 409);
r = await call("/api/vitrine", "POST", { name: "Mercado Central", category: "Comida",
  itemsText: "Café 500g R$ 18,90", whatsapp: "34988887777", consent: true });
assert.equal(r.status, 409);

// adicionar itens exige código; com código entra no lote
r = await call("/api/vitrine/items", "POST", { id: vitrineId, code: "000000", itemsText: "Café 500g R$ 18,90" });
assert.equal(r.status, 403);
r = await call("/api/vitrine/items", "POST", { id: vitrineId, code: vitrineCode, itemsText: "Café 500g R$ 18,90\nAçúcar 5kg R$ 17,90" });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.itemCount, 6);

// demandante monta lista e pede conversa com palavra-código HOJE
r = await call("/api/posts");
const shelf = r.body.posts.find(p => p.id === vitrineId);
const frango = shelf.items.find(i => /Frango/.test(i.label));
const cafe = shelf.items.find(i => /Café/.test(i.label));
r = await call("/api/contact", "POST", { id: vitrineId, items: [frango.id, cafe.id, "invalido"] });
assert.match(r.body.whatsapp, /^https:\/\/wa\.me\/5534988887777/);
const msg = decodeURIComponent(r.body.whatsapp.split("text=")[1]);
assert.match(msg, /minha lista de hoje/);
assert.match(msg, /Frango inteiro/);
assert.match(msg, /Café 500g/);
assert.match(msg, /Palavra-código: HOJE/);

// marcar "acabou" reduz a contagem do card; remover item tira da prateleira
r = await call("/api/vitrine/soldout", "POST", { id: vitrineId, code: vitrineCode, itemId: frango.id, soldOut: true });
assert.equal(r.status, 200);
assert.equal(r.body.itemCount, 5);
r = await call("/api/vitrine/remove-item", "POST", { id: vitrineId, code: vitrineCode, itemId: cafe.id });
assert.equal(r.status, 200);
r = await call("/api/posts");
const shelf2 = r.body.posts.find(p => p.id === vitrineId);
assert.match(shelf2.title, /4 ofertas HOJE/);
assert.ok(!shelf2.items.some(i => i.id === cafe.id), "item removido fora da prateleira");
assert.equal(shelf2.items.find(i => i.id === frango.id).soldOut, true);

// denúncia vale para vitrine: 3 denúncias tiram do mural
r = await call("/api/vitrine", "POST", { name: "Mercado Isca", category: "Comida", city: "Ibiá",
  itemsText: "TV 50 polegadas R$ 1,00", whatsapp: "34977776666", consent: true });
assert.equal(r.status, 201);
const iscaId = r.body.id;
for (let i = 0; i < 3; i++) await call("/api/report", "POST", { id: iscaId });
r = await call("/api/posts");
assert.ok(!r.body.posts.some(p => p.id === iscaId), "vitrine denunciada 3x sai do mural");

// página tem Vitrine, prateleira e mensalidade futura sem cobrança
{
  const page = await (await worker.fetch(req("/"), env)).text();
  assert.match(page, /Vitrine HOJE/);
  assert.match(page, /R\$ 147\/mês/);
  assert.match(page, /Ver prateleira completa/);
  assert.match(page, /minha lista/);
  const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script); // front-end servido precisa parsear (regressão: \' dentro do template)
}
console.log("✓ Vitrine: lote vira prateleira, 1 card agregado, item genérico recusado");
console.log("✓ Vitrine: acabou/remover com código, lista do demandante com palavra HOJE");
console.log("✓ Vitrine: expira à meia-noite, denúncia 3x tira do mural, WhatsApp fora do card");

// ---- MVP segunda: destaques, foto, múltipla, empresa, supermercado, demo ----
const tinyPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
r = await call("/api/posts", "POST", { type:"demanda", category:"Outros", kind:"cachorro", durationMinutes:120,
  title:"Cachorro perdido no bairro Serra", desc:"Thor, coleira azul", neighborhood:"Serra",
  name:"Família", city:"Ibiá", whatsapp:"34900001111", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
r = await call("/api/posts", "POST", { type:"oferta", category:"Comida", kind:"relampago", durationMinutes:15,
  title:"Oferta relâmpago bolo", price:"R$ 25", photo:tinyPng,
  extraItemsText:"Bolo de laranja R$ 30\nBolo de fubá R$ 22",
  name:"Doceira", city:"Ibiá", whatsapp:"34911113333", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
r = await call("/api/posts");
assert.equal(r.body.highlights.length, 2);
assert.match(r.body.highlights[0].title, /relâmpago/, "menor tempo primeiro");
assert.equal(r.body.highlights[0].extraItems.length, 2);
assert.ok(r.body.highlights[0].photo.startsWith("data:image/png"));
assert.equal(r.body.stats.destaques, 2);
// foto grande/inválida recusada; destaque continua 1 post/dia
r = await call("/api/posts", "POST", { type:"oferta", category:"Comida", title:"Foto ruim",
  photo:"data:text/html;base64,PHNjcmlwdD4=", whatsapp:"34911114444", consent:true });
assert.equal(r.status, 400);
r = await call("/api/posts", "POST", { type:"oferta", category:"Comida", title:"Segundo do dia",
  whatsapp:"34911113333", consent:true });
assert.equal(r.status, 409, "destaque usa o post do dia");

// empresa: cadastro, painel, edição, código errado
r = await call("/api/company", "POST", { name:"Mercado Serra", sector:"Supermercado", neighborhood:"Serra",
  city:"Ibiá", whatsapp:"34911115555", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
const compId=r.body.id, compCode=r.body.code;
r = await call("/api/company/panel", "POST", { id:compId, code:"000000" });
assert.equal(r.status, 403);
r = await call("/api/company/panel", "POST", { id:compId, code:compCode });
assert.equal(r.status, 200); assert.equal(r.body.company.name, "Mercado Serra");
r = await call("/api/company/edit", "POST", { id:compId, code:compCode, neighborhood:"Centro" });
assert.equal(r.status, 200);

// supermercado + comparação (Mercado Central já tem Arroz 5kg; Serra entra mais barato)
r = await call("/api/vitrine", "POST", { name:"Mercado Serra", category:"Supermercado", city:"Ibiá",
  neighborhood:"Centro", itemsText:"Arroz 5kg R$ 20,90\nBanana prata R$ 4,49/kg",
  whatsapp:"34911115555", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
r = await call("/api/posts");
assert.ok(r.body.compare.length>=1, "comparação entre mercados");
const arroz = r.body.compare.find(g=>/arroz/i.test(g[0].product));
assert.ok(arroz && arroz[0].company==="Mercado Serra", "menor preço primeiro na comparação");
r = await call("/api/company/panel", "POST", { id:compId, code:compCode });
assert.equal(r.body.today.length, 1, "painel mostra vitrine de hoje da empresa");

// página: demo rotulada, destaques, emergência, foto, empresa, polling
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/AMOSTRA — dados fictícios/, /Destaques agora/, /ligue 192/, /foto de hoje/,
    /Minha empresa na HOJE/, /Promoções de supermercado/, /Comparando supermercados/,
    /setInterval/, /demo.*1|Ver demonstração/, /transformação de foto por IA/])
    assert.match(page, t);
  new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
}
console.log("✓ MVP: destaques por tempo ordenados, foto, lista múltipla, 1 post/dia mantido");
console.log("✓ MVP: cadastro/painel de empresa, comparação de supermercados, demo rotulada");

// ---- Republicar: ou posta, ou republica (ideia do Jonny, 19/12) ----
// A (mais antigo) e B (mais novo): sem republicações, B fica acima de A
r = await call("/api/posts", "POST", { type:"demanda", category:"Outros", kind:"cachorro",
  title:"Cachorro perdido republicável", name:"Dona do Thor", city:"Ibiá",
  whatsapp:"34922223333", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
const repostTargetId = r.body.id, repostTargetCode = r.body.removalCode;
await new Promise(res => setTimeout(res, 10)); // garante createdAt distinto
r = await call("/api/posts", "POST", { type:"oferta", category:"Casa",
  title:"Post mais novo sem republicação", name:"Novo", city:"Ibiá",
  whatsapp:"34922224444", consent:true });
assert.equal(r.status, 201, JSON.stringify(r.body));
const newerId = r.body.id;
r = await call("/api/posts");
let idx = id => r.body.posts.findIndex(p => p.id === id);
assert.ok(idx(newerId) < idx(repostTargetId), "antes: mais novo acima");

// republicar o próprio post é recusado
r = await call("/api/repost", "POST", { id: repostTargetId, whatsapp: "34922223333" });
assert.equal(r.status, 403);
assert.match(r.body.error, /próprio post/);

// quem já postou hoje não republica (ou posta, ou republica)
r = await call("/api/repost", "POST", { id: repostTargetId, whatsapp: "34922224444" });
assert.equal(r.status, 409);

// vizinha que só navega republica: consome o dia e sobe o original
r = await call("/api/repost", "POST", { id: repostTargetId, whatsapp: "(34) 92222-5555" });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.reposts, 1);
assert.match(r.body.message, /Você republicou hoje/);
r = await call("/api/posts");
assert.equal(r.body.posts.find(p => p.id === repostTargetId).reposts, 1, "contador visível na API");
assert.ok(idx(repostTargetId) < idx(newerId), "republicado sobe acima do mais novo sem republicação");
assert.ok(r.body.stats.republicacoes >= 1);

// republicar gastou o post do dia: postar depois = 409, republicar de novo = 409
r = await call("/api/posts", "POST", { type:"oferta", category:"Casa",
  title:"Quero postar depois de republicar", whatsapp:"34922225555", consent:true });
assert.equal(r.status, 409);
assert.match(r.body.error, /postou ou republicou/);
r = await call("/api/repost", "POST", { id: newerId, whatsapp: "34922225555" });
assert.equal(r.status, 409);

// segunda republicação de outra pessoa acumula e mantém no topo do par
r = await call("/api/repost", "POST", { id: repostTargetId, whatsapp: "34922226666" });
assert.equal(r.status, 200);
assert.equal(r.body.reposts, 2);

// resolvido não se republica
r = await call("/api/resolve", "POST", { id: repostTargetId, code: repostTargetCode });
assert.equal(r.status, 200);
r = await call("/api/repost", "POST", { id: repostTargetId, whatsapp: "34922227777" });
assert.equal(r.status, 410);

// destaque expirado não se republica (semeado direto no KV)
const today = todaySP();
await env.POSTS.put(`post:${today}:exp1`, JSON.stringify({
  id:"exp1", date:today, type:"oferta", category:"Comida", title:"Relâmpago expirado",
  desc:"", price:"", city:"Ibiá", reach:"local", audience:"Todos", name:"Expirado",
  kind:"relampago", durationMinutes:15, expiresAt:Date.now()-60000,
  phone:"34922228888", hash:"outro-hash", createdAt:Date.now()-3600000,
  resolved:false, removed:false, reports:0, reposts:0 }));
r = await call("/api/repost", "POST", { id: "exp1", whatsapp: "34922227777" });
assert.equal(r.status, 410);
assert.match(r.body.error, /expirado/);

// página: botão, contador, selo e explicação ou-posta-ou-republica; demo com reposts
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/🔁 Republicar/, /republicações/, /Você republicou hoje/,
    /Ou posta, ou republica/, /Usa seu post do dia/, /posts\[3\]\.reposts=47/])
    assert.match(page, t);
  new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
}
console.log("✓ Republicar: consome o dia (postar depois 409), próprio recusado, resolvido/expirado recusado");
console.log("✓ Republicar: contador visível e original sobe no mural; destaques seguem por tempo");

// página: redesign rede social — feed limpo, stories, nav inferior, modais
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/nav class="bottom"/, /id="stories"/, /Destaques agora/, /ov-post/, /ov-company/,
    /ov-filters/, /ov-help/, /bottom sheet|sheet/, /avatar/, /Buscar no mural/, /Postar/])
    assert.match(page, t);
  // nenhum formulário fora de modal: form só dentro de overlay
  const main = page.split("<main>")[1].split("</main>")[0];
  assert.ok(!main.includes("<form"), "tela principal sem formulário — só feed");
  new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
}
console.log("✓ Redesign: feed limpo, stories de destaques, nav inferior, formulários em modais");

// página: visual 2 (?v=2) tweets + cards Tinder, padrão intacto
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/id="tweetwrap"/, /id="tweets"/, /id="deckwrap"/, /id="deck"/,
    /Testar visual 2/, /Voltar ao visual 1/, /get\("v"\)==="2"/, /renderTweets/,
    /renderDeck/, /tcardHtml/, /scroll-snap-type:x mandatory/, /deckprev/, /decknext/,
    /body\.v2 #hlwrap\{display:none/, /deslize/])
    assert.match(page, t);
  // visual padrão continua: stories presentes e v2 é só classe/modo
  assert.match(page, /id="stories"/);
  const main = page.split("<main>")[1].split("</main>")[0];
  assert.ok(!main.includes("<form"), "visual 2 também sem formulário na tela principal");
  new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
}
console.log("✓ Visual 2: tweets de destaques no topo, cards Tinder horizontais, ?v=2 opcional");

// página: visual 3 (?v=3) só cards horizontais + pílulas de destaque, resto em tela secundária
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/id="pillwrap"/, /id="pills"/, /renderPills/, /Testar visual 3/,
    /get\("v"\)==="3"/, /body\.v3 #mural/, /body\.v3 #tweetwrap/,
    /body\.v3 \.searchbar/, /id="ov-secondary"/, /id="mural2"/, /id="compare2"/,
    /id="search2"/, /data-visual="1"/, /data-visual="2"/, /data-visual="3"/,
    /id="menubtn"/, /setVisual/])
    assert.match(page, t);
  // v1 e v2 continuam acessíveis
  assert.match(page, /id="stories"/);
  assert.match(page, /id="tweets"/);
  const main = page.split("<main>")[1].split("</main>")[0];
  assert.ok(!main.includes("<form"), "visual 3 também sem formulário na tela principal");
  assert.ok(!main.includes('id="mural2"'), "mural vertical fora da tela principal no v3 (tela secundária)");
  new Function(page.match(/<script>([\s\S]*)<\/script>/)[1]);
}
console.log("✓ Visual 3: tela limpa só cards horizontais, destaques em pílulas compactas, resto na tela secundária");

// página: visual 4 (?v=4) Bancada de Bolso — feed único, sem área de destaques,
// ordenado pelo menor tempo restante; overlay de promoção só com os dois preços
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/Testar visual 4/, /get\("v"\)==="4"/, /body\.v4 #hlwrap/, /body\.v4 #deckwrap/,
    /data-visual="4"/, /sortFeedV4/, /promoOverlayHtml/, /Preço Normal/, /Preço Promo HOJE/,
    /data-post-type/, /#07130d/, /id="normalprice"/, /Promoção HOJE: frango inteiro/])
    assert.match(page, t);
  assert.ok(!page.includes("alert(") && !page.includes("prompt(") && !page.includes("confirm("),
    "sem diálogos nativos");
  // v1/v2/v3 continuam acessíveis e padrão não muda
  for (const t of [/id="stories"/, /id="tweets"/, /id="pills"/, /Testar visual 2/, /Testar visual 3/])
    assert.match(page, t);
  const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script); // front servido parseia (regressão de escape)
  // extrai os helpers puros do v4 e testa ordenação + overlay de verdade
  const helpers = script.match(/\/\* v4-helpers:start \*\/([\s\S]*?)\/\* v4-helpers:end \*\//)[1];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const { sortFeedV4, promoOverlayHtml, postType } =
    new Function("esc", helpers + ";return {sortFeedV4,promoOverlayHtml,postType};")(esc);
  const now = Date.now();
  const feed = [
    { id:"sem-tempo-novo", expiresAt:null, reposts:0, createdAt:now },
    { id:"destaque-60", expiresAt:now+60*6e4, reposts:99, createdAt:now },
    { id:"destaque-15", expiresAt:now+15*6e4, reposts:0, createdAt:now-36e5 },
    { id:"expirado", expiresAt:now-6e4, reposts:50, createdAt:now-72e5 },
    { id:"sem-tempo-republicado", expiresAt:null, reposts:10, createdAt:now-36e5 },
  ];
  assert.deepEqual(sortFeedV4(feed, now).map(p=>p.id),
    ["destaque-15","destaque-60","expirado","sem-tempo-republicado","sem-tempo-novo"],
    "menor tempo restante primeiro; sem duração depois pela regra atual");
  const ov = promoOverlayHtml({ normalPrice:"R$ 14,99/kg", price:"R$ 9,99/kg" });
  assert.match(ov, /Preço Normal <s>R\$ 14,99\/kg<\/s>/);
  assert.match(ov, /Preço Promo HOJE R\$ 9,99\/kg/);
  assert.ok(!/foto de hoje|HOJE R\$|Mercado|frango/i.test(ov.replace("Preço Promo HOJE","")),
    "overlay só com os dois preços, nenhum texto extra");
  assert.equal(postType({ normalPrice:"R$ 50", price:"R$ 35", type:"oferta" }), "promocao-hoje");
  assert.equal(postType({ isVitrine:true, type:"oferta" }), "vitrine");
  assert.equal(postType({ kind:"cachorro", type:"demanda" }), "cachorro");
}
// API: preço normal da promoção persiste e volta no card público
{
  const r2 = await call("/api/posts", "POST", { type:"oferta", category:"Supermercado",
    title:"Promoção HOJE frango inteiro", desc:"Retirar hoje", price:"R$ 9,99/kg",
    normalPrice:"R$ 14,99/kg", name:"Mercado Teste", city:"Ibiá", reach:"local",
    whatsapp:"34976540001", consent:true });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  const list = await call("/api/posts");
  const promo = list.body.posts.find(p=>p.id===r2.body.id);
  assert.equal(promo.normalPrice, "R$ 14,99/kg");
  assert.equal(promo.price, "R$ 9,99/kg");
  await call("/api/resolve", "POST", { id:r2.body.id, code:r2.body.removalCode });
}
console.log("✓ Visual 4: Bancada de Bolso, feed único ordenado por tempo restante, overlay só com os dois preços");

// página: visual 4 refinado — tela principal só cards limpos, comparação de
// supermercados na secundária, filtro por tipo, detalhe com tudo
{
  const page = await (await worker.fetch(req("/"), env)).text();
  for (const t of [/id="typechips"/, /data-tf="promocoes"/, /data-tf="vitrines"/, /data-tf="urgentes"/,
    /body\.v4 #comparebox/, /body\.v4 \.searchbar/, /body\.v4 #filters/, /cleanCardHtml/,
    /filterByType/, /typeGroup/, /resolveDetail/, /posts hoje • 🤝/])
    assert.match(page, t);
  // comparação existe só na tela secundária para o v4 (comparebox oculto por CSS+render)
  assert.match(page, /\$\("comparebox"\)\.hidden=V4\|\|!cs\.length/);
  assert.match(page, /id="compare2"/);
  const script = page.match(/<script>([\s\S]*)<\/script>/)[1];
  new Function(script);
  const helpers = script.match(/\/\* v4-helpers:start \*\/([\s\S]*?)\/\* v4-helpers:end \*\//)[1];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const { typeGroup, filterByType, cleanCardHtml } =
    new Function("esc", helpers + ";return {typeGroup,filterByType,cleanCardHtml};")(esc);
  const posts = [
    { id:"promo", type:"oferta", normalPrice:"R$ 50", price:"R$ 35", title:"Promo", city:"Ibiá" },
    { id:"vit", type:"oferta", isVitrine:true, itemCount:5, title:"Mercado — 5 ofertas HOJE", city:"Ibiá" },
    { id:"dog", type:"demanda", kind:"cachorro", title:"Cachorro perdido", city:"Ibiá" },
    { id:"of", type:"oferta", title:"Bolo hoje", price:"R$ 35", city:"Ibiá", neighborhood:"Serra" },
    { id:"dem", type:"demanda", title:"Procuro frete", city:"Ibiá" },
  ];
  assert.deepEqual(posts.map(typeGroup), ["promocoes","vitrines","urgentes","ofertas","demandas"]);
  assert.deepEqual(filterByType(posts,"promocoes").map(p=>p.id), ["promo"]);
  assert.deepEqual(filterByType(posts,"todos").length, 5);
  assert.deepEqual(filterByType(posts,"vitrines").map(p=>p.id), ["vit"]);
  // card limpo: sem descrição longa, sem botões, com tipo/preço/cidade; toque abre detalhe
  const clean = cleanCardHtml({ ...posts[3], desc:"DESCRICAO LONGA QUE NAO PODE APARECER",
    name:"Nay", category:"Comida", audience:"Mães", reposts:9 }, null);
  assert.match(clean, /Bolo hoje/); assert.match(clean, /R\$ 35/);
  assert.match(clean, /Serra/); assert.match(clean, /Oferta/);
  assert.match(clean, /onclick="openPost\('of'\)"/);
  assert.ok(!clean.includes("DESCRICAO LONGA"), "card limpo sem descrição");
  assert.ok(!clean.includes("<button"), "card limpo sem botões múltiplos");
  assert.ok(!/Pedir conversa|Republicar|Denunciar|Preço claro|republicaç/.test(clean),
    "card limpo sem ações/selos repetidos");
  const cleanPromo = cleanCardHtml({ ...posts[0], photo:"data:image/jpeg;base64,x" }, null);
  assert.match(cleanPromo, /Preço Normal <s>R\$ 50<\/s>/);
  assert.match(cleanPromo, /Preço Promo HOJE R\$ 35/);
  // detalhe completo: cardHtml + resolvido inline no openPost
  assert.match(script, /detail-rcode/);
  assert.match(script, /Marcar resolvido/);
}
console.log("✓ Visual 4 refinado: só cards limpos, tipos filtráveis, mercados na secundária, detalhe completo");

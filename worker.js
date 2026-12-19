// HOJE — piloto Ibiá. Cloudflare Worker único + KV (binding: POSTS).
// Regras: 1 post/dia/pessoa, mural só de hoje (America/Sao_Paulo),
// contato fora do card (só ao pedir conversa, com consentimento).
const CATEGORIES = ["Comida","Serviços","Beleza","Casa","Transporte","Aulas","Digital","Agro","Empregos","Doações","Outros"];
const AUDIENCES = ["Todos","Produtores rurais","Comerciantes e lojistas","Mães e famílias","Estudantes","Profissionais autônomos","Criadores de conteúdo","Colecionadores","Esportistas","Donos de pet","Motoristas"];
const TZ = "America/Sao_Paulo";

export function todaySP(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function normalizePhone(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("55") && d.length >= 12) d = d.slice(2);
  return d;
}
async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const clean = (s, max) => String(s || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

export function matchReason(a, b) {
  if (a.type === b.type) return null;
  if (a.category !== b.category) return null;
  const reachOk = a.reach === "online" || b.reach === "online" ||
    a.city.toLowerCase() === b.city.toLowerCase();
  if (!reachOk) return null;
  const audA = AUDIENCES.includes(a.audience) ? a.audience : "Todos";
  const audB = AUDIENCES.includes(b.audience) ? b.audience : "Todos";
  // Público específico dos dois lados precisa ser o mesmo perfil.
  if (audA !== "Todos" && audB !== "Todos" && audA !== audB) return null;
  const audience = audA !== "Todos" ? audA : audB;
  const words = s => new Set(s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/\W+/).filter(w => w.length > 3));
  const wa = words(a.title + " " + a.desc), wb = words(b.title + " " + b.desc);
  const common = [...wa].filter(w => wb.has(w)).slice(0, 3);
  const offer = a.type === "oferta" ? a : b, demand = a.type === "demanda" ? a : b;
  let reason = `Encontro de hoje: ${demand.name} procura e ${offer.name} oferece, na categoria ${a.category}`;
  reason += (a.reach === "online" || b.reach === "online") ? ", com atendimento online" : `, em ${a.city}`;
  if (audience !== "Todos") reason += `, para ${audience}`;
  if (common.length) reason += `. Palavras em comum: ${common.join(", ")}`;
  return reason + ".";
}

async function listToday(env, date) {
  const out = [];
  let cursor;
  do {
    const page = await env.POSTS.list({ prefix: `post:${date}:`, cursor });
    for (const k of page.keys) {
      const raw = await env.POSTS.get(k.name);
      if (raw) { try { out.push(JSON.parse(raw)); } catch {} }
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out.filter(p => !p.resolved && !p.removed && (p.reports || 0) < 3)
            .sort((a, b) => b.createdAt - a.createdAt);
}
const publicPost = p => ({ id: p.id, type: p.type, category: p.category, title: p.title,
  desc: p.desc, price: p.price, city: p.city, reach: p.reach, audience: AUDIENCES.includes(p.audience) ? p.audience : "Todos", name: p.name,
  createdAt: p.createdAt, priceClear: !!p.price });

// ---- Vitrine HOJE: prateleira de ofertas do dia no perfil da empresa ----
// Feed continua 1 card/dia por empresa (agregado); itens ilimitados só na prateleira.
const MAX_VITRINE_ITEMS = 100;
export function parseVitrineItems(text) {
  const lines = String(text || "").split(/\n+/).map(l => l.trim()).filter(Boolean);
  const items = [], errors = [];
  for (const line of lines) {
    if (/(https?:\/\/|www\.)/i.test(line)) { errors.push(`"${line}": links não entram no piloto.`); continue; }
    const [main, limitPart] = line.split("|").map(x => (x || "").trim());
    // Anti-isca: item precisa de preço ou condição objetiva.
    const priceMatch = main.match(/R\$\s?[\d.,]+(?:\s*\/\s*\w+)?/i) ||
      main.match(/\d+\s?%\s?(?:off|de desconto)?/i) ||
      main.match(/\b(gr[aá]tis|leve\s+\d+\s+pague\s+\d+|b[oô]nus|\d+\s+vagas?)\b/i);
    const label = clean(main.replace(/\s*[—-]\s*$/, ""), 90);
    if (!priceMatch || label.replace(/R\$\s?[\d.,]+/gi, "").trim().split(/\s+/).filter(Boolean).length < 1) {
      errors.push(`"${line}": informe o item e o preço/condição (ex.: Frango inteiro R$ 9,99/kg). Oferta genérica não entra na Vitrine.`);
      continue;
    }
    items.push({ id: crypto.randomUUID().slice(0, 8), label, price: clean(priceMatch[0], 30),
      limit: clean(limitPart, 40), soldOut: false });
  }
  return { items, errors };
}
function syncVitrine(v) {
  const active = v.items.filter(i => !i.soldOut);
  v.title = `${v.name} — ${active.length} oferta${active.length === 1 ? "" : "s"} HOJE`;
  v.desc = active.slice(0, 3).map(i => i.label).join(" • ");
  return v;
}
async function listVitrines(env, date) {
  const out = []; let cursor;
  do {
    const page = await env.POSTS.list({ prefix: `vitrine:${date}:`, cursor });
    for (const k of page.keys) {
      const raw = await env.POSTS.get(k.name);
      if (raw) { try { out.push(JSON.parse(raw)); } catch {} }
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out.filter(v => !v.resolved && !v.removed && (v.reports || 0) < 3 && v.items.some(i => !i.soldOut));
}
async function listMural(env, date) {
  const [posts, vitrines] = await Promise.all([listToday(env, date), listVitrines(env, date)]);
  return [...posts, ...vitrines].sort((a, b) => b.createdAt - a.createdAt);
}
const publicCard = p => p.isVitrine
  ? { ...publicPost(p), isVitrine: true, priceClear: true,
      items: p.items.map(i => ({ id: i.id, label: i.label, price: i.price, limit: i.limit, soldOut: !!i.soldOut })),
      itemCount: p.items.filter(i => !i.soldOut).length }
  : publicPost(p);
const saveVitrine = (env, date, v) =>
  env.POSTS.put(`vitrine:${date}:${v.id}`, JSON.stringify(syncVitrine(v)), { expirationTtl: 60 * 60 * 48 });
async function checkVitrineCode(v, code) {
  return (await sha256("rm:" + clean(code, 10))) === v.removalHash;
}

async function handleApi(req, env, url) {
  const date = todaySP();
  if (req.method === "GET" && url.pathname === "/api/posts") {
    const posts = await listMural(env, date);
    const matches = [];
    for (let i = 0; i < posts.length; i++) for (let j = i + 1; j < posts.length; j++) {
      const r = matchReason(posts[i], posts[j]);
      if (r) matches.push({ a: posts[i].id, b: posts[j].id, reason: r });
    }
    return json({ date, posts: posts.map(publicCard), matches,
      stats: { posts: posts.length, encontros: matches.length } });
  }
  if (req.method === "POST" && url.pathname === "/api/posts") {
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const type = body.type === "demanda" ? "demanda" : body.type === "oferta" ? "oferta" : null;
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const title = clean(body.title, 80), desc = clean(body.desc, 280);
    const name = clean(body.name, 40) || "Pessoa da HOJE";
    const city = clean(body.city, 40) || "Ibiá";
    // Alcance = base (local/online) + público-alvo opcional.
    // "perfil" = local direcionado a um público (ex.: trator em Ibiá para produtores rurais).
    const reach = body.reach === "online" ? "online" : "local";
    const audience = AUDIENCES.includes(body.audience) ? body.audience : "Todos";
    const price = clean(body.price, 30);
    const phone = normalizePhone(body.whatsapp);
    if (!type || !category) return json({ error: "Escolha oferta ou demanda e uma categoria." }, 400);
    if (body.reach === "perfil" && audience === "Todos") return json({ error: "Você escolheu alcance para um perfil/categoria: selecione para quem é isso (ex.: Produtores rurais)." }, 400);
    if (title.length < 4) return json({ error: "Escreva um título curto do que você oferece ou procura hoje." }, 400);
    if (!/^\d{10,11}$/.test(phone)) return json({ error: "Informe um WhatsApp válido com DDD." }, 400);
    if (body.consent !== true) return json({ error: "É preciso autorizar mostrar seu WhatsApp a quem pedir conversa." }, 400);
    if (/(https?:\/\/|www\.)/i.test(title + desc)) return json({ error: "Links não entram no piloto. Descreva aqui e converse no WhatsApp." }, 400);
    const hash = await sha256("hoje:" + phone);
    const limitKey = `limit:${date}:${hash}`;
    if (await env.POSTS.get(limitKey))
      return json({ error: "Você já postou hoje. Na HOJE é 1 post por pessoa por dia — amanhã você posta de novo." }, 409);
    const id = crypto.randomUUID().slice(0, 8);
    const removalCode = String(Math.floor(100000 + Math.random() * 900000));
    const post = { id, date, type, category, title, desc, price, city, reach, audience, name,
      phone, hash, removalHash: await sha256("rm:" + removalCode),
      createdAt: Date.now(), resolved: false, removed: false, reports: 0 };
    await env.POSTS.put(`post:${date}:${id}`, JSON.stringify(post), { expirationTtl: 60 * 60 * 48 });
    await env.POSTS.put(limitKey, id, { expirationTtl: 60 * 60 * 48 });
    const posts = await listMural(env, date);
    const myMatches = posts.filter(p => p.id !== id)
      .map(p => ({ with: p.id, reason: matchReason(post, p) })).filter(m => m.reason);
    return json({ ok: true, id, removalCode, matches: myMatches }, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/vitrine") {
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const category = CATEGORIES.includes(body.category) ? body.category : null;
    const name = clean(body.name, 40), city = clean(body.city, 40) || "Ibiá";
    const phone = normalizePhone(body.whatsapp);
    if (!category) return json({ error: "Escolha uma categoria." }, 400);
    if (name.length < 2) return json({ error: "Informe o nome da empresa." }, 400);
    if (!/^\d{10,11}$/.test(phone)) return json({ error: "Informe um WhatsApp válido com DDD." }, 400);
    if (body.consent !== true) return json({ error: "É preciso autorizar mostrar seu WhatsApp a quem pedir conversa." }, 400);
    const { items, errors } = parseVitrineItems(body.itemsText);
    if (errors.length) return json({ error: errors.join(" ") }, 400);
    if (!items.length) return json({ error: "Cole pelo menos 1 oferta do dia, uma por linha, com preço/condição." }, 400);
    if (items.length > MAX_VITRINE_ITEMS) return json({ error: `No piloto são até ${MAX_VITRINE_ITEMS} itens por dia na Vitrine.` }, 400);
    const hash = await sha256("hoje:" + phone);
    const limitKey = `limit:${date}:${hash}`;
    if (await env.POSTS.get(limitKey))
      return json({ error: "Este WhatsApp já tem post ou Vitrine hoje. Na HOJE é 1 card por dia — adicione itens à Vitrine com seu código." }, 409);
    const id = crypto.randomUUID().slice(0, 8);
    const removalCode = String(Math.floor(100000 + Math.random() * 900000));
    const v = syncVitrine({ id, date, isVitrine: true, type: "oferta", category, name, city,
      reach: "local", audience: "Todos", price: "", items, phone, hash,
      removalHash: await sha256("rm:" + removalCode), createdAt: Date.now(),
      resolved: false, removed: false, reports: 0 });
    await saveVitrine(env, date, v);
    await env.POSTS.put(limitKey, id, { expirationTtl: 60 * 60 * 48 });
    return json({ ok: true, id, removalCode, itemCount: items.length }, 201);
  }
  if (req.method === "POST" && ["/api/vitrine/items", "/api/vitrine/soldout", "/api/vitrine/remove-item"].includes(url.pathname)) {
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const id = clean(body.id, 20);
    const raw = await env.POSTS.get(`vitrine:${date}:${id}`);
    if (!raw) return json({ error: "Esta Vitrine não está mais no mural de hoje." }, 404);
    const v = JSON.parse(raw);
    if (!(await checkVitrineCode(v, body.code))) return json({ error: "Código da Vitrine incorreto." }, 403);
    if (url.pathname === "/api/vitrine/items") {
      const { items, errors } = parseVitrineItems(body.itemsText);
      if (errors.length) return json({ error: errors.join(" ") }, 400);
      if (!items.length) return json({ error: "Cole pelo menos 1 oferta, uma por linha, com preço/condição." }, 400);
      if (v.items.length + items.length > MAX_VITRINE_ITEMS)
        return json({ error: `No piloto são até ${MAX_VITRINE_ITEMS} itens por dia na Vitrine.` }, 400);
      v.items.push(...items);
    } else {
      const item = v.items.find(i => i.id === clean(body.itemId, 20));
      if (!item) return json({ error: "Item não encontrado na Vitrine de hoje." }, 404);
      if (url.pathname === "/api/vitrine/soldout") item.soldOut = body.soldOut !== false;
      else v.items = v.items.filter(i => i.id !== item.id);
    }
    await saveVitrine(env, date, v);
    return json({ ok: true, itemCount: v.items.filter(i => !i.soldOut).length });
  }
  if (req.method === "POST" && ["/api/contact", "/api/resolve", "/api/report"].includes(url.pathname)) {
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const id = clean(body.id, 20);
    let raw = await env.POSTS.get(`post:${date}:${id}`), key = `post:${date}:${id}`;
    if (!raw) { raw = await env.POSTS.get(`vitrine:${date}:${id}`); key = `vitrine:${date}:${id}`; }
    if (!raw) return json({ error: "Este post não está mais no mural de hoje." }, 404);
    const post = JSON.parse(raw);
    if (url.pathname === "/api/contact") {
      if (post.resolved || post.removed) return json({ error: "Este post já foi encerrado." }, 410);
      let msg;
      if (post.isVitrine) {
        const wanted = Array.isArray(body.items) ? body.items.map(x => clean(x, 20)) : [];
        const chosen = post.items.filter(i => wanted.includes(i.id) && !i.soldOut);
        msg = chosen.length
          ? `Oi! Vi a Vitrine HOJE de vocês e montei minha lista de hoje:\n${chosen.map(i => "• " + i.label).join("\n")}\nPalavra-código: HOJE. Ainda está valendo?`
          : `Oi! Vi a Vitrine HOJE de vocês (${post.title}). Palavra-código: HOJE. Ainda está valendo?`;
      } else {
        msg = `Oi! Vi seu post de hoje na HOJE: "${post.title}". Ainda está valendo?`;
      }
      return json({ ok: true, whatsapp: `https://wa.me/55${post.phone}?text=${encodeURIComponent(msg)}` });
    }
    if (url.pathname === "/api/report") {
      post.reports = (post.reports || 0) + 1;
      await env.POSTS.put(key, JSON.stringify(post.isVitrine ? syncVitrine(post) : post), { expirationTtl: 60 * 60 * 48 });
      return json({ ok: true, message: "Denúncia registrada. Obrigado por cuidar da HOJE." });
    }
    // resolve
    if ((await sha256("rm:" + clean(body.code, 10))) !== post.removalHash)
      return json({ error: "Código de remoção incorreto." }, 403);
    post.resolved = true;
    await env.POSTS.put(key, JSON.stringify(post.isVitrine ? syncVitrine(post) : post), { expirationTtl: 60 * 60 * 48 });
    return json({ ok: true, message: "Resolvido hoje. Parabéns pelo encontro!" });
  }
  return json({ error: "Não encontrado." }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      if (!env.POSTS) return json({ error: "KV POSTS não configurado." }, 500);
      return handleApi(req, env, url);
    }
    return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
  }
};

const HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>HOJE — ofertas e demandas de hoje em Ibiá</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#fff8ec;color:#1d1a12}
header{background:#111;color:#fff;padding:22px 16px 18px;text-align:center}
.logo{font-size:44px;font-weight:900;letter-spacing:2px}.logo span{color:#ffb300}
.tag{opacity:.9;margin-top:4px}.stats{margin-top:10px;font-size:14px;color:#ffd54f}
main{max-width:720px;margin:0 auto;padding:14px}
.aviso{background:#fff3cd;border:1px solid #ffca28;border-radius:12px;padding:10px 12px;font-size:14px}
.card{background:#fff;border:1px solid #eee0c3;border-radius:16px;padding:14px;margin:12px 0;box-shadow:0 2px 8px rgba(0,0,0,.05)}
.badge{display:inline-block;padding:2px 9px;border-radius:99px;font-size:12px;font-weight:700}
.oferta{background:#e6f7e9;color:#137333}.demanda{background:#e8f0fe;color:#1a56db}
.cat{background:#fff3cd;color:#7a5b00}.selo{background:#111;color:#ffd54f}.aud{background:#e6f4ea;color:#137333}
h2{margin:8px 0 4px;font-size:19px}.preco{font-weight:800;color:#137333}
.meta{color:#666;font-size:13px}.match{background:#fff8e1;border-left:4px solid #ffb300;padding:8px 10px;border-radius:8px;font-size:14px;margin-top:8px}
button{border:0;border-radius:12px;padding:11px 14px;font-weight:800;cursor:pointer;font-size:15px}
.primary{background:#ffb300;color:#111;width:100%}.ghost{background:#f1ead9}
.row{display:flex;gap:8px;flex-wrap:wrap}.row button{flex:1}
input,select,textarea{width:100%;padding:11px;border:1px solid #ddd;border-radius:12px;margin:5px 0 10px;font-size:16px;background:#fff}
label{font-size:14px;font-weight:700}.filters{display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}
.filters button{padding:8px 12px}.on{background:#111!important;color:#fff}
#msg{white-space:pre-wrap;font-weight:700;margin:10px 0}.small{font-size:13px;color:#666}
footer{text-align:center;color:#777;font-size:13px;padding:20px}
.vitrine-badge{background:#137333;color:#fff}.shelf{border-top:1px dashed #e0cf9f;margin-top:10px;padding-top:8px}
.shelf label{display:flex;gap:8px;align-items:flex-start;font-weight:400;padding:7px 0;border-bottom:1px solid #f5ecd2}
.shelf input{width:auto;margin:3px 0 0}.soldout{color:#999;text-decoration:line-through}
.mini{padding:5px 9px;font-size:12px;border-radius:8px}
</style></head><body>
<header><div class="logo">HOJE<span>.</span></div>
<div class="tag">Ofertas e demandas de hoje, para quem precisa hoje. Ibiá e online.</div>
<div class="stats" id="stats">Carregando o mural de hoje…</div>
<div class="stats" id="streak"></div></header>
<main>
<p class="aviso">⚠️ <b>Nunca pague adiantado.</b> Combine, confira e pague na entrega ou no serviço feito. A HOJE conecta pessoas; não garante alcance, clientes ou vendas.</p>

<section class="card"><h2>Postar hoje</h2>
<p class="small">1 post por pessoa por dia. À meia-noite sai do mural. Amanhã, posta de novo.</p>
<form id="form">
<label>Tipo</label><select id="type"><option value="oferta">🟢 Hoje eu ofereço</option><option value="demanda">🔵 Hoje eu procuro</option></select>
<label>Categoria</label><select id="category">${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<label>Título</label><input id="title" maxlength="80" placeholder="Ex.: Bolo de cenoura fresquinho hoje" required>
<label>Detalhes</label><textarea id="desc" maxlength="280" rows="3" placeholder="O que é, onde, até que horas…"></textarea>
<label>Preço (opcional, ganha selo Preço claro)</label><input id="price" maxlength="30" placeholder="Ex.: R$ 35">
<label>Seu nome ou apelido</label><input id="name" maxlength="40" placeholder="Ex.: Nay">
<label>Cidade</label><input id="city" maxlength="40" value="Ibiá">
<label>Alcance</label><select id="reach"><option value="local">Local</option><option value="online">Online / qualquer lugar</option><option value="perfil">Para um perfil/categoria (local + público)</option></select>
<label>Para quem é isso?</label><select id="audience">${AUDIENCES.map(a => `<option>${a}</option>`).join("")}</select>
<p class="small">Ex.: trator usado no Agro = alcance local para Produtores rurais. Online também pode ter público.</p>
<label>WhatsApp com DDD (não aparece no card)</label><input id="whatsapp" inputmode="tel" placeholder="34 99999-9999" required>
<label style="font-weight:400"><input type="checkbox" id="consent" style="width:auto"> Autorizo mostrar meu WhatsApp só a quem clicar em “Pedir conversa”.</label>
<div id="msg"></div><button class="primary">Publicar no mural de hoje</button>
</form></section>


<section class="card"><h2>🛒 Vitrine HOJE — prateleira da empresa</h2>
<p class="small">Para mercado e empresa com várias promoções do dia: no mural aparece <b>1 card só</b> (“EMPRESA — N ofertas HOJE”) e a prateleira completa fica no perfil. No piloto está liberada para demonstração; será mensalidade de <b>R$ 147/mês</b> (fundador), sem taxa por oferta. Tudo expira à meia-noite.</p>
<form id="vform">
<label>Nome da empresa</label><input id="vname" maxlength="40" placeholder="Ex.: Supermercado Central" required>
<label>Categoria</label><select id="vcategory">${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<label>Cidade</label><input id="vcity" maxlength="40" value="Ibiá">
<label>Ofertas de hoje — uma por linha, com preço/condição</label>
<textarea id="vitems" rows="6" placeholder="Frango inteiro R$ 9,99/kg&#10;Arroz 5kg R$ 21,90 | limite 2 por cliente&#10;Banana prata R$ 4,99/kg" required></textarea>
<p class="small">Item genérico sem preço/condição não entra. Limite opcional depois de “|”.</p>
<label>WhatsApp da empresa com DDD (não aparece no card)</label><input id="vwhatsapp" inputmode="tel" placeholder="34 99999-9999" required>
<label style="font-weight:400"><input type="checkbox" id="vconsent" style="width:auto"> Autorizo mostrar o WhatsApp só a quem pedir conversa.</label>
<div id="vmsg"></div><button class="primary">Publicar Vitrine de hoje</button>
</form>
<hr style="border:none;border-top:1px solid #eee0c3;margin:16px 0">
<p class="small"><b>Já tem Vitrine hoje?</b> Adicione itens com o código da Vitrine + código de remoção. Para marcar “acabou” ou remover, use os botões na prateleira do seu card.</p>
<input id="vid" placeholder="Código da Vitrine"><input id="vcode" placeholder="Código de remoção de 6 números">
<textarea id="vadd" rows="3" placeholder="Novos itens, um por linha, com preço/condição"></textarea>
<button class="ghost" id="vaddbtn" style="width:100%">Adicionar itens à Vitrine</button><div id="vamsg"></div>
</section>

<div class="filters" id="filters">
<button data-f="todos" class="on">Tudo de hoje</button><button data-f="oferta">Ofertas</button><button data-f="demanda">Demandas</button>
<select id="fcat" style="width:auto;margin:0"><option value="">Todas categorias</option>${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<select id="faudience" style="width:auto;margin:0"><option value="">Todos os públicos</option>${AUDIENCES.filter(a=>a!=="Todos").map(a => `<option>${a}</option>`).join("")}</select>
</div>
<div id="mural"></div>
<section class="card"><h2>Resolvido hoje?</h2>
<p class="small">Use o código de remoção que você recebeu ao postar.</p>
<input id="rid" placeholder="Código do post"><input id="rcode" placeholder="Código de remoção de 6 números">
<button class="ghost" id="resolve">Marcar resolvido</button><div id="rmsg"></div></section>
</main><footer>HOJE. Postou hoje, aparece hoje. Amanhã, posta de novo.</footer>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let DATA={posts:[],matches:[]},FILTER="todos";
function streak(){try{const s=JSON.parse(localStorage.getItem("hoje-streak")||"{}");
 $("streak").textContent=s.count?("🔥 Sua sequência: "+s.count+" dia(s) postando na HOJE"):"";}catch{}}
function bumpStreak(){const today=new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 let s={};try{s=JSON.parse(localStorage.getItem("hoje-streak")||"{}")}catch{}
 if(s.last!==today){const y=new Date(Date.now()-864e5).toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 s={last:today,count:s.last===y?(s.count||0)+1:1};localStorage.setItem("hoje-streak",JSON.stringify(s));}streak();}
async function load(){const r=await fetch("/api/posts");DATA=await r.json();
 $("stats").textContent="📍 "+DATA.stats.posts+" post(s) hoje • 🤝 "+DATA.stats.encontros+" encontro(s) possível(is) hoje";render();}
function render(){const cat=$("fcat").value,aud=$("faudience").value;
 const posts=DATA.posts.filter(p=>(FILTER==="todos"||p.type===FILTER)&&(!cat||p.category===cat)&&(!aud||p.audience===aud||p.audience==="Todos"));
 $("mural").innerHTML=posts.length?posts.map(p=>{
  const ms=DATA.matches.filter(m=>m.a===p.id||m.b===p.id);
  let shelf="";
  if(p.isVitrine){
   shelf='<div class="shelf" id="shelf-'+p.id+'" hidden><p class="small"><b>Prateleira de hoje</b> — marque o que você quer e peça conversa com sua lista:</p>'+
    p.items.map(i=>'<label><input type="checkbox" class="pick-'+p.id+'" value="'+i.id+'" '+(i.soldOut?"disabled":"")+'>'+
     '<span class="'+(i.soldOut?"soldout":"")+'">'+esc(i.label)+(i.limit?' <span class="meta">('+esc(i.limit)+')</span>':"")+(i.soldOut?" — acabou":"")+'</span>'+
     '<span style="margin-left:auto;white-space:nowrap"><button type="button" class="ghost mini" onclick="vitem(\\''+p.id+'\\',\\''+i.id+'\\',\\'soldout\\')">acabou</button> '+
     '<button type="button" class="ghost mini" onclick="vitem(\\''+p.id+'\\',\\''+i.id+'\\',\\'remove\\')">remover</button></span></label>').join("")+
    '<div class="row" style="margin-top:10px"><button class="primary" onclick="contactVitrine(\\''+p.id+'\\')">Pedir conversa com minha lista</button></div></div>';
  }
  return '<article class="card"><span class="badge '+p.type+'">'+(p.type==="oferta"?"🟢 OFERTA":"🔵 DEMANDA")+'</span> '+
  '<span class="badge cat">'+esc(p.category)+'</span> '+(p.isVitrine?'<span class="badge vitrine-badge">🛒 Vitrine HOJE</span> ':"")+
  ((p.audience&&p.audience!=="Todos")?'<span class="badge aud">🎯 Para '+esc(p.audience)+'</span> ':"")+(p.priceClear?'<span class="badge selo">✓ Preço claro</span>':"")+
  "<h2>"+esc(p.title)+"</h2>"+(p.desc?"<p>"+esc(p.desc)+"</p>":"")+
  (p.price?'<p class="preco">'+esc(p.price)+"</p>":"")+
  '<p class="meta">'+esc(p.name)+" • "+esc(p.city)+(p.reach==="online"?" • online":"")+" • código "+esc(p.id)+"</p>"+
  ms.map(m=>'<p class="match">🤝 '+esc(m.reason)+"</p>").join("")+shelf+
  '<div class="row">'+(p.isVitrine
    ? '<button class="primary" onclick="toggleShelf(\\''+p.id+'\\')">Ver prateleira completa ('+p.itemCount+' ofertas)</button>'
    : '<button class="primary" onclick="contact(\\''+p.id+'\\')">Pedir conversa no WhatsApp</button>')+
  '<button class="ghost" onclick="report(\\''+p.id+'\\',this)">Denunciar</button></div></article>';}).join("")
  :'<div class="card">Nada por aqui ainda hoje. Seja a primeira pessoa a postar. ☀️</div>';}
function toggleShelf(id){const el=$("shelf-"+id);if(el)el.hidden=!el.hidden;}
async function contactVitrine(id){
 const items=[...document.querySelectorAll(".pick-"+id+":checked")].map(x=>x.value);
 const r=await fetch("/api/contact",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id,items})});
 const d=await r.json();if(d.whatsapp)location.href=d.whatsapp;else alert(d.error||"Não deu agora.");}
async function vitem(vid,itemId,action){
 const code=($("vcode").value||"").trim()||prompt("Código de remoção da Vitrine (só o dono):");if(!code)return;
 $("vid").value=vid;$("vcode").value=code;
 const path=action==="soldout"?"/api/vitrine/soldout":"/api/vitrine/remove-item";
 const r=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id:vid,code,itemId,soldOut:true})});
 const d=await r.json();if(!r.ok){alert(d.error||"Não deu.");return;}load();}
async function contact(id){const r=await fetch("/api/contact",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id})});
 const d=await r.json();if(d.whatsapp)location.href=d.whatsapp;else alert(d.error||"Não deu agora.");}
async function report(id,btn){if(btn&&btn.dataset.arm!=="1"){btn.dataset.arm="1";btn.textContent="Confirmar denúncia?";return;}
 await fetch("/api/report",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id})});
 alert("Denúncia registrada. Obrigado.");load();}
$("filters").addEventListener("click",e=>{const b=e.target.closest("button[data-f]");if(!b)return;
 FILTER=b.dataset.f;document.querySelectorAll("#filters button").forEach(x=>x.classList.toggle("on",x===b));render();});
$("fcat").addEventListener("change",render);$("faudience").addEventListener("change",render);
$("form").addEventListener("submit",async e=>{e.preventDefault();$("msg").textContent="Publicando…";
 const body={type:$("type").value,category:$("category").value,title:$("title").value,desc:$("desc").value,
 price:$("price").value,name:$("name").value,city:$("city").value,reach:$("reach").value,audience:$("audience").value,
 whatsapp:$("whatsapp").value,consent:$("consent").checked};
 const r=await fetch("/api/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 const d=await r.json();
 if(!r.ok){$("msg").textContent="⚠️ "+(d.error||"Não deu para publicar.");return;}
 bumpStreak();
 $("msg").textContent="✅ Publicado! Código do post: "+d.id+" • Código de remoção: "+d.removalCode+" (guarde!)"+
  (d.matches.length?"\\n🤝 Já há encontro possível: "+d.matches.map(m=>m.reason).join(" "):"\\nAinda sem encontro — ele aparece no mural quando surgir o par de hoje.");
 e.target.reset();$("city").value="Ibiá";load();});
$("resolve").addEventListener("click",async()=>{const r=await fetch("/api/resolve",{method:"POST",
 headers:{"content-type":"application/json"},body:JSON.stringify({id:$("rid").value.trim(),code:$("rcode").value.trim()})});
 const d=await r.json();$("rmsg").textContent=d.message||d.error||"";if(r.ok)load();});

$("vform").addEventListener("submit",async e=>{e.preventDefault();$("vmsg").textContent="Publicando Vitrine…";
 const body={name:$("vname").value,category:$("vcategory").value,city:$("vcity").value,
 itemsText:$("vitems").value,whatsapp:$("vwhatsapp").value,consent:$("vconsent").checked};
 const r=await fetch("/api/vitrine",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 const d=await r.json();
 if(!r.ok){$("vmsg").textContent="⚠️ "+(d.error||"Não deu para publicar a Vitrine.");return;}
 bumpStreak();
 $("vmsg").textContent="✅ Vitrine no ar com "+d.itemCount+" oferta(s)! Código da Vitrine: "+d.id+" • Código de remoção: "+d.removalCode+" (guarde os dois!)";
 e.target.reset();$("vcity").value="Ibiá";$("vid").value=d.id;$("vcode").value=d.removalCode;load();});
$("vaddbtn").addEventListener("click",async()=>{
 const r=await fetch("/api/vitrine/items",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id:$("vid").value.trim(),code:$("vcode").value.trim(),itemsText:$("vadd").value})});
 const d=await r.json();
 $("vamsg").textContent=r.ok?("✅ Itens adicionados. Prateleira com "+d.itemCount+" oferta(s) ativa(s)."):("⚠️ "+(d.error||"Não deu."));
 if(r.ok){$("vadd").value="";load();}});
streak();load();
</script></body></html>`;

// HOJE — piloto Ibiá. Cloudflare Worker único + KV (binding: POSTS).
// Regras: 1 post/dia/pessoa, mural só de hoje (America/Sao_Paulo),
// contato fora do card (só ao pedir conversa, com consentimento).
const CATEGORIES = ["Supermercado","Comida","Serviços","Beleza","Casa","Transporte","Aulas","Digital","Agro","Empregos","Doações","Outros"];
const KINDS = { normal:"Normal", cachorro:"🐶 Cachorro perdido", socorro:"🆘 Socorro / guincho",
  carona:"🚗 Carona", relampago:"⚡ Oferta relâmpago", frete:"📦 Frete / encomenda", emergencia:"🚨 Emergência" };
const DURATIONS = [0,15,30,60,120,-1]; // -1 = até o fim do dia
export function endOfDaySP(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US",{timeZone:TZ,hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"}).formatToParts(now);
  const g = t => +parts.find(x=>x.type===t).value % 24;
  return now.getTime() + ((23-g("hour"))*3600 + (59-g("minute"))*60 + (59-g("second"))) * 1000;
}
export function parsePriceNum(t){ const m=String(t||"").match(/R\$\s?([\d.]+)(?:,(\d{1,2}))?/); if(!m) return null;
  return parseFloat(m[1].replace(/\./g,"") + "." + (m[2]||"0").padEnd(2,"0")); }
export function compareSupermarkets(cards){
  const groups = {};
  for(const c of cards.filter(x=>x.isVitrine)) for(const i of c.items.filter(x=>!x.soldOut)){
    const price = parsePriceNum(i.label); if(price==null) continue;
    const key = i.label.replace(/R\$\s?[\d.,]+(\s*\/\s*\w+)?/gi,"").toLowerCase()
      .normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
    if(key.length<3) continue;
    (groups[key] ||= []).push({ product:i.label.replace(/R\$\s?[\d.,]+(\s*\/\s*\w+)?/gi,"").trim(),
      company:c.name, price, priceLabel:i.price });
  }
  return Object.values(groups).filter(g=>new Set(g.map(x=>x.company)).size>=2)
    .map(g=>g.sort((a,b)=>a.price-b.price)).slice(0,10);
}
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
  desc: p.desc, price: p.price, normalPrice: p.normalPrice || "", city: p.city, neighborhood: p.neighborhood || "", reach: p.reach,
  audience: AUDIENCES.includes(p.audience) ? p.audience : "Todos", name: p.name,
  createdAt: p.createdAt, priceClear: !!p.price,
  kind: KINDS[p.kind] ? p.kind : "normal", kindLabel: KINDS[p.kind] || KINDS.normal,
  durationMinutes: p.durationMinutes || 0, expiresAt: p.expiresAt || null,
  highlight: !!(p.durationMinutes && p.expiresAt && p.expiresAt > Date.now()),
  highlightExpired: !!(p.durationMinutes && p.expiresAt && p.expiresAt <= Date.now()),
  photo: p.photo || "", extraItems: Array.isArray(p.extraItems) ? p.extraItems : [],
  reposts: p.reposts || 0 });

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
  return [...posts, ...vitrines].sort((a, b) => (b.reposts||0)-(a.reposts||0) || b.createdAt - a.createdAt);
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
    const cards = posts.map(publicCard);
    const highlights = cards.filter(c=>c.highlight).sort((a,b)=>a.expiresAt-b.expiresAt);
    return json({ date, serverNow: Date.now(), posts: cards, highlights, matches,
      compare: compareSupermarkets(cards),
      stats: { posts: posts.length, encontros: matches.length, destaques: highlights.length,
        republicacoes: posts.reduce((n,x)=>n+(x.reposts||0),0) } });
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
    const normalPrice = clean(body.normalPrice, 30);
    const kind = KINDS[body.kind] ? body.kind : "normal";
    const durationMinutes = DURATIONS.includes(+body.durationMinutes) ? +body.durationMinutes : 0;
    const neighborhood = clean(body.neighborhood, 40);
    const extraItems = String(body.extraItemsText || "").split(/\n+/).map(l=>clean(l,90)).filter(Boolean).slice(0,20);
    if (extraItems.some(l=>/(https?:\/\/|www\.)/i.test(l))) return json({ error: "Links não entram no piloto." }, 400);
    let photo = "";
    if (body.photo) {
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.photo) || body.photo.length > 380000)
        return json({ error: "Foto inválida ou grande demais. Tire de novo — a HOJE comprime no aparelho (máx. ~280 KB, some em 24h)." }, 400);
      photo = body.photo;
    }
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
      return json({ error: "Você já usou seu post de hoje (postou ou republicou). Na HOJE é 1 post por pessoa por dia — ou posta, ou republica. Amanhã você usa de novo." }, 409);
    const id = crypto.randomUUID().slice(0, 8);
    const removalCode = String(Math.floor(100000 + Math.random() * 900000));
    const nowMs = Date.now();
    const post = { id, date, type, category, title, desc, price, normalPrice, city, neighborhood, reach, audience, name,
      kind, durationMinutes, photo, extraItems,
      expiresAt: durationMinutes === -1 ? endOfDaySP(new Date(nowMs)) : durationMinutes > 0 ? nowMs + durationMinutes*60000 : null,
      phone, hash, removalHash: await sha256("rm:" + removalCode),
      createdAt: nowMs, resolved: false, removed: false, reports: 0, reposts: 0 };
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
      return json({ error: "Este WhatsApp já usou o dia (post, Vitrine ou republicação). Na HOJE é 1 card por dia — adicione itens à Vitrine com seu código." }, 409);
    const id = crypto.randomUUID().slice(0, 8);
    const removalCode = String(Math.floor(100000 + Math.random() * 900000));
    const v = syncVitrine({ id, date, isVitrine: true, type: "oferta", category, name, city,
      neighborhood: clean(body.neighborhood,40), sector: clean(body.sector,40),
      reach: "local", audience: "Todos", price: "", items, phone, hash,
      removalHash: await sha256("rm:" + removalCode), createdAt: Date.now(),
      resolved: false, removed: false, reports: 0, reposts: 0 });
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
  if (req.method === "POST" && url.pathname.startsWith("/api/company")) {
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    if (url.pathname === "/api/company") {
      const name = clean(body.name,40), sector = clean(body.sector,40) || "Comércio";
      const phone = normalizePhone(body.whatsapp);
      if (name.length < 2) return json({ error: "Informe o nome da empresa." }, 400);
      if (!/^\d{10,11}$/.test(phone)) return json({ error: "Informe um WhatsApp válido com DDD." }, 400);
      if (body.consent !== true) return json({ error: "É preciso autorizar mostrar o WhatsApp a quem pedir conversa." }, 400);
      const hash = await sha256("hoje:" + phone);
      const existing = await env.POSTS.get(`company:${hash}`);
      if (existing) { const c = JSON.parse(existing);
        return json({ ok:true, id:c.id, message:"Empresa já cadastrada neste WhatsApp. Use seu código de acesso no painel." }); }
      const id = crypto.randomUUID().slice(0,8);
      const code = String(Math.floor(100000 + Math.random()*900000));
      const company = { id, name, sector, city: clean(body.city,40)||"Ibiá",
        neighborhood: clean(body.neighborhood,40), phone, hash,
        codeHash: await sha256("rm:"+code), createdAt: Date.now() };
      await env.POSTS.put(`company:${hash}`, JSON.stringify(company), { expirationTtl: 60*60*24*90 });
      await env.POSTS.put(`companyid:${id}`, hash, { expirationTtl: 60*60*24*90 });
      return json({ ok:true, id, code, message:"Empresa cadastrada. Guarde o código de acesso." }, 201);
    }
    const cid = clean(body.id,20);
    const chash = await env.POSTS.get(`companyid:${cid}`);
    const craw = chash && await env.POSTS.get(`company:${chash}`);
    if (!craw) return json({ error: "Empresa não encontrada." }, 404);
    const company = JSON.parse(craw);
    if ((await sha256("rm:"+clean(body.code,10))) !== company.codeHash)
      return json({ error: "Código de acesso incorreto." }, 403);
    if (url.pathname === "/api/company/edit") {
      company.name = clean(body.name,40) || company.name;
      company.sector = clean(body.sector,40) || company.sector;
      company.neighborhood = clean(body.neighborhood,40);
      company.city = clean(body.city,40) || company.city;
      await env.POSTS.put(`company:${chash}`, JSON.stringify(company), { expirationTtl: 60*60*24*90 });
      return json({ ok:true });
    }
    // panel
    const mural = await listMural(env, date);
    const mine = mural.filter(x=>x.hash===company.hash).map(publicCard);
    return json({ ok:true, company:{ id:company.id, name:company.name, sector:company.sector,
      city:company.city, neighborhood:company.neighborhood }, today: mine });
  }
  if (req.method === "POST" && url.pathname === "/api/repost") {
    // Republicar consome o post do dia: ou posta, ou republica — nunca os dois.
    // Cada republicação sobe o original no mural. Posição não se compra:
    // é gente de verdade gastando o único post do dia para ajudar.
    let body; try { body = await req.json(); } catch { return json({ error: "Dados inválidos." }, 400); }
    const id = clean(body.id, 20);
    const phone = normalizePhone(body.whatsapp);
    if (!/^\d{10,11}$/.test(phone)) return json({ error: "Informe um WhatsApp válido com DDD para republicar." }, 400);
    let raw = await env.POSTS.get(`post:${date}:${id}`), key = `post:${date}:${id}`;
    if (!raw) { raw = await env.POSTS.get(`vitrine:${date}:${id}`); key = `vitrine:${date}:${id}`; }
    if (!raw) return json({ error: "Este post não está mais no mural de hoje." }, 404);
    const post = JSON.parse(raw);
    if (post.resolved || post.removed || (post.reports || 0) >= 3)
      return json({ error: "Este post já foi encerrado — não dá para republicar." }, 410);
    if (post.durationMinutes && post.expiresAt && post.expiresAt <= Date.now())
      return json({ error: "O tempo deste destaque já acabou — não dá para republicar post expirado." }, 410);
    const hash = await sha256("hoje:" + phone);
    if (hash === post.hash)
      return json({ error: "Você não pode republicar o próprio post. Republicar é para impulsionar a necessidade de outra pessoa." }, 403);
    const limitKey = `limit:${date}:${hash}`;
    if (await env.POSTS.get(limitKey))
      return json({ error: "Você já usou seu post de hoje (postou ou republicou). Na HOJE é 1 post por pessoa por dia — ou posta, ou republica." }, 409);
    post.reposts = (post.reposts || 0) + 1;
    await env.POSTS.put(key, JSON.stringify(post.isVitrine ? syncVitrine(post) : post), { expirationTtl: 60 * 60 * 48 });
    await env.POSTS.put(limitKey, `repost:${id}`, { expirationTtl: 60 * 60 * 48 });
    return json({ ok: true, id, reposts: post.reposts,
      message: `Você republicou hoje: "${post.title}" subiu no mural. Obrigado por impulsionar — esse foi seu post do dia.` });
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
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>HOJE — ofertas e demandas de hoje em Ibiá</title>
<style>
:root{--bg:#fff8ec;--ink:#1d1a12;--amber:#ffb300;--amber2:#ffd54f;--green:#137333;--blue:#1a56db;--line:#eee0c3;--mut:#6f6a5c}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink);padding-bottom:76px}
header{position:sticky;top:0;z-index:30;background:#111;color:#fff;display:flex;align-items:center;gap:10px;padding:10px 14px}
.logo{font-size:26px;font-weight:900;letter-spacing:1px}.logo span{color:var(--amber)}
.city{font-size:13px;opacity:.85}.headstats{margin-left:auto;font-size:12px;color:var(--amber2);text-align:right;line-height:1.35}
.iconbtn{background:#262626;color:#fff;border:0;border-radius:50%;width:38px;height:38px;font-size:17px;cursor:pointer;flex:none}
main{max-width:640px;margin:0 auto;padding:10px 12px}
.livebar{font-size:13px;color:var(--mut);padding:2px 2px 8px}
.live-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#e53935;animation:pulse 1.2s infinite;vertical-align:middle}
@keyframes pulse{0%,100%{box-shadow:0 0 0 0 rgba(229,57,53,.5)}50%{box-shadow:0 0 0 6px rgba(229,57,53,0)}}
.demo-banner{background:#111;color:var(--amber2);border-radius:14px;padding:11px 12px;font-weight:800;text-align:center;margin:6px 0 10px;font-size:14px}
.stories{display:flex;gap:14px;overflow-x:auto;padding:8px 2px 12px;scrollbar-width:none}
.stories::-webkit-scrollbar{display:none}
.story{flex:none;width:72px;text-align:center;background:none;border:0;cursor:pointer;padding:0;color:var(--ink)}
.ring{width:64px;height:64px;margin:0 auto;border-radius:50%;padding:3px;background:conic-gradient(var(--amber),#e53935,var(--amber))}
.ring-in{width:100%;height:100%;border-radius:50%;background:#fff;display:flex;align-items:center;justify-content:center;font-size:27px;border:2px solid #fff}
.story b{display:block;font-size:11px;margin-top:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.story span{font-size:11px;font-weight:800;color:#b26a00}
.hl-title{font-size:15px;font-weight:900;margin:4px 2px 0}
.searchbar{display:flex;gap:8px;margin:6px 0}
.searchbar input{flex:1;padding:11px 14px;border:1px solid var(--line);border-radius:99px;font-size:16px;background:#fff}
.chips{display:flex;gap:6px;overflow-x:auto;padding:4px 0 10px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;border:1px solid var(--line);background:#fff;border-radius:99px;padding:8px 13px;font-weight:700;cursor:pointer;font-size:14px}
.chip.on{background:#111;color:#fff;border-color:#111}
.card{background:#fff;border:1px solid var(--line);border-radius:18px;padding:14px;margin:0 0 12px;box-shadow:0 2px 8px rgba(0,0,0,.05)}
.posthead{display:flex;gap:10px;align-items:center}
.avatar{width:44px;height:44px;border-radius:50%;color:#fff;font-weight:900;font-size:19px;display:flex;align-items:center;justify-content:center;flex:none}
.posthead .who{min-width:0}.posthead .who b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{color:var(--mut);font-size:12.5px}
.badges{margin:9px 0 2px;display:flex;gap:5px;flex-wrap:wrap}
.badge{display:inline-block;padding:2px 9px;border-radius:99px;font-size:11.5px;font-weight:800}
.oferta{background:#e6f7e9;color:var(--green)}.demanda{background:#e8f0fe;color:var(--blue)}
.cat{background:#fff3cd;color:#7a5b00}.selo{background:#111;color:var(--amber2)}.aud{background:#e6f4ea;color:var(--green)}
.vitrine-badge{background:var(--green);color:#fff}.repost-badge{background:#e8f0fe;color:var(--blue)}
h2{margin:7px 0 4px;font-size:18px;line-height:1.3}.preco{font-weight:900;color:var(--green);font-size:19px;margin:6px 0}
.card p{margin:6px 0;line-height:1.45}
.count{font-weight:900;color:#b26a00;font-size:13px}
.hl{border:2px solid var(--amber)}.expired{opacity:.55}
.photo{width:100%;border-radius:14px;display:block;max-height:420px;object-fit:cover}
.photowrap{position:relative;margin:8px 0}
.price-overlay{position:absolute;left:10px;bottom:10px;background:var(--green);color:#fff;font-weight:900;font-size:21px;padding:6px 12px;border-radius:10px}
.today-badge{position:absolute;right:10px;top:10px;background:#111;color:var(--amber2);font-weight:800;font-size:12px;padding:4px 9px;border-radius:99px}
.match{background:#fff8e1;border-left:4px solid var(--amber);padding:8px 10px;border-radius:8px;font-size:14px}
.actions{display:flex;gap:8px;margin-top:11px}
button{font-family:inherit}
.primary{background:var(--amber);color:#111;border:0;border-radius:12px;padding:12px 14px;font-weight:900;cursor:pointer;font-size:15px;flex:1}
.ghost{background:#f4edda;border:0;border-radius:12px;padding:12px 13px;font-weight:800;cursor:pointer;font-size:14px}
.shelf{border-top:1px dashed #e0cf9f;margin-top:10px;padding-top:8px}
.shelf label{display:flex;gap:8px;align-items:flex-start;font-weight:400;padding:8px 0;border-bottom:1px solid #f5ecd2}
.shelf input{width:auto;margin:3px 0 0}.soldout{color:#999;text-decoration:line-through}
.mini{padding:5px 9px;font-size:12px;border-radius:8px}
.small{font-size:13px;color:var(--mut);line-height:1.45}
.aviso{background:#fff3cd;border:1px solid #ffca28;border-radius:12px;padding:9px 11px;font-size:13px;margin:0 0 12px}
.empty{text-align:center;padding:34px 16px;color:var(--mut)}
nav.bottom{position:fixed;left:0;right:0;bottom:0;z-index:40;background:#111;display:flex;padding:6px 4px calc(6px + env(safe-area-inset-bottom))}
nav.bottom button{flex:1;background:none;border:0;color:#cfc9b8;font-size:11px;font-weight:700;cursor:pointer;padding:4px 2px;border-radius:12px}
nav.bottom button .ic{display:block;font-size:21px;line-height:1.15}
nav.bottom button.on{color:var(--amber2)}
nav.bottom button.post .ic{background:var(--amber);color:#111;width:44px;height:44px;line-height:44px;border-radius:50%;margin:-16px auto 2px;font-size:26px;font-weight:900;box-shadow:0 4px 12px rgba(0,0,0,.35)}
.overlay{position:fixed;inset:0;background:rgba(20,16,4,.55);z-index:50;display:none;align-items:flex-end;justify-content:center}
.overlay.open{display:flex}
.sheet{background:#fff;width:100%;max-width:640px;max-height:92dvh;overflow-y:auto;border-radius:22px 22px 0 0;padding:8px 18px 26px;animation:up .22s ease}
@keyframes up{from{transform:translateY(40px);opacity:.6}to{transform:none;opacity:1}}
.grab{width:44px;height:5px;border-radius:99px;background:#ddd;margin:8px auto 6px}
.sheethead{display:flex;align-items:center;gap:8px;position:sticky;top:0;background:#fff;padding:6px 0;z-index:2}
.sheethead h2{margin:0;font-size:20px}.x{margin-left:auto;background:#f4edda;border:0;width:36px;height:36px;border-radius:50%;font-size:16px;cursor:pointer;flex:none}
input,select,textarea{width:100%;padding:11px;border:1px solid #ddd;border-radius:12px;margin:5px 0 10px;font-size:16px;background:#fff;font-family:inherit}
label{font-size:14px;font-weight:700}
.seg{display:flex;background:#f4edda;border-radius:12px;padding:4px;gap:4px;margin:6px 0 12px}
.seg button{flex:1;border:0;background:none;padding:10px;border-radius:9px;font-weight:800;cursor:pointer;font-size:14px}
.seg button.on{background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.15)}
#msg,#vmsg,#cmsg,#vamsg,#rmsg{white-space:pre-wrap;font-weight:700;margin:10px 0}
.tabs{display:flex;gap:6px;margin:10px 0}.tabs button{flex:1}
footer{text-align:center;color:#999;font-size:12.5px;padding:16px 12px 8px}
:focus-visible{outline:3px solid var(--amber);outline-offset:2px}
/* ===== Visual 2 (?v=2): tweets no topo + cards Tinder no centro ===== */
body.v2 #hlwrap{display:none!important}
#tweetwrap,#deckwrap{display:none}
body.v2 #tweetwrap,body.v2 #deckwrap{display:block}
.tweets{background:#fff;border:1px solid var(--line);border-radius:18px;overflow:hidden;margin:0 0 12px}
.tweet{display:flex;gap:10px;width:100%;text-align:left;background:none;border:0;border-bottom:1px solid #f5ecd2;padding:11px 13px;cursor:pointer;color:var(--ink);font-size:14.5px}
.tweet:last-child{border-bottom:0}
.tweet .avatar{width:38px;height:38px;font-size:16px}
.tweet .tx{min-width:0;flex:1}
.tweet .tx b{font-size:13.5px}
.tweet .tt{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35}
.tweet .tm{color:var(--mut);font-size:12px}
.tweet .left{margin-left:auto;font-weight:900;color:#b26a00;font-size:12.5px;white-space:nowrap}
.deckhead{display:flex;align-items:center;gap:8px;margin:2px 2px 8px}
.deckhead .hl-title{margin:0}
.decknav{margin-left:auto;display:flex;gap:6px;align-items:center}
.decknav button{width:38px;height:38px;border-radius:50%;border:1px solid var(--line);background:#fff;font-size:17px;font-weight:900;cursor:pointer}
#deckcount{font-size:12.5px;color:var(--mut);font-weight:800;min-width:44px;text-align:center}
.deck{display:flex;gap:14px;overflow-x:auto;scroll-snap-type:x mandatory;padding:4px 2px 16px;scrollbar-width:none;cursor:grab}
.deck::-webkit-scrollbar{display:none}
.deck.dragging{cursor:grabbing;scroll-snap-type:none}
.tcard{flex:0 0 min(88%,430px);scroll-snap-align:center;background:#fff;border:1px solid var(--line);border-radius:24px;overflow:hidden;box-shadow:0 8px 26px rgba(0,0,0,.10);display:flex;flex-direction:column}
.tphoto{position:relative;height:300px;background:linear-gradient(150deg,#ffd54f,#ff8f00);display:flex;align-items:center;justify-content:center}
.tphoto img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.tphoto .bigemoji{font-size:96px;filter:drop-shadow(0 6px 14px rgba(0,0,0,.25))}
.tphoto .price-overlay{font-size:26px;left:14px;bottom:14px}
.tphoto .today-badge{right:14px;top:14px}
.tphoto .count{position:absolute;left:14px;top:14px;background:#111;color:var(--amber2);padding:5px 11px;border-radius:99px;font-size:13px}
.tbody{padding:15px 16px 16px;display:flex;flex-direction:column;gap:2px;flex:1}
.tbody h2{font-size:23px;line-height:1.22;margin:4px 0 2px}
.tbody .preco{font-size:26px}
.tbody .actions{margin-top:auto;padding-top:12px}
.tbody .primary{padding:15px 14px;font-size:16px;border-radius:99px}
.tbody .ghost{border-radius:99px;padding:15px 16px}
body.v2 .muraltitle{display:block}
.muraltitle{display:none}
/* ===== Visual 3 (?v=3): só cards horizontais + destaques em pílulas ===== */
#pillwrap{display:none}
body.v3 #hlwrap,body.v3 #tweetwrap,body.v3 .livebar,body.v3 .headstats,
body.v3 .searchbar,body.v3 .chips,body.v3 #comparebox,body.v3 .muraltitle,
body.v3 #mural,body.v3 .aviso,body.v3 footer{display:none!important}
body.v3 #pillwrap,body.v3 #deckwrap{display:block}
body.v3 header{padding:7px 14px}
body.v3 main{padding:6px 8px}
body.v3 .demo-banner{padding:7px 10px;font-size:12.5px;margin:4px 0 6px}
.pills{display:flex;gap:7px;overflow-x:auto;padding:5px 2px 7px;scrollbar-width:none;align-items:center}
.pills::-webkit-scrollbar{display:none}
.pill{flex:none;display:flex;align-items:center;gap:6px;max-width:230px;background:#111;color:#fff;border:1.5px solid var(--amber);border-radius:99px;padding:7px 12px;cursor:pointer;font-size:13px;font-weight:700}
.pill .pt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill .pc{color:var(--amber2);font-weight:900;white-space:nowrap;font-size:12px}
.pill.urgent{border-color:#e53935}
.pill.urgent .pc{color:#ff8a80}
.pill-label{flex:none;font-weight:900;font-size:13px}
body.v3 .deckhead{margin:0 4px 2px}
body.v3 .deckhead .hl-title{font-size:13.5px;color:var(--mut)}
body.v3 .deck{padding:2px 0 10px}
body.v3 .tcard{flex-basis:min(94%,460px)}
body.v3 .tphoto{height:min(54dvh,440px)}
#menubtn{display:none}
body.v3 #menubtn{display:block}
.secchips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0}

/* ===== Visual 4 (?v=4): Bancada de Bolso — verde escuro, feed unico de cards ===== */
body.v4{background:radial-gradient(circle at 15% -10%,#1d5c38 0,transparent 34rem),linear-gradient(180deg,#07130d,#04100a);color:#f4fff7}
body.v4 header{background:rgba(7,19,13,.92);backdrop-filter:blur(14px);border-bottom:1px solid rgba(255,255,255,.12)}
body.v4 .logo span{color:#37e08b}
body.v4 .headstats{color:#b8ff5c}
body.v4 .iconbtn{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12)}
body.v4 #menubtn{display:block}
body.v4 #hlwrap,body.v4 #tweetwrap,body.v4 #pillwrap,body.v4 #deckwrap,body.v4 .muraltitle,
body.v4 #comparebox,body.v4 .searchbar,body.v4 #filters,body.v4 .aviso,body.v4 footer,
body.v4 .headstats{display:none!important}
#typechips{display:none}
body.v4 #typechips{display:flex;gap:7px;overflow-x:auto;padding:2px 2px 10px;scrollbar-width:none}
body.v4 #typechips::-webkit-scrollbar{display:none}
body.v4 #typechips .chip{flex:none}
body.v4 .livebar{font-size:13px;padding:2px 4px 8px}
body.v4 .clean-card{cursor:pointer;padding:14px}
body.v4 .clean-card:active{transform:scale(.995)}
body.v4 .clean-card h2{margin:8px 2px 4px;font-size:19px;line-height:1.25}
body.v4 .clean-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px}
body.v4 .type-tag{font-size:11.5px;font-weight:900;letter-spacing:.02em;padding:4px 9px;border-radius:99px;border:1px solid rgba(255,255,255,.14)}
body.v4 .type-tag.promocoes{background:rgba(184,255,92,.18);color:#d9ffa8}
body.v4 .type-tag.ofertas{background:rgba(55,224,139,.16);color:#7dffb8}
body.v4 .type-tag.demandas{background:rgba(120,170,255,.16);color:#a9c8ff}
body.v4 .type-tag.vitrines{background:#37e08b;color:#052012}
body.v4 .type-tag.urgentes{background:rgba(255,107,107,.18);color:#ffb3b3}
body.v4 .clean-price{font-size:18px;font-weight:950;color:#37e08b}
body.v4 .clean-meta{color:#b9d8c3;font-size:13px}
body.v4 .clean-time{margin-left:auto}
body.v4 .livebar{color:#b9d8c3}
body.v4 .demo-banner{background:rgba(255,209,102,.12);border:1px solid rgba(255,209,102,.4);color:#ffe8ad;border-radius:18px}
body.v4 .searchbar input{background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.12);color:#f4fff7;border-radius:18px}
body.v4 .searchbar input::placeholder{color:#8fb59c}
body.v4 .chip{background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);color:#f4fff7}
body.v4 .chip.on{background:#b8ff5c;color:#102006;border-color:transparent}
body.v4 .card{background:linear-gradient(160deg,rgba(255,255,255,.09),rgba(255,255,255,.035));border:1px solid rgba(255,255,255,.12);border-radius:22px;box-shadow:0 14px 36px rgba(0,0,0,.28);color:#f4fff7}
body.v4 .card.hl{border:1px solid rgba(184,255,92,.45)}
body.v4 .meta,body.v4 .small{color:#b9d8c3}
body.v4 .badge{background:rgba(255,255,255,.08);color:#d8ffe4;border:1px solid rgba(255,255,255,.1)}
body.v4 .badge.oferta{background:rgba(55,224,139,.16);color:#7dffb8}
body.v4 .badge.demanda{background:rgba(120,170,255,.16);color:#a9c8ff}
body.v4 .badge.selo{background:rgba(184,255,92,.16);color:#d9ffa8}
body.v4 .badge.vitrine-badge{background:#37e08b;color:#052012}
body.v4 .count{background:rgba(184,255,92,.14);border:1px solid rgba(184,255,92,.35);color:#d9ffa8;padding:4px 10px;border-radius:99px;font-size:12px;white-space:nowrap}
body.v4 .preco{color:#37e08b}
body.v4 .photo{border-radius:18px}
body.v4 .promo-overlay{position:absolute;left:10px;bottom:10px;display:flex;flex-direction:column;gap:1px;background:rgba(4,16,10,.82);border:1px solid rgba(184,255,92,.4);border-radius:14px;padding:8px 12px;line-height:1.25}
body.v4 .promo-normal{color:#b9d8c3;font-size:13px;font-weight:700}
body.v4 .promo-normal s{text-decoration-thickness:2px}
body.v4 .promo-hoje{color:#b8ff5c;font-size:20px;font-weight:950}
body.v4 .match{background:rgba(255,209,102,.1);border-left-color:#ffd166;color:#ffe8ad}
body.v4 .primary{background:#37e08b;color:#052012;border-radius:15px}
body.v4 .ghost{background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.12);color:#f4fff7;border-radius:15px}
body.v4 .shelf{border-top-color:rgba(255,255,255,.14)}
body.v4 .shelf label{border-bottom-color:rgba(255,255,255,.08)}
body.v4 .shelf input{accent-color:#37e08b}
body.v4 .aviso{background:rgba(255,209,102,.09);border-color:rgba(255,209,102,.35);color:#ffe8ad;border-radius:16px}
body.v4 footer{color:#7fa58c}
body.v4 nav.bottom{left:50%;right:auto;transform:translateX(-50%);bottom:14px;width:min(560px,calc(100% - 24px));background:rgba(7,19,13,.9);backdrop-filter:blur(16px);border:1px solid rgba(255,255,255,.12);border-radius:22px;padding:8px;box-shadow:0 18px 45px rgba(0,0,0,.4)}
body.v4 nav.bottom button{color:#b9d8c3;border-radius:15px}
body.v4 nav.bottom button.on{background:rgba(55,224,139,.16);color:#f4fff7}
body.v4 nav.bottom button.post .ic{background:linear-gradient(145deg,#37e08b,#b8ff5c);color:#052012;box-shadow:none}
body.v4 .sheet{background:#0b1f14;color:#f4fff7;border-top:1px solid rgba(255,255,255,.12)}
body.v4 .sheethead{background:#0b1f14}
body.v4 .x{background:rgba(255,255,255,.09);color:#f4fff7}
body.v4 input,body.v4 select,body.v4 textarea{background:#081a10;border:1px solid rgba(255,255,255,.14);color:#f4fff7;border-radius:14px}
body.v4 .seg{background:rgba(255,255,255,.07)}
body.v4 .seg button{color:#b9d8c3}
body.v4 .seg button.on{background:#143322;color:#f4fff7}
body.v4 .grab{background:rgba(255,255,255,.25)}
@media(min-width:760px){body.v4 nav.bottom{left:50%;right:auto;bottom:14px;top:auto;flex-direction:row;width:min(560px,calc(100% - 24px));padding:8px}
 body.v4 main{margin:0 auto}}
.toast{position:fixed;left:50%;bottom:96px;transform:translate(-50%,16px);opacity:0;pointer-events:none;background:#111;color:#fff;border-radius:99px;padding:11px 16px;font-weight:800;box-shadow:0 14px 36px rgba(0,0,0,.35);transition:.25s;z-index:80;max-width:calc(100% - 32px);text-align:center;font-size:14px}
.toast.show{opacity:1;transform:translate(-50%,0)}
body.v4 .toast{background:#eaffef;color:#072412}

@media(min-width:760px){body{padding-bottom:0}
 nav.bottom{left:auto;right:18px;bottom:auto;top:64px;border-radius:18px;flex-direction:column;width:104px;padding:10px 6px}
 nav.bottom button.post .ic{margin:0 auto 2px}
 main{margin-right:max(12px,calc(50% - 320px))}}
</style></head><body>
<header><div class="logo">HOJE<span>.</span></div><div class="city">📍 Ibiá<br>e online</div>
<div class="headstats" id="headstats"></div>
<button class="iconbtn" id="menubtn" aria-label="Ver tudo: mural, busca, mercados e visuais">☰</button>
<button class="iconbtn" id="helpbtn" aria-label="Ajuda e conta">?</button></header>
<main>
<div id="demobanner"></div>
<div class="livebar" id="stats">Carregando o mural de hoje…</div>
<div id="typechips" role="tablist" aria-label="Tipos de post de hoje">
<button class="chip on" data-tf="todos">☀️ Todos</button><button class="chip" data-tf="promocoes">🏷️ Promoções</button><button class="chip" data-tf="ofertas">🟢 Ofertas</button><button class="chip" data-tf="demandas">🔵 Demandas</button><button class="chip" data-tf="vitrines">🛒 Vitrines</button><button class="chip" data-tf="urgentes">🚨 Urgentes</button></div>
<div id="pillwrap"><div class="pills" id="pills" role="list" aria-label="Destaques urgentes, toque para abrir"></div></div>
<div id="tweetwrap"><p class="hl-title">⏱️ Destaques agora <span class="live-dot"></span></p>
<div class="tweets" id="tweets" role="list" aria-label="Destaques de hoje em lista rápida"></div></div>
<div id="hlwrap" hidden><p class="hl-title">⏱️ Destaques agora <span class="live-dot"></span></p>
<div class="stories" id="stories" role="list" aria-label="Destaques urgentes de hoje"></div></div>
<div class="searchbar"><input id="search" type="search" placeholder="🔎 Buscar no mural de hoje…" aria-label="Buscar no mural de hoje">
<button class="ghost" id="filterbtn" aria-label="Filtros avançados">Filtros</button></div>
<div class="chips" id="filters" role="tablist">
<button class="chip on" data-f="todos">Tudo de hoje</button><button class="chip" data-f="oferta">🟢 Ofertas</button>
<button class="chip" data-f="demanda">🔵 Demandas</button><button class="chip" id="superchip">🛒 Promoções de supermercado</button>
<button class="chip" id="demochip">👀 Demonstração</button><button class="chip" id="v2chip">🎨 Testar visual 2</button><button class="chip" id="v3chip">🎨 Testar visual 3</button><button class="chip" id="v4chip">🌿 Testar visual 4</button></div>
<div id="deckwrap"><div class="deckhead"><p class="hl-title">☀️ Hoje em Ibiá — deslize</p>
<div class="decknav"><button id="deckprev" aria-label="Card anterior">‹</button><span id="deckcount"></span><button id="decknext" aria-label="Próximo card">›</button></div></div>
<div class="deck" id="deck" aria-label="Cards de hoje, rolagem horizontal"></div></div>
<section class="card" id="comparebox" hidden><h2>🛒 Comparando supermercados hoje</h2>
<p class="small">Mesmo produto em mais de um mercado, do menor preço para o maior. Confira na prateleira: preço de hoje, pode acabar.</p>
<div id="compare"></div></section>
<p class="hl-title muraltitle">🧱 Mural completo de hoje</p>
<div id="mural" aria-live="polite"></div>
<p class="aviso">⚠️ <b>Nunca pague adiantado.</b> Combine, confira e pague na entrega ou no serviço feito. A HOJE conecta pessoas; não garante alcance, clientes ou vendas.</p>
<footer>HOJE. Postou hoje, aparece hoje. Amanhã, posta de novo.</footer>
</main>
<nav class="bottom" aria-label="Navegação principal">
<button id="nav-mural" class="on"><span class="ic">🏠</span>Mural</button>
<button id="nav-hl"><span class="ic">⏱️</span>Destaques</button>
<button id="nav-post" class="post"><span class="ic">+</span>Postar</button>
<button id="nav-super"><span class="ic">🛒</span>Mercados</button>
<button id="nav-company"><span class="ic">🏪</span>Empresa</button></nav>
<!-- tela secundária (visual 3): tudo que saiu da tela principal -->
<div class="overlay" id="ov-secondary" role="dialog" aria-modal="true" aria-label="Ver tudo"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2>☀️ Tudo de hoje</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<input id="search2" type="search" placeholder="🔎 Buscar no mural de hoje…" aria-label="Buscar no mural de hoje">
<div class="secchips" id="filters2">
<button class="chip on" data-f2="todos">Tudo de hoje</button><button class="chip" data-f2="oferta">🟢 Ofertas</button>
<button class="chip" data-f2="demanda">🔵 Demandas</button><button class="chip" id="superchip2">🛒 Supermercados</button>
<button class="chip" id="filterbtn2">Filtros avançados</button><button class="chip" id="demochip2">👀 Demonstração</button></div>
<section class="card" id="comparebox2" hidden><h2>🛒 Comparando supermercados hoje</h2>
<p class="small">Mesmo produto em mais de um mercado, do menor preço para o maior. Confira na prateleira: preço de hoje, pode acabar.</p>
<div id="compare2"></div></section>
<p class="hl-title">🧱 Mural completo de hoje</p>
<div id="mural2"></div>
<p class="aviso">⚠️ <b>Nunca pague adiantado.</b> Combine, confira e pague na entrega ou no serviço feito. A HOJE conecta pessoas; não garante alcance, clientes ou vendas.</p>
<p class="hl-title">🎨 Visual da tela principal</p>
<div class="secchips">
<button class="chip" data-visual="1">Visual 1 · stories + feed</button>
<button class="chip" data-visual="2">Visual 2 · tweets + cards</button>
<button class="chip" data-visual="3">Visual 3 · só cards</button>
<button class="chip" data-visual="4">Visual 4 · Bancada de Bolso</button></div>
</div></div>
<!-- modal: postar -->
<div class="overlay" id="ov-post" role="dialog" aria-modal="true" aria-label="Postar hoje"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2>Postar hoje</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<p class="small">1 post por pessoa por dia. À meia-noite sai do mural. Amanhã, posta de novo.<br>🔁 <b>Ou posta, ou republica:</b> não tem nada para postar hoje? Republicar o post de outra pessoa (ex.: cachorro perdido) usa seu post do dia e faz aquele post subir no mural. Posição não se compra — é ajuda de verdade.</p>
<form id="form">
<div class="seg" id="typeseg"><button type="button" data-t="oferta" class="on">🟢 Hoje eu ofereço</button><button type="button" data-t="demanda">🔵 Hoje eu procuro</button></div>
<input type="hidden" id="type" value="oferta">
<label>Categoria</label><select id="category">${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<label>Que tipo de post é?</label><select id="kind">
<option value="normal">Normal</option><option value="cachorro">🐶 Cachorro perdido</option>
<option value="socorro">🆘 Socorro / guincho</option><option value="carona">🚗 Carona</option>
<option value="relampago">⚡ Oferta relâmpago</option><option value="frete">📦 Frete / encomenda</option>
<option value="emergencia">🚨 Emergência</option></select>
<p class="small" id="emergwarn" hidden>🚨 <b>Emergência médica: ligue 192 (SAMU) ou 193 (Bombeiros) primeiro.</b> A HOJE avisa a vizinhança, mas não substitui o socorro oficial.</p>
<label>Tempo / destaque (opcional)</label><select id="duration">
<option value="0">Sem tempo — mural normal, ordem cronológica</option>
<option value="15">⏱️ 15 minutos nos Destaques</option><option value="30">⏱️ 30 minutos</option>
<option value="60">⏱️ 1 hora</option><option value="120">⏱️ 2 horas</option>
<option value="-1">⏱️ Até o fim do dia</option></select>
<p class="small">Com tempo, seu post fica nos Destaques pelo tempo registrado. Continua valendo seu único post do dia.</p>
<label>Título</label><input id="title" maxlength="80" placeholder="Ex.: Bolo de cenoura fresquinho hoje" required>
<label>Detalhes</label><textarea id="desc" maxlength="280" rows="3" placeholder="O que é, onde, até que horas…"></textarea>
<label>Preço (opcional, ganha selo Preço claro)</label><input id="price" maxlength="30" placeholder="Ex.: R$ 35">
<label>Preço normal antes da promoção (opcional)</label><input id="normalprice" maxlength="30" placeholder="Ex.: R$ 50 — com foto, vira promoção HOJE">
<label>Outros itens da lista (opcional, um por linha)</label>
<textarea id="extra" rows="3" placeholder="Ex.: também tenho bolo de laranja R$ 30&#10;O principal é o título; o resto abre clicando, sem ocupar o feed."></textarea>
<label>📷 Foto real de hoje (opcional)</label>
<input type="file" id="photo" accept="image/*" capture="environment">
<p class="small">Foto tirada na hora ganha selo “foto de hoje”, é comprimida no aparelho e <b>some em até 24h</b>. Mercado: fotografe a prateleira que o preço HOJE aparece sobre a foto. Em breve: 1 transformação de foto por IA grátis por post, mais no plano (ainda não funciona — sem fingimento).</p>
<div id="photoprev"></div>
<label>Seu nome ou apelido</label><input id="name" maxlength="40" placeholder="Ex.: Nay">
<label>Cidade</label><input id="city" maxlength="40" value="Ibiá">
<label>Bairro (opcional)</label><input id="neighborhood" maxlength="40" placeholder="Ex.: Serra">
<label>Alcance</label><select id="reach"><option value="local">Local</option><option value="online">Online / qualquer lugar</option><option value="perfil">Para um perfil/categoria (local + público)</option></select>
<label>Para quem é isso?</label><select id="audience">${AUDIENCES.map(a => `<option>${a}</option>`).join("")}</select>
<p class="small">Ex.: trator usado no Agro = alcance local para Produtores rurais. Online também pode ter público.</p>
<label>WhatsApp com DDD (não aparece no card)</label><input id="whatsapp" inputmode="tel" placeholder="34 99999-9999" required>
<label style="font-weight:400"><input type="checkbox" id="consent" style="width:auto"> Autorizo mostrar meu WhatsApp só a quem clicar em “Pedir conversa”.</label>
<div id="msg"></div><button class="primary" style="width:100%">Publicar no mural de hoje</button>
</form></div></div>
<!-- modal: empresa / vitrine -->
<div class="overlay" id="ov-company" role="dialog" aria-modal="true" aria-label="Minha empresa na HOJE"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2>🏪 Minha empresa na HOJE</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<div class="tabs seg" id="ctabs"><button type="button" data-tab="cad" class="on">Empresa</button><button type="button" data-tab="vit">🛒 Vitrine HOJE</button><button type="button" data-tab="pan">Painel</button></div>
<div id="tab-cad">
<p class="small">Cadastre a empresa uma vez (nome, setor, bairro, WhatsApp) e receba um código de acesso. Com ele você abre o painel, publica a Vitrine do dia e mantém as ofertas: adicionar, marcar “acabou”, remover e encerrar. Supermercado: use a categoria Supermercado na Vitrine para entrar na comparação do dia.</p>
<form id="cform">
<label>Nome da empresa</label><input id="cname" maxlength="40" placeholder="Ex.: Supermercado Central" required>
<label>Setor</label><input id="csector" maxlength="40" placeholder="Ex.: Supermercado">
<label>Bairro</label><input id="cneigh" maxlength="40" placeholder="Ex.: Centro">
<label>WhatsApp da empresa com DDD</label><input id="cwhats" inputmode="tel" placeholder="34 99999-9999" required>
<label style="font-weight:400"><input type="checkbox" id="cconsent" style="width:auto"> Autorizo mostrar o WhatsApp só a quem pedir conversa.</label>
<div id="cmsg"></div><button class="primary" style="width:100%">Cadastrar empresa</button></form></div>
<div id="tab-vit" hidden>
<p class="small">Para mercado e empresa com várias promoções do dia: no mural aparece <b>1 card só</b> (“EMPRESA — N ofertas HOJE”) e a prateleira completa fica no perfil. No piloto está liberada para demonstração; será mensalidade de <b>R$ 147/mês</b> (fundador), sem taxa por oferta. Tudo expira à meia-noite.</p>
<form id="vform">
<label>Nome da empresa</label><input id="vname" maxlength="40" placeholder="Ex.: Supermercado Central" required>
<label>Categoria</label><select id="vcategory">${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<label>Cidade</label><input id="vcity" maxlength="40" value="Ibiá">
<label>Bairro (opcional)</label><input id="vneigh" maxlength="40" placeholder="Ex.: Centro">
<label>Ofertas de hoje — uma por linha, com preço/condição</label>
<textarea id="vitems" rows="6" placeholder="Frango inteiro R$ 9,99/kg&#10;Arroz 5kg R$ 21,90 | limite 2 por cliente&#10;Banana prata R$ 4,99/kg" required></textarea>
<p class="small">Item genérico sem preço/condição não entra. Limite opcional depois de “|”.</p>
<label>WhatsApp da empresa com DDD (não aparece no card)</label><input id="vwhatsapp" inputmode="tel" placeholder="34 99999-9999" required>
<label style="font-weight:400"><input type="checkbox" id="vconsent" style="width:auto"> Autorizo mostrar o WhatsApp só a quem pedir conversa.</label>
<div id="vmsg"></div><button class="primary" style="width:100%">Publicar Vitrine de hoje</button></form>
<hr style="border:none;border-top:1px solid var(--line);margin:16px 0">
<p class="small"><b>Já tem Vitrine hoje?</b> Adicione itens com o código da Vitrine + código de remoção. Para marcar “acabou” ou remover, use os botões na prateleira do seu card.</p>
<input id="vid" placeholder="Código da Vitrine"><input id="vcode" placeholder="Código de remoção de 6 números">
<textarea id="vadd" rows="3" placeholder="Novos itens, um por linha, com preço/condição"></textarea>
<button class="ghost" id="vaddbtn" style="width:100%">Adicionar itens à Vitrine</button><div id="vamsg"></div></div>
<div id="tab-pan" hidden>
<p class="small"><b>Painel da empresa</b> — código da empresa + código de acesso:</p>
<input id="cid" placeholder="Código da empresa"><input id="ccode" placeholder="Código de acesso de 6 números">
<button class="ghost" id="cpanel" style="width:100%">Abrir painel de hoje</button>
<div id="cpanelout"></div></div>
</div></div>
<!-- modal: filtros -->
<div class="overlay" id="ov-filters" role="dialog" aria-modal="true" aria-label="Filtros"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2>Filtros</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<label>Categoria</label><select id="fcat"><option value="">Todas categorias</option>${CATEGORIES.map(c => `<option>${c}</option>`).join("")}</select>
<label>Público</label><select id="faudience"><option value="">Todos os públicos</option>${AUDIENCES.filter(a=>a!=="Todos").map(a => `<option>${a}</option>`).join("")}</select>
<button class="primary" style="width:100%" data-close>Ver mural</button>
</div></div>
<!-- modal: ajuda / conta -->
<div class="overlay" id="ov-help" role="dialog" aria-modal="true" aria-label="Ajuda"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2>Como a HOJE funciona</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<p>☀️ <b>Só hoje:</b> postou hoje, aparece hoje. À meia-noite sai do mural.</p>
<p>1️⃣ <b>1 post por pessoa por dia</b> — ou posta, ou republica. Posição não se compra.</p>
<p>⏱️ <b>Destaques:</b> quem registra tempo entra na faixa urgente, do menor tempo para o maior.</p>
<p>🤝 <b>Encontro:</b> oferta e demanda da mesma categoria se encontram, com o motivo escrito no card. O WhatsApp só aparece a quem pedir conversa.</p>
<p>🚨 <b>Emergência médica: ligue 192 (SAMU) ou 193 (Bombeiros) primeiro.</b></p>
<p id="streak"></p><p id="reposted"></p>
<button class="ghost" id="demobtn" style="width:100%">👀 Ver demonstração (amostra fictícia)</button>
<hr style="border:none;border-top:1px solid var(--line);margin:16px 0">
<h2>Resolvido hoje?</h2>
<p class="small">Use o código de remoção que você recebeu ao postar.</p>
<input id="rid" placeholder="Código do post"><input id="rcode" placeholder="Código de remoção de 6 números">
<button class="ghost" id="resolve" style="width:100%">Marcar resolvido</button><div id="rmsg"></div>
</div></div>
<!-- modal: detalhe do post -->
<div class="overlay" id="ov-post-detail" role="dialog" aria-modal="true" aria-label="Detalhe do post"><div class="sheet">
<div class="grab"></div><div class="sheethead"><h2 id="detailtitle">Destaque de hoje</h2><button class="x" data-close aria-label="Fechar">✕</button></div>
<div id="detailout"></div></div></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let DATA={posts:[],matches:[],highlights:[],compare:[]},FILTER="todos",TYPEF="todos",DEMO=false,PHOTO="",QUERY="";
let V2=new URLSearchParams(location.search).get("v")==="2";
let V3=new URLSearchParams(location.search).get("v")==="3";
let V4=new URLSearchParams(location.search).get("v")==="4";
let toastTimer;function notify(m){const t=$("toast");if(!t)return;t.textContent=m;t.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove("show"),4200);}
function openSheet(id){$(id).classList.add("open");document.body.style.overflow="hidden";}
function closeSheets(){document.querySelectorAll(".overlay").forEach(o=>o.classList.remove("open"));document.body.style.overflow="";}
document.querySelectorAll(".overlay").forEach(o=>o.addEventListener("click",e=>{if(e.target===o)closeSheets();}));
document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",closeSheets));
document.addEventListener("keydown",e=>{if(e.key==="Escape")closeSheets();});
function demoData(){const now=Date.now(),min=6e4;
 const mk=(id,type,category,title,desc,price,name,kind,dur,extra)=>({id,type,category,title,desc,price,
  city:"Ibiá",neighborhood:"",reach:"local",audience:"Todos",name,createdAt:now-id*7*min,priceClear:!!price,
  kind:kind||"normal",kindLabel:kind||"Normal",durationMinutes:dur||0,normalPrice:"",
  expiresAt:dur?now+dur*min:null,highlight:!!dur,highlightExpired:false,photo:"",extraItems:extra||[],reposts:0});
 const vit=(id,name,items)=>({id,type:"oferta",category:"Supermercado",isVitrine:true,
  title:name+" — "+items.length+" ofertas HOJE",desc:items.slice(0,3).map(i=>i[0]).join(" • "),price:"",
  city:"Ibiá",neighborhood:"Centro",reach:"local",audience:"Todos",name,createdAt:now-id*11*min,priceClear:true,
  kind:"normal",kindLabel:"Normal",durationMinutes:0,expiresAt:null,highlight:false,photo:"",extraItems:[],
  items:items.map((i,x)=>({id:id+"i"+x,label:i[0]+" "+i[1],price:i[1],limit:i[2]||"",soldOut:false})),
  itemCount:items.length,reposts:0});
 const posts=[
  vit(1,"Supermercado Central (amostra)",[["Arroz 5kg","R$ 21,90","limite 2"],["Frango inteiro","R$ 9,99/kg"],["Banana prata","R$ 4,99/kg"],["Leite 1L","R$ 4,49"],["Café 500g","R$ 18,90"]]),
  vit(2,"Mercado Serra (amostra)",[["Arroz 5kg","R$ 23,50"],["Frango inteiro","R$ 10,49/kg"],["Banana prata","R$ 4,49/kg"],["Ovos 30un","R$ 16,90"]]),
  vit(3,"Atacarejo Ibiá (amostra)",[["Arroz 5kg","R$ 20,90","limite 3"],["Leite 1L","R$ 4,19"],["Açúcar 5kg","R$ 17,90"]]),
  mk(4,"demanda","Outros","Cachorro perdido no bairro Serra","Atende por Thor, coleira azul. Visto há pouco perto da praça.","","Família do Thor","🐶 Cachorro perdido",120),
  mk(5,"demanda","Transporte","Carona pra Araxá saindo em 30min","Divido a gasolina, saio do Centro.","","Paulo","🚗 Carona",30),
  mk(6,"oferta","Comida","Oferta relâmpago: bolo de cenoura","Últimas 3 unidades, retirar hoje.","R$ 25","Nay (amostra)","⚡ Oferta relâmpago",15,
     ["Bolo de laranja R$ 30","Bolo de fubá R$ 22"]),
  mk(7,"demanda","Transporte","Frete/encomenda pra Araxá hoje","Caixa pequena, pago na entrega.","","Loja Centro","📦 Frete / encomenda",60),
  mk(8,"oferta","Serviços","Guincho e socorro na estrada","Atendo Ibiá e região hoje.","","Auto Socorro (amostra)","🆘 Socorro / guincho",0),
  mk(9,"oferta","Beleza","Horário livre hoje às 16h","Corte + escova.","R$ 45","Studio (amostra)","Normal",0),
  mk(10,"demanda","Casa","Procuro faxina pra hoje","Apartamento pequeno no Centro.","","Mariana","Normal",0),
  mk(11,"oferta","Supermercado","Promoção HOJE: frango inteiro no Mercado Serra (amostra)","Retirar hoje no balcão, enquanto durar o estoque da amostra.","R$ 9,99/kg","Mercado Serra (amostra)","⚡ Oferta relâmpago",45)];
 posts[10].normalPrice="R$ 14,99/kg";
 posts[10].photo="data:image/svg+xml;utf8,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="560"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d5c38"/><stop offset="1" stop-color="#37e08b"/></linearGradient></defs><rect width="900" height="560" fill="url(#g)"/><circle cx="450" cy="250" r="130" fill="#b8ff5c" opacity=".85"/><circle cx="450" cy="250" r="88" fill="#0b1f14" opacity=".25"/></svg>');
 posts[3].reposts=47;posts[0].reposts=23;posts[5].reposts=12;posts[4].reposts=8;posts[7].reposts=5;
 posts.sort((a,b)=>(b.reposts||0)-(a.reposts||0)||b.createdAt-a.createdAt);
 const highlights=posts.filter(x=>x.highlight).sort((a,b)=>a.expiresAt-b.expiresAt);
 const groups={};posts.filter(x=>x.isVitrine).forEach(c=>c.items.forEach(i=>{
  const price=parseFloat(i.price.replace(/[^\\d,]/g,"").replace(",","."));
  const key=i.label.replace(/R\\$\\s?[\\d.,]+(\\/\\w+)?/,"").trim().toLowerCase();
  (groups[key]=groups[key]||[]).push({product:key,company:c.name,price,priceLabel:i.price});}));
 const compare=Object.values(groups).filter(g=>g.length>1).map(g=>g.sort((a,b)=>a.price-b.price));
 return {date:"amostra",serverNow:now,posts,highlights,matches:[],compare,
  stats:{posts:posts.length,encontros:3,destaques:highlights.length,republicacoes:95}};}
function streak(){try{const s=JSON.parse(localStorage.getItem("hoje-streak")||"{}");
 $("streak").textContent=s.count?("🔥 Sua sequência: "+s.count+" dia(s) postando na HOJE"):"";}catch{}}
function bumpStreak(){const today=new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 let s={};try{s=JSON.parse(localStorage.getItem("hoje-streak")||"{}")}catch{}
 if(s.last!==today){const y=new Date(Date.now()-864e5).toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 s={last:today,count:s.last===y?(s.count||0)+1:1};localStorage.setItem("hoje-streak",JSON.stringify(s));}streak();}
async function load(){if(DEMO){DATA=demoData();}
 else{const r=await fetch("/api/posts");DATA=await r.json();}
 $("headstats").innerHTML=DATA.stats.posts+" hoje • ⏱️ "+(DATA.stats.destaques||0)+"<br>🤝 "+DATA.stats.encontros+" • 🔁 "+(DATA.stats.republicacoes||0);
 $("stats").innerHTML=V4
  ? DATA.stats.posts+" posts hoje • 🤝 "+DATA.stats.encontros+" encontros possíveis"+(DEMO?" • 🎭 amostra fictícia":"")
  : '<span class="live-dot"></span> <b>Acontecendo agora</b> em Ibiá: '+DATA.stats.posts+" post(s) • "+(DATA.stats.destaques||0)+" destaque(s) • "+DATA.stats.encontros+" encontro(s) possível(is) • "+(DATA.stats.republicacoes||0)+" republicação(ões)"+
  (DEMO?"<br>🎭 AMOSTRA fictícia — cenário de ~5.000 usuários em Ibiá (não são dados reais)":"");
 renderStories();renderCompare();render();}
function remaining(p){const ms=p.expiresAt-Date.now();if(ms<=0)return "tempo encerrado";
 const m=Math.ceil(ms/6e4);return m<60?("⏱️ faltam "+m+" min"):("⏱️ faltam "+Math.floor(m/60)+"h"+String(m%60).padStart(2,"0"));}
function ago(ts){const m=Math.max(0,Math.floor((Date.now()-ts)/6e4));
 return m<1?"agora":m<60?("há "+m+" min"):("há "+Math.floor(m/60)+"h"+String(m%60).padStart(2,"0"));}
const AVCOLORS=["#e65100","#137333","#1a56db","#7b1fa2","#c2185b","#00838f","#5d4037","#3949ab"];
function avatar(name){const n=String(name||"H").trim();let h=0;for(const c of n)h=(h*31+c.charCodeAt(0))>>>0;
 return '<span class="avatar" style="background:'+AVCOLORS[h%AVCOLORS.length]+'" aria-hidden="true">'+esc(n[0].toUpperCase())+"</span>";}

/* v4-helpers:start */
function isPromo(p){return !!(p&&p.normalPrice&&p.price);}
function postType(p){if(p.isVitrine)return "vitrine";if(isPromo(p))return "promocao-hoje";
 if(p.kind&&p.kind!=="normal")return p.kind;return p.type;}
function promoOverlayHtml(p){return '<div class="promo-overlay"><span class="promo-normal">Preço Normal <s>'+esc(p.normalPrice)+'</s></span>'+
 '<span class="promo-hoje">Preço Promo HOJE '+esc(p.price)+"</span></div>";}
function typeGroup(p){if(p.isVitrine)return "vitrines";if(isPromo(p))return "promocoes";
 if(["cachorro","socorro","emergencia"].includes(p.kind))return "urgentes";
 return p.type==="demanda"?"demandas":"ofertas";}
const TYPE_META={promocoes:["🏷️","Promoção HOJE"],ofertas:["🟢","Oferta"],demandas:["🔵","Demanda"],
 vitrines:["🛒","Vitrine"],urgentes:["🚨","Urgente"]};
function filterByType(posts,f){return (!f||f==="todos")?posts:posts.filter(p=>typeGroup(p)===f);}
function cleanCardHtml(p,remainingFn){
 const g=typeGroup(p),meta=TYPE_META[g];
 const photo=p.photo?'<div class="photowrap"><img class="photo" src="'+p.photo+'" alt="Foto de hoje" loading="lazy">'+
  (isPromo(p)?promoOverlayHtml(p):"")+"</div>":"";
 const price=(p.price&&!isPromo(p))?'<span class="clean-price">'+esc(p.price)+"</span>":"";
 const vit=p.isVitrine?'<span class="clean-price">'+p.itemCount+" ofertas hoje</span>":"";
 const time=(p.highlight&&remainingFn)?'<span class="count clean-time">'+remainingFn(p)+"</span>":"";
 const where=esc(p.city)+(p.neighborhood?" • "+esc(p.neighborhood):"");
 return '<article class="card clean-card type-'+postType(p)+(p.highlight?" hl":"")+'" data-post-type="'+postType(p)+
  '" data-type-group="'+g+'" role="button" tabindex="0" aria-label="Abrir: '+esc(p.title)+
  '" onclick="openPost(\\''+p.id+'\\')">'+photo+
  "<h2>"+esc(p.title)+"</h2>"+
  '<div class="clean-row"><span class="type-tag '+g+'">'+meta[0]+" "+meta[1]+"</span>"+price+vit+
  '<span class="clean-meta">📍 '+where+"</span>"+time+"</div></article>";}
function sortFeedV4(posts,now){const t=now||Date.now();
 const timed=p=>p.expiresAt&&p.expiresAt>t;
 return [...posts].sort((a,b)=>{
  if(timed(a)&&timed(b))return a.expiresAt-b.expiresAt;
  if(timed(a))return -1;if(timed(b))return 1;
  return (b.reposts||0)-(a.reposts||0)||b.createdAt-a.createdAt;});}
/* v4-helpers:end */
function cardHtml(p,ms){let shelf="";
  if(p.isVitrine){
   shelf='<div class="shelf" id="shelf-'+p.id+'" hidden><p class="small"><b>Prateleira de hoje</b> — marque o que você quer e peça conversa com sua lista:</p>'+
    p.items.map(i=>'<label><input type="checkbox" class="pick-'+p.id+'" value="'+i.id+'" '+(i.soldOut?"disabled":"")+'>'+
     '<span class="'+(i.soldOut?"soldout":"")+'">'+esc(i.label)+(i.limit?' <span class="meta">('+esc(i.limit)+')</span>':"")+(i.soldOut?" — acabou":"")+'</span>'+
     '<span style="margin-left:auto;white-space:nowrap"><button type="button" class="ghost mini" onclick="vitem(\\''+p.id+'\\',\\''+i.id+'\\',\\'soldout\\')">acabou</button> '+
     '<button type="button" class="ghost mini" onclick="vitem(\\''+p.id+'\\',\\''+i.id+'\\',\\'remove\\')">remover</button></span></label>').join("")+
    '<div class="actions"><button class="primary" onclick="contactVitrine(\\''+p.id+'\\')">Pedir conversa com minha lista</button></div></div>';
  }
  const extra=(p.extraItems&&p.extraItems.length)
   ?'<div class="shelf" id="extra-'+p.id+'" hidden><p class="small"><b>Lista completa</b> (o principal está no card):</p>'+
     p.extraItems.map(x=>'<p>• '+esc(x)+"</p>").join("")+"</div>":"";
  const photo=p.photo?'<div class="photowrap"><img class="photo" src="'+p.photo+'" alt="Foto de hoje" loading="lazy">'+
   ((V4&&isPromo(p))?promoOverlayHtml(p)
    :'<span class="today-badge">📷 foto de hoje</span>'+((p.price&&!V4)?'<span class="price-overlay">HOJE '+esc(p.price)+"</span>":""))+"</div>":"";
  return '<article class="card type-'+postType(p)+(p.highlight?" hl":"")+(p.highlightExpired?" expired":"")+'" data-post-type="'+postType(p)+'" id="card-'+p.id+'">'+
  '<div class="posthead">'+avatar(p.name)+'<div class="who"><b>'+esc(p.name)+'</b>'+
  '<span class="meta">'+esc(p.city)+(p.neighborhood?" • "+esc(p.neighborhood):"")+(p.reach==="online"?" • online":"")+" • "+ago(p.createdAt)+"</span></div>"+
  (p.highlight?'<span class="count" style="margin-left:auto">'+remaining(p)+"</span>":"")+"</div>"+
  '<div class="badges"><span class="badge '+p.type+'">'+(p.type==="oferta"?"🟢 OFERTA":"🔵 DEMANDA")+'</span>'+
  '<span class="badge cat">'+esc(p.category)+'</span>'+(p.isVitrine?'<span class="badge vitrine-badge">🛒 Vitrine HOJE</span>':"")+
  ((p.kind&&p.kind!=="normal")?'<span class="badge selo">'+esc(p.kindLabel)+"</span>":"")+
  ((p.audience&&p.audience!=="Todos")?'<span class="badge aud">🎯 Para '+esc(p.audience)+"</span>":"")+
  (p.priceClear?'<span class="badge selo">✓ Preço claro</span>':"")+
  (p.reposts?'<span class="badge repost-badge">🔁 '+p.reposts+(p.reposts===1?" republicação":" republicações")+"</span>":"")+"</div>"+
  (p.highlightExpired?'<p class="meta">destaque encerrado — segue no mural de hoje</p>':"")+
  "<h2>"+esc(p.title)+"</h2>"+photo+(p.desc?"<p>"+esc(p.desc)+"</p>":"")+
  ((p.price&&(!p.photo||(V4&&!isPromo(p))))?'<p class="preco">'+esc(p.price)+"</p>":"")+
  (ms||[]).map(m=>'<p class="match">🤝 '+esc(m.reason)+"</p>").join("")+shelf+extra+
  '<div class="actions">'+(p.isVitrine
    ? '<button class="primary" onclick="toggleShelf(\\''+p.id+'\\')">Ver prateleira completa ('+p.itemCount+' ofertas)</button>'
    : '<button class="primary" onclick="contact(\\''+p.id+'\\')">💬 Pedir conversa</button>')+
  ((p.extraItems&&p.extraItems.length)?'<button class="ghost" onclick="toggleShelf(\\'extra-'+p.id+'\\')">+'+p.extraItems.length+" na lista</button>":"")+
  '<button class="ghost" onclick="repost(\\''+p.id+'\\',this)" aria-label="Republicar: usa seu post do dia">🔁 Republicar</button>'+
  '<button class="ghost" onclick="report(\\''+p.id+'\\',this)" aria-label="Denunciar">⚑</button></div></article>';}
function storyEmoji(p){const k=String(p.kindLabel||"");const m=k.match(/^\\S+/);
 return (p.kind&&p.kind!=="normal"&&m)?m[0]:(p.type==="oferta"?"🟢":"🔵");}
function renderStories(){const hs=(DATA.highlights||[]).filter(p=>p.expiresAt>Date.now());
 $("hlwrap").hidden=!hs.length;
 $("stories").innerHTML=hs.map(p=>'<button class="story" role="listitem" onclick="openPost(\\''+p.id+'\\')" aria-label="Destaque: '+esc(p.title)+", "+remaining(p)+'">'+
  '<span class="ring"><span class="ring-in">'+storyEmoji(p)+'</span></span><b>'+esc(p.name)+"</b><span>"+remaining(p).replace("⏱️ ","")+"</span></button>").join("");}
function openPost(id){const p=DATA.posts.find(x=>String(x.id)===String(id));if(!p)return;
 $("detailtitle").textContent=p.highlight?"Destaque de hoje":"Post de hoje";
 $("detailout").innerHTML=cardHtml(p,DATA.matches.filter(m=>m.a===p.id||m.b===p.id))+
  '<div class="card"><p class="small"><b>É seu post e já resolveu?</b> Informe o código de remoção que você recebeu ao postar:</p>'+
  '<input id="detail-rcode" placeholder="Código de remoção de 6 números" inputmode="numeric">'+
  '<button class="ghost" style="width:100%" onclick="resolveDetail(\\''+p.id+'\\')">✅ Marcar resolvido</button>'+
  '<div id="detail-rmsg"></div></div>';
 openSheet("ov-post-detail");}
async function resolveDetail(id){if(demoGuard())return;
 const r=await fetch("/api/resolve",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id,code:($("detail-rcode").value||"").trim()})});
 const d=await r.json();$("detail-rmsg").textContent=d.message||d.error||"";
 if(r.ok){notify(d.message||"Resolvido hoje.");closeSheets();load();}}

function renderTweets(){if(!V2||V3||V4)return;
 const hs=(DATA.highlights||[]).filter(p=>p.expiresAt>Date.now());
 $("tweets").innerHTML=hs.length?hs.map(p=>'<button class="tweet" role="listitem" onclick="openPost(\\''+p.id+'\\')" aria-label="Abrir destaque: '+esc(p.title)+'">'+
  avatar(p.name)+'<span class="tx"><b>'+esc(p.name)+'</b> <span class="tm">'+esc(p.city)+(p.neighborhood?" • "+esc(p.neighborhood):"")+" • "+ago(p.createdAt)+
  (p.reposts?" • 🔁 "+p.reposts:"")+'</span><span class="tt">'+storyEmoji(p)+" "+esc(p.title)+(p.price?" — "+esc(p.price):"")+"</span></span>"+
  '<span class="left">'+remaining(p).replace("⏱️ ","")+"</span></button>").join("")
  :'<p class="small" style="padding:12px 14px;margin:0">Nenhum destaque agora. Destaque é quem registra tempo — 15 min, 30 min, 1h…</p>';}
function renderPills(){if(!V3||V4)return;
 const hs=(DATA.highlights||[]).filter(p=>p.expiresAt>Date.now());
 $("pillwrap").style.display=hs.length?"block":"none";
 $("pills").innerHTML='<span class="pill-label">⏱️ <span class="live-dot"></span></span>'+hs.map(p=>{
  const mins=Math.ceil((p.expiresAt-Date.now())/6e4);
  return '<button class="pill'+(mins<=30?" urgent":"")+'" role="listitem" onclick="openPost(\\''+p.id+'\\')" aria-label="Abrir destaque: '+esc(p.title)+", "+remaining(p)+'">'+
  storyEmoji(p)+'<span class="pt">'+esc(p.title)+(p.price?" — "+esc(p.price):"")+'</span><span class="pc">'+remaining(p).replace("⏱️ faltam ","")+"</span></button>";}).join("");}
function deckEmoji(p){if(p.isVitrine)return "🛒";const e=storyEmoji(p);
 return (e==="🟢"||e==="🔵")?(p.type==="oferta"?"🟢":"🔵"):e;}
function tcardHtml(p,ms){
 const photo='<div class="tphoto">'+(p.photo?'<img src="'+p.photo+'" alt="Foto de hoje" loading="lazy">'
   :'<span class="bigemoji" aria-hidden="true">'+deckEmoji(p)+"</span>")+
  (p.highlight?'<span class="count">'+remaining(p)+"</span>":"")+
  (p.photo?'<span class="today-badge">📷 foto de hoje</span>':"")+
  (p.price?'<span class="price-overlay">HOJE '+esc(p.price)+"</span>":"")+"</div>";
 return '<article class="tcard'+(p.highlightExpired?" expired":"")+'">'+photo+'<div class="tbody">'+
  '<div class="posthead">'+avatar(p.name)+'<div class="who"><b>'+esc(p.name)+'</b>'+
  '<span class="meta">'+esc(p.city)+(p.neighborhood?" • "+esc(p.neighborhood):"")+(p.reach==="online"?" • online":"")+" • "+ago(p.createdAt)+"</span></div></div>"+
  '<div class="badges"><span class="badge '+p.type+'">'+(p.type==="oferta"?"🟢 OFERTA":"🔵 DEMANDA")+'</span>'+
  '<span class="badge cat">'+esc(p.category)+'</span>'+(p.isVitrine?'<span class="badge vitrine-badge">🛒 Vitrine HOJE</span>':"")+
  ((p.kind&&p.kind!=="normal")?'<span class="badge selo">'+esc(p.kindLabel)+"</span>":"")+
  ((p.audience&&p.audience!=="Todos")?'<span class="badge aud">🎯 Para '+esc(p.audience)+"</span>":"")+
  (p.priceClear?'<span class="badge selo">✓ Preço claro</span>':"")+
  (p.reposts?'<span class="badge repost-badge">🔁 '+p.reposts+(p.reposts===1?" republicação":" republicações")+"</span>":"")+"</div>"+
  "<h2>"+esc(p.title)+"</h2>"+(p.desc?"<p>"+esc(p.desc)+"</p>":"")+
  (p.price&&!p.photo?'<p class="preco">'+esc(p.price)+"</p>":"")+
  (ms||[]).map(m=>'<p class="match">🤝 '+esc(m.reason)+"</p>").join("")+
  '<div class="actions">'+(p.isVitrine
    ? '<button class="primary" onclick="openPost(\\''+p.id+'\\')">🛒 Ver prateleira ('+p.itemCount+' ofertas)</button>'
    : '<button class="primary" onclick="contact(\\''+p.id+'\\')">💬 Pedir conversa</button>')+
  ((p.extraItems&&p.extraItems.length)?'<button class="ghost" onclick="openPost(\\''+p.id+'\\')">+'+p.extraItems.length+" na lista</button>":"")+
  '<button class="ghost" onclick="repost(\\''+p.id+'\\',this)" aria-label="Republicar: usa seu post do dia">🔁</button>'+
  '<button class="ghost" onclick="report(\\''+p.id+'\\',this)" aria-label="Denunciar">⚑</button></div></div></article>';}
function renderDeck(posts){if(V4||(!V2&&!V3))return;
 $("deck").innerHTML=posts.length?posts.map(p=>tcardHtml(p,DATA.matches.filter(m=>m.a===p.id||m.b===p.id))).join("")
  :'<div class="card empty" style="flex:1">Nada por aqui ainda hoje.<br>Seja a primeira pessoa a postar. ☀️</div>';
 deckCount();}
function deckStep(){const c=$("deck").querySelector(".tcard");return c?c.offsetWidth+14:$("deck").clientWidth;}
function deckCount(){const d=$("deck"),n=d.querySelectorAll(".tcard").length;
 $("deckcount").textContent=n?((Math.min(n,Math.round(d.scrollLeft/deckStep())+1))+" / "+n):"";}
function renderCompare(){const cs=DATA.compare||[];$("comparebox").hidden=V4||!cs.length;$("comparebox2").hidden=!cs.length;
 const html=cs.map(g=>'<p><b>'+esc(g[0].product)+"</b><br>"+
  g.map((x,i)=>(i===0?"🏆 ":"")+esc(x.company)+": <b>"+esc(x.priceLabel)+"</b>").join(" • ")+"</p>").join("");
 $("compare").innerHTML=html;$("compare2").innerHTML=html;}
function render(){const cat=$("fcat").value,aud=$("faudience").value,q=QUERY.toLowerCase();
 const posts=DATA.posts.filter(p=>(FILTER==="todos"||p.type===FILTER)&&(!cat||p.category===cat)&&
  (!aud||p.audience===aud||p.audience==="Todos")&&
  (!q||(p.title+" "+p.desc+" "+p.name+" "+p.category).toLowerCase().includes(q)));
 const feed=V4?sortFeedV4(filterByType(posts,TYPEF)):posts;
 const muralHtml=feed.length?feed.map(p=>V4?cleanCardHtml(p,remaining)
   :cardHtml(p,DATA.matches.filter(m=>m.a===p.id||m.b===p.id))).join("")
  :'<div class="card empty">Nada por aqui ainda hoje.<br>Seja a primeira pessoa a postar. ☀️</div>';
 $("mural").innerHTML=muralHtml;$("mural2").innerHTML=muralHtml;
 document.querySelectorAll("#filters2 .chip[data-f2]").forEach(x=>x.classList.toggle("on",x.dataset.f2===FILTER));
 renderTweets();renderPills();renderDeck(feed);}
function toggleShelf(id){const el=$(id.startsWith("extra-")?id:"shelf-"+id);if(el)el.hidden=!el.hidden;}
function demoGuard(){if(DEMO){notify("🎭 Isto é uma AMOSTRA fictícia para demonstração. Saia do modo demo para usar o mural real.");return true;}return false;}
async function contactVitrine(id){if(demoGuard())return;
 const items=[...document.querySelectorAll(".pick-"+id+":checked")].map(x=>x.value);
 const r=await fetch("/api/contact",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id,items})});
 const d=await r.json();if(d.whatsapp)location.href=d.whatsapp;else notify(d.error||"Não deu agora.");}
async function vitem(vid,itemId,action){
 const code=($("vcode").value||"").trim();if(!code){$("vid").value=vid;openSheet("ov-company");document.querySelector('[data-tab="vit"]').click();notify("Informe o código de remoção da Vitrine e toque de novo em acabou/remover.");$("vcode").focus();return;}
 $("vid").value=vid;$("vcode").value=code;
 const path=action==="soldout"?"/api/vitrine/soldout":"/api/vitrine/remove-item";
 const r=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id:vid,code,itemId,soldOut:true})});
 const d=await r.json();if(!r.ok){notify(d.error||"Não deu.");return;}load();}
async function contact(id){if(demoGuard())return;const r=await fetch("/api/contact",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id})});
 const d=await r.json();if(d.whatsapp)location.href=d.whatsapp;else notify(d.error||"Não deu agora.");}
function repostSelo(){try{const s=JSON.parse(localStorage.getItem("hoje-repost")||"{}");
 const today=new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 $("reposted").textContent=s.date===today?("🔁 Você republicou hoje"+(s.title?(': "'+s.title+'"'):"")+" — esse foi seu post do dia. Obrigado por impulsionar!"):"";}catch{}}
async function repost(id,btn){if(demoGuard())return;
 if(btn&&btn.dataset.arm!=="1"){btn.dataset.arm="1";btn.textContent="🔁 Confirmar? Usa seu post do dia";return;}
 const whatsapp=($("whatsapp").value||"").trim();
 if(!whatsapp){openSheet("ov-post");notify("Informe seu WhatsApp com DDD no formulário (não aparece no card) e toque Republicar de novo. Republicar usa seu único post de hoje.");$("whatsapp").focus();if(btn){btn.dataset.arm="";btn.textContent="🔁 Republicar";}return;}
 const r=await fetch("/api/repost",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id,whatsapp})});
 const d=await r.json();
 if(!r.ok){notify(d.error||"Não deu para republicar.");if(btn){btn.dataset.arm="";btn.textContent="🔁 Republicar";}return;}
 const today=new Date().toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
 const card=DATA.posts.find(x=>x.id===id);
 localStorage.setItem("hoje-repost",JSON.stringify({date:today,title:card?card.title:""}));
 repostSelo();notify(d.message);load();}
async function report(id,btn){if(demoGuard())return;if(btn&&btn.dataset.arm!=="1"){btn.dataset.arm="1";btn.textContent="Confirmar?";return;}
 await fetch("/api/report",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id})});
 notify("Denúncia registrada. Obrigado.");load();}
function setFilter(f){FILTER=f;document.querySelectorAll("#filters .chip[data-f]").forEach(x=>x.classList.toggle("on",x.dataset.f===f));render();}
$("filters").addEventListener("click",e=>{const b=e.target.closest("button[data-f]");if(b)setFilter(b.dataset.f);});
$("typechips").addEventListener("click",e=>{const b=e.target.closest("button[data-tf]");if(!b)return;
 TYPEF=b.dataset.tf;document.querySelectorAll("#typechips .chip").forEach(x=>x.classList.toggle("on",x===b));render();});
$("search").addEventListener("input",e=>{QUERY=e.target.value.trim();render();});
$("filterbtn").addEventListener("click",()=>openSheet("ov-filters"));
$("fcat").addEventListener("change",render);$("faudience").addEventListener("change",render);
function goSuper(){$("fcat").value="Supermercado";setFilter("todos");
 if(V3||V4){openSheet("ov-secondary");}
 else $("comparebox").scrollIntoView({behavior:"smooth"});}
$("superchip").addEventListener("click",goSuper);
$("typeseg").addEventListener("click",e=>{const b=e.target.closest("button[data-t]");if(!b)return;
 $("type").value=b.dataset.t;document.querySelectorAll("#typeseg button").forEach(x=>x.classList.toggle("on",x===b));});
$("ctabs").addEventListener("click",e=>{const b=e.target.closest("button[data-tab]");if(!b)return;
 document.querySelectorAll("#ctabs button").forEach(x=>x.classList.toggle("on",x===b));
 ["cad","vit","pan"].forEach(t=>$("tab-"+t).hidden=t!==b.dataset.tab);});
function navOn(id){document.querySelectorAll("nav.bottom button").forEach(x=>x.classList.toggle("on",x.id===id));}
$("nav-mural").addEventListener("click",()=>{navOn("nav-mural");$("fcat").value="";TYPEF="todos";document.querySelectorAll("#typechips .chip").forEach(x=>x.classList.toggle("on",x.dataset.tf==="todos"));setFilter("todos");window.scrollTo({top:0,behavior:"smooth"});});
$("nav-hl").addEventListener("click",()=>{navOn("nav-hl");
 if(V4){window.scrollTo({top:0,behavior:"smooth"});notify("No visual 4 os destaques ficam no próprio feed, do menor tempo restante para o maior.");return;}
 const target=V3?$("pillwrap"):V2?$("tweetwrap"):$("hlwrap");
 if((V3&&$("pillwrap").style.display==="none")||(!V2&&!V3&&$("hlwrap").hidden)){notify("Nenhum destaque agora. Destaque é quem registra tempo: 15 min, 30 min, 1h… do menor tempo para o maior.");}
 else target.scrollIntoView({behavior:"smooth"});});
$("nav-post").addEventListener("click",()=>openSheet("ov-post"));
$("nav-super").addEventListener("click",()=>{navOn("nav-super");goSuper();});
$("nav-company").addEventListener("click",()=>openSheet("ov-company"));
$("helpbtn").addEventListener("click",()=>{streak();repostSelo();openSheet("ov-help");});
$("form").addEventListener("submit",async e=>{e.preventDefault();$("msg").textContent="Publicando…";
 if(demoGuard()){$("msg").textContent="";return;}
 const body={type:$("type").value,category:$("category").value,title:$("title").value,desc:$("desc").value,
 price:$("price").value,normalPrice:$("normalprice").value,name:$("name").value,city:$("city").value,neighborhood:$("neighborhood").value,
 kind:$("kind").value,durationMinutes:+$("duration").value,extraItemsText:$("extra").value,photo:PHOTO,
 reach:$("reach").value,audience:$("audience").value,
 whatsapp:$("whatsapp").value,consent:$("consent").checked};
 const r=await fetch("/api/posts",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
 const d=await r.json();
 if(!r.ok){$("msg").textContent="⚠️ "+(d.error||"Não deu para publicar.");return;}
 bumpStreak();
 $("msg").textContent="✅ Publicado! Código do post: "+d.id+" • Código de remoção: "+d.removalCode+" (guarde!)"+
  (d.matches.length?"\\n🤝 Já há encontro possível: "+d.matches.map(m=>m.reason).join(" "):"\\nAinda sem encontro — ele aparece no mural quando surgir o par de hoje.");
 e.target.reset();$("city").value="Ibiá";$("type").value="oferta";
 document.querySelectorAll("#typeseg button").forEach(x=>x.classList.toggle("on",x.dataset.t==="oferta"));
 PHOTO="";$("photoprev").innerHTML="";load();
 setTimeout(()=>{closeSheets();window.scrollTo({top:0,behavior:"smooth"});},1600);});
$("resolve").addEventListener("click",async()=>{const r=await fetch("/api/resolve",{method:"POST",
 headers:{"content-type":"application/json"},body:JSON.stringify({id:$("rid").value.trim(),code:$("rcode").value.trim()})});
 const d=await r.json();$("rmsg").textContent=d.message||d.error||"";if(r.ok)load();});
$("vform").addEventListener("submit",async e=>{e.preventDefault();$("vmsg").textContent="Publicando Vitrine…";
 if(demoGuard()){$("vmsg").textContent="";return;}
 const body={name:$("vname").value,category:$("vcategory").value,city:$("vcity").value,neighborhood:$("vneigh").value,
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
$("kind").addEventListener("change",()=>{$("emergwarn").hidden=$("kind").value!=="emergencia";});
$("photo").addEventListener("change",e=>{const f=e.target.files[0];if(!f)return;
 const img=new Image();img.onload=()=>{const scale=Math.min(1,900/img.width);
  const cv=document.createElement("canvas");cv.width=img.width*scale;cv.height=img.height*scale;
  cv.getContext("2d").drawImage(img,0,0,cv.width,cv.height);
  PHOTO=cv.toDataURL("image/jpeg",0.72);
  $("photoprev").innerHTML='<div class="photowrap"><img class="photo" src="'+PHOTO+'"><span class="today-badge">📷 foto de hoje</span></div><p class="small">Comprimida no aparelho. Some em até 24h.</p>';
  URL.revokeObjectURL(img.src);};img.src=URL.createObjectURL(f);});
function toggleDemo(){DEMO=!DEMO;
 $("demobtn").textContent=DEMO?"✅ Sair da demonstração (voltar ao mural real)":"👀 Ver demonstração (amostra fictícia)";
 $("demochip").classList.toggle("on",DEMO);
 $("demobanner").innerHTML=DEMO?'<div class="demo-banner">🎭 AMOSTRA — dados fictícios para demonstração.<br>Nada aqui é real: mercados, pessoas e preços são inventados para mostrar como a HOJE fica com a cidade dentro.</div>':"";
 load();}
$("demobtn").addEventListener("click",()=>{closeSheets();toggleDemo();});
$("demochip").addEventListener("click",toggleDemo);
if(new URLSearchParams(location.search).get("demo")==="1")toggleDemo();
$("cform").addEventListener("submit",async e=>{e.preventDefault();if(demoGuard())return;
 const r=await fetch("/api/company",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({name:$("cname").value,sector:$("csector").value,neighborhood:$("cneigh").value,
   city:"Ibiá",whatsapp:$("cwhats").value,consent:$("cconsent").checked})});
 const d=await r.json();
 $("cmsg").textContent=r.ok?("✅ "+d.message+" Código da empresa: "+d.id+(d.code?" • Código de acesso: "+d.code+" (guarde!)":"")):("⚠️ "+(d.error||"Não deu."));
 if(r.ok){$("cid").value=d.id;if(d.code)$("ccode").value=d.code;
  $("vname").value=$("cname").value;$("vneigh").value=$("cneigh").value;$("vwhatsapp").value=$("cwhats").value;}});
$("cpanel").addEventListener("click",async()=>{if(demoGuard())return;
 const r=await fetch("/api/company/panel",{method:"POST",headers:{"content-type":"application/json"},
  body:JSON.stringify({id:$("cid").value.trim(),code:$("ccode").value.trim()})});
 const d=await r.json();
 if(!r.ok){$("cpanelout").innerHTML='<p class="small">⚠️ '+esc(d.error||"Não deu.")+"</p>";return;}
 $("cpanelout").innerHTML='<p><b>'+esc(d.company.name)+"</b> • "+esc(d.company.sector)+" • "+esc(d.company.neighborhood||d.company.city)+"</p>"+
  (d.today.length?d.today.map(p=>cardHtml(p,[])).join("")
   :'<p class="small">Nada publicado hoje ainda. Use a aba Vitrine HOJE para publicar as ofertas do dia — manutenção (acabou/remover/adicionar) fica no card e no formulário da Vitrine.</p>');
 $("vname").value=d.company.name;$("vneigh").value=d.company.neighborhood||"";});
setInterval(()=>{if(!document.hidden&&!document.querySelector(".overlay.open"))load();},20000);
function applyV2(){document.body.classList.toggle("v2",V2&&!V3&&!V4);
 document.body.classList.toggle("v3",V3&&!V4);
 document.body.classList.toggle("v4",V4);
 $("v2chip").textContent=V2?"↩️ Voltar ao visual 1":"🎨 Testar visual 2";
 $("v2chip").classList.toggle("on",V2);
 $("v3chip").classList.toggle("on",V3);
 $("v4chip").textContent=V4?"↩️ Voltar ao visual 1":"🌿 Testar visual 4";
 $("v4chip").classList.toggle("on",V4);render();}
function setVisual(n){V2=n===2;V3=n===3;V4=n===4;
 const u=new URL(location.href);if(n===1)u.searchParams.delete("v");else u.searchParams.set("v",String(n));
 history.replaceState(null,"",u);closeSheets();applyV2();window.scrollTo({top:0,behavior:"smooth"});}
$("v2chip").addEventListener("click",()=>setVisual(V2?1:2));
$("v3chip").addEventListener("click",()=>setVisual(3));
$("v4chip").addEventListener("click",()=>setVisual(V4?1:4));
$("menubtn").addEventListener("click",()=>openSheet("ov-secondary"));
document.querySelectorAll("[data-visual]").forEach(b=>b.addEventListener("click",()=>setVisual(+b.dataset.visual)));
$("filters2").addEventListener("click",e=>{const b=e.target.closest("button[data-f2]");if(b)setFilter(b.dataset.f2);});
$("search2").addEventListener("input",e=>{QUERY=e.target.value.trim();$("search").value=QUERY;render();});
$("filterbtn2").addEventListener("click",()=>openSheet("ov-filters"));
$("superchip2").addEventListener("click",goSuper);
$("demochip2").addEventListener("click",()=>{closeSheets();toggleDemo();});
$("deckprev").addEventListener("click",()=>$("deck").scrollBy({left:-deckStep(),behavior:"smooth"}));
$("decknext").addEventListener("click",()=>$("deck").scrollBy({left:deckStep(),behavior:"smooth"}));
$("deck").addEventListener("scroll",()=>requestAnimationFrame(deckCount),{passive:true});
(function(){const d=$("deck");let down=false,sx=0,sl=0;
 d.addEventListener("pointerdown",e=>{if(e.pointerType!=="mouse")return;down=true;sx=e.clientX;sl=d.scrollLeft;d.classList.add("dragging");});
 window.addEventListener("pointermove",e=>{if(down)d.scrollLeft=sl-(e.clientX-sx);});
 window.addEventListener("pointerup",()=>{down=false;d.classList.remove("dragging");});})();
setInterval(()=>{renderStories();renderTweets();renderPills();},30000);
streak();repostSelo();if(V2||V3||V4)applyV2();load();
</script><div class="toast" id="toast" role="status" aria-live="polite"></div></body></html>`;

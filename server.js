const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.json({ limit: "20kb" }));

// Chat CAPTA+: credenciais ficam exclusivamente nas variáveis de ambiente do Render.
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const adminSessions = new Map();
const requestCounts = new Map();

function clientIp(req) {
  return (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").toString().split(",")[0].trim();
}
function rateLimit(req, res, key, max = 30, windowMs = 60000) {
  const now = Date.now();
  const id = key + ":" + clientIp(req);
  const old = requestCounts.get(id);
  if (!old || now - old.start > windowMs) requestCounts.set(id, { start: now, count: 1 });
  else old.count++;
  const current = requestCounts.get(id);
  if (current.count > max) { res.status(429).json({ error: "Muitas tentativas. Aguarde um pouco." }); return false; }
  return true;
}
function requireSupabase(res) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    res.status(503).json({ error: "Chat ainda não configurado no servidor." });
    return false;
  }
  return true;
}
async function supabaseRequest(tablePath, method = "GET", body = null, prefer = "") {
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: "Bearer " + SUPABASE_SERVICE_ROLE_KEY,
    "Content-Type": "application/json"
  };
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(SUPABASE_URL + "/rest/v1/" + tablePath, {
    method, headers, body: body === null ? undefined : JSON.stringify(body)
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) {
    const message = data && data.message ? data.message : "Falha ao acessar o banco de dados.";
    throw new Error(message);
  }
  return data;
}
function getAdminSession(req) {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)capta_admin=([^;]+)/);
  if (!match) return null;
  const token = decodeURIComponent(match[1]);
  const expires = adminSessions.get(token);
  if (!expires || expires < Date.now()) { adminSessions.delete(token); return null; }
  return token;
}
function requireAdmin(req, res, next) {
  if (!getAdminSession(req)) return res.status(401).json({ error: "Acesso administrativo necessário." });
  next();
}


// Arquivos de imagem ficam na pasta "imagens", na raiz do projeto.
// Exemplo: imagens/o-que-fazemos.png
app.use("/imagens", express.static(path.join(__dirname, "imagens")));
app.use(express.static(path.join(__dirname, "public")));

const WHATSAPP_NUMBER = "5542998753570";
const INSTAGRAM_URL = "https://www.instagram.com/capta.plus/";
const SITE_URL = "https://captapluss.onrender.com";

// API pública do chat: o banco é acessado somente pelo servidor.
app.post("/api/chat/start", async (req, res) => {
  if (!rateLimit(req, res, "chat-start", 8)) return;
  if (!requireSupabase(res)) return;
  const name = String(req.body?.name || "").trim().slice(0, 80);
  if (!name) return res.status(400).json({ error: "Informe seu nome." });
  try {
    const rows = await supabaseRequest("conversas?select=id,nome_do_cliente,status,criado_em", "POST", { nome_do_cliente: name, status: "aberta" }, "return=representation");
    if (!rows || !rows[0]) throw new Error("Não foi possível iniciar a conversa.");
    res.json({ id: rows[0].id });
  } catch (error) { console.error("Chat start:", error.message); res.status(500).json({ error: "Não foi possível iniciar o chat agora." }); }
});
app.get("/api/chat/:id/messages", async (req, res) => {
  if (!rateLimit(req, res, "chat-read", 60)) return;
  if (!requireSupabase(res)) return;
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Conversa inválida." });
  try {
    const rows = await supabaseRequest("mensagens?select=id,remetente,mensagem,criado_em&conversation_id=eq." + encodeURIComponent(req.params.id) + "&order=criado_em.asc&limit=200");
    res.json((rows || []).map(m => ({ id: m.id, sender: m.remetente === "admin" ? "admin" : "client", message: m.mensagem, created_at: m.criado_em })));
  } catch (error) { console.error("Chat read:", error.message); res.status(500).json({ error: "Não foi possível carregar as mensagens." }); }
});
app.post("/api/chat/:id/messages", async (req, res) => {
  if (!rateLimit(req, res, "chat-send", 25)) return;
  if (!requireSupabase(res)) return;
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Conversa inválida." });
  const message = String(req.body?.message || "").trim().slice(0, 1500);
  if (!message) return res.status(400).json({ error: "Digite uma mensagem." });
  try {
    await supabaseRequest("mensagens", "POST", { conversation_id: req.params.id, remetente: "cliente", mensagem: message }, "return=minimal");
    res.json({ ok: true });
  } catch (error) { console.error("Chat send:", error.message); res.status(500).json({ error: "Não foi possível enviar a mensagem." }); }
});

// Login e painel administrativo do chat.
app.get("/admin", (req, res) => {
  res.type("html").send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CAPTA+ | Administração</title><style>
  *{box-sizing:border-box}body{margin:0;background:#050914;color:#f5f8ff;font:15px Arial,sans-serif}header{padding:18px 24px;background:#0b1424;border-bottom:1px solid #24364f;display:flex;justify-content:space-between;align-items:center}main{max-width:1100px;margin:30px auto;padding:0 16px}.panel{background:#0b1424;border:1px solid #24364f;border-radius:14px;padding:20px}input,button{font:inherit;border-radius:8px;padding:11px;border:1px solid #29415f}input{background:#07101e;color:white}button{background:#0874ff;color:white;border:0;font-weight:bold;cursor:pointer}.login{max-width:390px;margin:70px auto}.layout{display:grid;grid-template-columns:320px 1fr;gap:16px}.list{min-height:420px;max-height:65vh;overflow:auto}.conv{display:block;width:100%;text-align:left;background:#101d31;border:1px solid #29415f;margin:7px 0;padding:12px}.chat{height:55vh;overflow:auto;display:flex;flex-direction:column;gap:9px;padding:12px}.bubble{padding:10px 12px;background:#172a43;border-radius:10px;max-width:80%;overflow-wrap:anywhere}.bubble.admin{align-self:flex-end;background:#075dbd}.send{display:flex;gap:8px}.send input{flex:1;min-width:0}.muted{color:#9baac0}@media(max-width:700px){.layout{grid-template-columns:1fr}.list{max-height:220px}.chat{height:45vh}}
  </style></head><body><header><strong>CAPTA+ · Atendimento</strong><button id="logout" style="display:none">Sair</button></header><main><section id="login" class="panel login"><h2>Painel administrativo</h2><p class="muted">Entre para visualizar e responder clientes.</p><form id="loginForm"><input id="password" type="password" placeholder="Senha de administrador" required style="width:100%;margin-bottom:12px"><button style="width:100%">Entrar</button></form><p id="loginError" class="muted"></p></section><section id="dashboard" style="display:none"><div class="layout"><div class="panel"><h3>Conversas</h3><div id="conversationList" class="list">Carregando...</div></div><div class="panel"><h3 id="chatTitle">Selecione uma conversa</h3><div id="adminMessages" class="chat"></div><form id="replyForm" class="send"><input id="reply" placeholder="Escreva sua resposta..." maxlength="1500" disabled><button id="replyButton" disabled>Enviar</button></form></div></div></section></main><script>
  const $=id=>document.getElementById(id);let active=null,known=[];async function call(url,opts={}){const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Erro');return d;}
  function showDashboard(){ $('login').style.display='none';$('dashboard').style.display='block';$('logout').style.display='block';loadConversations();setInterval(loadConversations,5000);setInterval(()=>{if(active)loadMessages(active);},3000); }
  $('loginForm').onsubmit=async e=>{e.preventDefault();try{await call('/api/admin/login',{method:'POST',body:JSON.stringify({password:$('password').value})});showDashboard();}catch(err){$('loginError').textContent=err.message;}};
  $('logout').onclick=async()=>{await call('/api/admin/logout',{method:'POST'}).catch(()=>{});location.reload();};
  async function loadConversations(){try{const rows=await call('/api/admin/conversations');$('conversationList').innerHTML='';rows.forEach(c=>{const b=document.createElement('button');b.className='conv';b.textContent=c.customer_name+' · '+(['open','aberta'].includes(String(c.status).toLowerCase())?'Aberta':'Encerrada');b.onclick=()=>{active=c.id;$('chatTitle').textContent=c.customer_name;$('reply').disabled=false;$('replyButton').disabled=false;loadMessages(c.id);};$('conversationList').appendChild(b);});if(!rows.length)$('conversationList').textContent='Nenhuma conversa ainda.';}catch(e){$('conversationList').textContent=e.message;}}
  async function loadMessages(id){try{const rows=await call('/api/admin/conversations/'+id+'/messages');const box=$('adminMessages');box.innerHTML='';rows.forEach(m=>{const d=document.createElement('div');d.className='bubble '+(m.sender==='admin'?'admin':'');d.textContent=(m.sender==='admin'?'Você: ':'Cliente: ')+m.message;box.appendChild(d);});box.scrollTop=box.scrollHeight;}catch(e){}}
  $('replyForm').onsubmit=async e=>{e.preventDefault();const message=$('reply').value.trim();if(!message||!active)return;$('reply').value='';try{await call('/api/admin/conversations/'+active+'/messages',{method:'POST',body:JSON.stringify({message})});loadMessages(active);}catch(err){alert(err.message);$('reply').value=message;}};
  call('/api/admin/me').then(showDashboard).catch(()=>{});
  </script></body></html>`);
});
app.post("/api/admin/login", (req, res) => {
  if (!rateLimit(req, res, "admin-login", 8)) return;
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: "Configure ADMIN_PASSWORD nas variáveis do Render." });
  const password = String(req.body?.password || "");
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: "Senha incorreta." });
  const token = require("crypto").randomBytes(32).toString("hex");
  adminSessions.set(token, Date.now() + 8 * 60 * 60 * 1000);
  res.setHeader("Set-Cookie", "capta_admin=" + token + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800");
  res.json({ ok: true });
});
app.get("/api/admin/me", requireAdmin, (req, res) => res.json({ ok: true }));
app.post("/api/admin/logout", (req, res) => {
  const token = getAdminSession(req); if (token) adminSessions.delete(token);
  res.setHeader("Set-Cookie", "capta_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0"); res.json({ ok: true });
});
app.get("/api/admin/conversations", requireAdmin, async (req, res) => {
  if (!requireSupabase(res)) return;
  try { const rows = await supabaseRequest("conversas?select=id,nome_do_cliente,status,criado_em&order=criado_em.desc&limit=100"); res.json((rows || []).map(c => ({ id: c.id, customer_name: c.nome_do_cliente, status: c.status, created_at: c.criado_em }))); }
  catch (error) { console.error("Admin conversations:", error.message); res.status(500).json({ error: "Não foi possível carregar as conversas." }); }
});
app.get("/api/admin/conversations/:id/messages", requireAdmin, async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Conversa inválida." });
  try { const rows = await supabaseRequest("mensagens?select=id,remetente,mensagem,criado_em&conversation_id=eq." + encodeURIComponent(req.params.id) + "&order=criado_em.asc&limit=500"); res.json((rows || []).map(m => ({ id: m.id, sender: m.remetente === "admin" ? "admin" : "client", message: m.mensagem, created_at: m.criado_em }))); }
  catch (error) { console.error("Admin messages:", error.message); res.status(500).json({ error: "Não foi possível carregar as mensagens." }); }
});
app.post("/api/admin/conversations/:id/messages", requireAdmin, async (req, res) => {
  if (!requireSupabase(res)) return;
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: "Conversa inválida." });
  const message = String(req.body?.message || "").trim().slice(0, 1500);
  if (!message) return res.status(400).json({ error: "Digite uma resposta." });
  try { await supabaseRequest("mensagens", "POST", { conversation_id: req.params.id, remetente: "admin", mensagem: message }, "return=minimal"); res.json({ ok: true }); }
  catch (error) { console.error("Admin reply:", error.message); res.status(500).json({ error: "Não foi possível enviar a resposta." }); }
});

app.get("/", (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CAPTA+ | Presença Digital e Marketing em Irati e Região</title>
  <meta name="description" content="A CAPTA+ ajuda empresas de Irati e região a fortalecer sua presença digital com sites profissionais, Google, Instagram e estratégias de marketing digital.">
  <meta name="theme-color" content="#050914">
  <meta property="og:title" content="CAPTA+ | Presença Digital que Conecta">
  <meta property="og:description" content="Sua empresa mais forte no digital. Conheça as soluções da CAPTA+ em Irati e região.">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${SITE_URL}">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700;800&family=Manrope:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg: #050914;
      --bg-soft: #080f1d;
      --panel: #0b1424;
      --panel-2: #0e1a2d;
      --line: rgba(148, 175, 215, .15);
      --text: #f5f8ff;
      --muted: #9baac0;
      --blue: #1677ff;
      --cyan: #21c8f6;
      --green: #25d366;
      --radius: 20px;
      --max: 1180px;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html { scroll-behavior: smooth; scroll-padding-top: 90px; }
    body {
      font-family: "DM Sans", Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.65;
      overflow-x: hidden;
    }
    a { color: inherit; }
    button, input, textarea, select { font: inherit; }
    .container { width: min(var(--max), calc(100% - 44px)); margin: 0 auto; }
    .section { padding: 105px 0; position: relative; }
    .eyebrow {
      display: inline-flex; align-items: center; gap: 10px;
      color: #66b4ff; text-transform: uppercase; letter-spacing: 2.2px;
      font-size: 11px; font-weight: 800;
    }
    .eyebrow::before { content: ""; width: 24px; height: 1px; background: var(--blue); }
    h1, h2, h3 { font-family: "Manrope", sans-serif; line-height: 1.12; letter-spacing: -1.1px; }
    h2 { font-size: clamp(32px, 4.5vw, 52px); margin-top: 15px; }
    .gradient-text { background: linear-gradient(100deg, #fff 5%, #75baff 55%, #1680ff 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
    .section-intro { max-width: 680px; color: var(--muted); margin-top: 18px; font-size: 16px; }
    .section-heading { margin-bottom: 48px; max-width: 780px; }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 10px;
      min-height: 51px; padding: 13px 21px; border-radius: 10px;
      text-decoration: none; font-weight: 800; font-size: 14px;
      transition: .25s ease; border: 1px solid transparent; cursor: pointer;
    }
    .btn-primary { background: linear-gradient(110deg, #0874ff, #1597ff); color: white; box-shadow: 0 10px 35px rgba(22,119,255,.2); }
    .btn-primary:hover { transform: translateY(-3px); box-shadow: 0 14px 38px rgba(22,119,255,.32); }
    .btn-outline { border-color: var(--line); color: white; background: rgba(255,255,255,.02); }
    .btn-outline:hover { border-color: #318dff; background: rgba(22,119,255,.08); }
    .text-link { color: #73baff; text-decoration: none; font-weight: 700; }
    .text-link:hover { color: white; }

    /* Navegação */
    .topbar {
      position: fixed; inset: 0 0 auto; z-index: 1000;
      background: rgba(5,9,20,.82); backdrop-filter: blur(18px);
      border-bottom: 1px solid rgba(255,255,255,.07);
    }
    .nav { min-height: 78px; display: flex; align-items: center; justify-content: space-between; gap: 25px; }
    .brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; font: 800 25px "Manrope", sans-serif; letter-spacing: -1.5px; }
    .brand-mark {
      width: 34px; height: 34px; display: grid; place-items: center; border-radius: 10px;
      background: linear-gradient(145deg, #24c8f6, #1268ef 65%, #083a9b);
      box-shadow: 0 5px 20px rgba(22,119,255,.28); font-size: 21px; font-weight: 900;
    }
    .brand-plus { color: #238cff; }
    .nav-links { display: flex; align-items: center; gap: 27px; }
    .nav-links a { color: #b4c0d2; text-decoration: none; font-size: 13px; font-weight: 600; transition: .2s; }
    .nav-links a:hover { color: white; }
    .nav-actions { display: flex; align-items: center; gap: 12px; }
    .nav-actions .btn { min-height: 43px; padding: 10px 16px; font-size: 12px; }
    .menu-toggle { display: none; border: 1px solid var(--line); background: var(--panel); color: white; width: 43px; height: 43px; border-radius: 10px; font-size: 22px; }

    /* Hero */
    .hero {
      min-height: 760px; padding: 160px 0 100px; display: flex; align-items: center;
      position: relative; isolation: isolate; overflow: hidden;
      background: radial-gradient(ellipse at 78% 42%, rgba(0,104,255,.19), transparent 38%),
                  radial-gradient(ellipse at 10% 15%, rgba(0,195,255,.08), transparent 35%);
    }
    .hero::after {
      content: ""; position: absolute; z-index: -1; width: 570px; height: 570px;
      right: -170px; top: 100px; border: 1px solid rgba(61,153,255,.12);
      border-radius: 50%; box-shadow: 0 0 0 55px rgba(61,153,255,.025), 0 0 0 110px rgba(61,153,255,.02);
    }
    .hero-grid { display: grid; grid-template-columns: 1.08fr .92fr; align-items: center; gap: 55px; }
    .hero h1 { font-size: clamp(46px, 6.2vw, 76px); margin: 22px 0; max-width: 720px; }
    .hero-copy { max-width: 640px; color: #aab8cb; font-size: 18px; }
    .hero-buttons { display: flex; flex-wrap: wrap; gap: 13px; margin-top: 32px; }
    .hero-points { display: flex; flex-wrap: wrap; gap: 18px 25px; margin-top: 32px; color: #aab8cb; font-size: 12px; font-weight: 700; }
    .hero-points span::before { content: "✓"; color: #36b9ff; margin-right: 8px; }
    .hero-visual { min-height: 420px; position: relative; display: grid; place-items: center; }
    .visual-orbit { position: absolute; width: min(100%, 430px); aspect-ratio: 1; border-radius: 50%; border: 1px solid rgba(60,157,255,.24); box-shadow: inset 0 0 80px rgba(22,119,255,.08), 0 0 90px rgba(22,119,255,.1); }
    .visual-orbit::before, .visual-orbit::after { content: ""; position: absolute; border: 1px solid rgba(60,157,255,.15); border-radius: 50%; inset: 35px; }
    .visual-orbit::after { inset: 75px; }
    .visual-card {
      position: relative; width: min(100%, 360px); padding: 28px; border: 1px solid rgba(113,176,255,.25);
      border-radius: 23px; background: linear-gradient(145deg, rgba(15,35,65,.96), rgba(7,14,28,.96));
      box-shadow: 0 25px 80px rgba(0,0,0,.38); transform: rotate(-3deg);
    }
    .visual-card-top { display: flex; align-items: center; justify-content: space-between; color: #9db2ce; font-size: 11px; }
    .live-dot { width: 8px; height: 8px; background: #37d6a0; border-radius: 50%; display: inline-block; margin-right: 6px; box-shadow: 0 0 12px #37d6a0; }
    .visual-logo { text-align: center; padding: 35px 0 27px; }
    .visual-logo .symbol { margin: 0 auto 12px; width: 78px; height: 78px; border-radius: 22px; display: grid; place-items: center; font: 900 48px "Manrope"; color: white; background: linear-gradient(145deg, #20c8f5, #1268ef 70%, #082d79); }
    .visual-logo strong { font: 800 35px "Manrope"; letter-spacing: -2px; }
    .visual-logo small { display: block; color: #91a9c8; letter-spacing: 3px; font-size: 9px; margin-top: 5px; }
    .visual-stats { display: grid; grid-template-columns: repeat(3,1fr); gap: 8px; }
    .visual-stats div { padding: 12px 7px; border-radius: 10px; background: rgba(255,255,255,.045); text-align: center; }
    .visual-stats b { display: block; color: #75baff; font-size: 17px; }
    .visual-stats span { color: #93a4ba; font-size: 9px; }
    .floating-chip { position: absolute; padding: 12px 16px; border: 1px solid rgba(105,176,255,.2); border-radius: 12px; background: #0b1b32; box-shadow: 0 12px 35px rgba(0,0,0,.25); color: #dcecff; font-size: 12px; font-weight: 700; }
    .chip-one { top: 55px; left: -5px; } .chip-two { bottom: 55px; right: -5px; }

    /* Faixa */
    .trust-strip { border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); background: rgba(255,255,255,.015); }
    .trust-inner { min-height: 100px; display: flex; align-items: center; justify-content: space-between; gap: 22px; flex-wrap: wrap; }
    .trust-inner p { color: #8fa1ba; font-size: 12px; font-weight: 700; }
    .trust-items { display: flex; gap: 30px; flex-wrap: wrap; color: #d5e1f2; font-size: 13px; font-weight: 700; }
    .trust-items span::before { content: "✦"; color: #258bff; margin-right: 8px; }

    /* Problema */
    .problem-grid { display: grid; grid-template-columns: .9fr 1.1fr; gap: 75px; align-items: center; }
    .problem-panel { padding: 35px; border-radius: var(--radius); border: 1px solid var(--line); background: linear-gradient(145deg, #0c192b, #080e1a); }
    .problem-panel h3 { font-size: 22px; margin-bottom: 18px; }
    .problem-list { list-style: none; display: grid; gap: 16px; }
    .problem-list li { display: flex; gap: 12px; color: #aab8cb; font-size: 14px; }
    .problem-list li::before { content: "×"; color: #ff7d91; font-weight: 900; font-size: 19px; line-height: 1.1; }
    .problem-note { margin-top: 25px; padding-top: 22px; border-top: 1px solid var(--line); color: #dceaff; font-weight: 700; }

    /* Serviços */
    .services-section { background: linear-gradient(180deg, #080f1d, #060b15); }
    .service-grid { display: grid; grid-template-columns: repeat(4,1fr); gap: 16px; }
    .service-card {
      min-height: 285px; padding: 27px 23px; border-radius: 17px; border: 1px solid var(--line);
      background: linear-gradient(145deg, rgba(16,31,52,.9), rgba(9,17,30,.9)); transition: .25s;
    }
    .service-card:hover { transform: translateY(-6px); border-color: rgba(44,145,255,.65); }
    .service-icon { width: 47px; height: 47px; display: grid; place-items: center; border-radius: 13px; color: #8bc7ff; background: rgba(22,119,255,.13); font-size: 22px; }
    .service-number { color: #438fe8; font-size: 11px; font-weight: 800; margin-top: 24px; }
    .service-card h3 { font-size: 20px; margin-top: 8px; }
    .service-card p { color: var(--muted); font-size: 13px; margin-top: 11px; }
    .service-foot { display: inline-block; color: #79baff; font-size: 10px; font-weight: 800; letter-spacing: 1.2px; margin-top: 20px; }

    /* Segmentos */
    .segment-grid { display: grid; grid-template-columns: repeat(4,1fr); gap: 14px; }
    .segment-card { min-height: 175px; padding: 24px; border: 1px solid var(--line); border-radius: 16px; background: var(--panel); display: flex; flex-direction: column; justify-content: flex-end; position: relative; overflow: hidden; }
    .segment-card::before { content: ""; position: absolute; width: 130px; height: 130px; border-radius: 50%; background: rgba(22,119,255,.13); filter: blur(35px); top: -55px; right: -40px; }
    .segment-card span { color: #68b4ff; font-size: 22px; position: relative; }
    .segment-card h3 { font-size: 17px; margin-top: 13px; position: relative; }
    .segment-card p { color: var(--muted); font-size: 12px; margin-top: 5px; position: relative; }

    /* Processo */
    .process-grid { display: grid; grid-template-columns: repeat(4,1fr); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
    .process-step { padding: 28px 23px 30px 0; }
    .process-step + .process-step { border-left: 1px solid var(--line); padding-left: 23px; }
    .process-step b { color: #398fff; font-size: 13px; }
    .process-step h3 { font-size: 19px; margin-top: 27px; }
    .process-step p { color: var(--muted); font-size: 13px; margin-top: 9px; }

    /* Portfólio */
    .portfolio-section { background: #080f1d; }
    .portfolio-grid { display: grid; grid-template-columns: repeat(2,1fr); gap: 18px; }
    .portfolio-card { overflow: hidden; border: 1px solid var(--line); border-radius: 17px; background: #0b1424; }
    .portfolio-images { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; background: var(--line); }
    .portfolio-image { min-height: 245px; background: #111c2c; position: relative; overflow: hidden; }
    .portfolio-image img { width: 100%; height: 100%; min-height: 245px; display: block; object-fit: cover; }
    .image-label { position: absolute; top: 12px; left: 12px; padding: 6px 9px; border-radius: 6px; background: rgba(4,9,17,.82); color: #d9e8fb; font-size: 9px; font-weight: 800; letter-spacing: 1px; }
    .portfolio-info { padding: 20px 22px; }
    .portfolio-info h3 { font-size: 18px; }
    .portfolio-info p { color: var(--muted); font-size: 13px; margin-top: 7px; }
    .portfolio-disclaimer { color: #8396af; font-size: 11px; margin-top: 18px; }

    /* Diagnóstico */
    .diagnostic-wrap { display: grid; grid-template-columns: 1fr 1fr; gap: 45px; align-items: center; padding: 48px; border: 1px solid rgba(63,151,255,.28); border-radius: 24px; background: radial-gradient(circle at 0 0, rgba(22,119,255,.18), transparent 45%), linear-gradient(145deg,#0c1a30,#080e19); }
    .diagnostic-wrap h2 { font-size: clamp(30px,4vw,43px); }
    .diagnostic-wrap p { color: #aab8cb; margin-top: 15px; }
    .diagnostic-points { display: grid; gap: 13px; }
    .diagnostic-points div { padding: 14px 16px; border: 1px solid var(--line); border-radius: 11px; background: rgba(255,255,255,.025); color: #dce9fa; font-size: 13px; }
    .diagnostic-points span { color: #58adff; margin-right: 9px; }

    /* Diferenciais */
    .why-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 50px; align-items: start; }
    .why-list { display: grid; gap: 0; }
    .why-item { padding: 21px 0; border-bottom: 1px solid var(--line); }
    .why-item h3 { font-size: 17px; }
    .why-item p { color: var(--muted); font-size: 13px; margin-top: 7px; }
    .why-callout { padding: 32px; border-radius: 18px; background: linear-gradient(145deg, #10294a, #0a1424); border: 1px solid rgba(66,150,255,.25); }
    .why-callout strong { display: block; font: 800 28px "Manrope"; line-height: 1.2; }
    .why-callout p { color: #a9bad0; font-size: 14px; margin-top: 15px; }

    /* FAQ */
    .faq-list { max-width: 850px; display: grid; gap: 10px; }
    .faq-item { border: 1px solid var(--line); border-radius: 12px; background: var(--panel); overflow: hidden; }
    .faq-item summary { cursor: pointer; list-style: none; padding: 19px 22px; font-weight: 700; font-size: 14px; display: flex; justify-content: space-between; gap: 15px; }
    .faq-item summary::-webkit-details-marker { display: none; }
    .faq-item summary::after { content: "+"; color: #66b4ff; font-size: 20px; line-height: 1; }
    .faq-item[open] summary::after { content: "−"; }
    .faq-answer { color: var(--muted); font-size: 13px; padding: 0 22px 20px; max-width: 760px; }

    /* Contato */
    .contact-section { background: radial-gradient(ellipse at 50% 100%, rgba(0,99,255,.18), transparent 55%), #070d18; }
    .contact-grid { display: grid; grid-template-columns: .85fr 1.15fr; gap: 45px; align-items: start; }
    .contact-details { display: grid; gap: 14px; margin-top: 27px; }
    .contact-detail { display: flex; gap: 13px; align-items: center; color: #c7d5e8; font-size: 14px; }
    .contact-detail span { width: 39px; height: 39px; display: grid; place-items: center; background: rgba(22,119,255,.13); border-radius: 10px; color: #7dbfff; }
    .contact-form { padding: 28px; border-radius: 18px; border: 1px solid var(--line); background: #0b1424; }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 13px; }
    .field { margin-bottom: 14px; }
    .field label { display: block; color: #cbd8e9; font-size: 12px; font-weight: 700; margin-bottom: 7px; }
    .field input, .field select, .field textarea { width: 100%; border: 1px solid rgba(148,175,215,.2); border-radius: 9px; padding: 12px 13px; color: white; background: #07101e; outline: none; font-size: 13px; }
    .field input:focus, .field select:focus, .field textarea:focus { border-color: #318dff; }
    .field select option { background: #07101e; }
    .field textarea { min-height: 100px; resize: vertical; }
    .contact-form .btn { width: 100%; }
    .form-note { color: #7f91a9; font-size: 10px; text-align: center; margin-top: 10px; }

    /* Rodapé */
    footer { padding: 32px 0; border-top: 1px solid var(--line); background: #040812; }
    .footer-inner { display: flex; justify-content: space-between; align-items: center; gap: 20px; flex-wrap: wrap; }
    .footer-copy { color: #7e8ea5; font-size: 11px; }
    .footer-links { display: flex; gap: 20px; flex-wrap: wrap; }
    .footer-links a { color: #aab8cb; text-decoration: none; font-size: 12px; }
    .footer-links a:hover { color: white; }
    .float-whatsapp { position: fixed; z-index: 900; right: 22px; bottom: 22px; width: 58px; height: 58px; display: grid; place-items: center; border-radius: 50%; background: var(--green); color: white; text-decoration: none; font-size: 26px; box-shadow: 0 8px 28px rgba(37,211,102,.28); transition: .2s; }
    .float-whatsapp:hover { transform: translateY(-4px) scale(1.04); }

    @media (max-width: 1000px) {
      .nav-links { gap: 15px; }
      .nav-links a { font-size: 12px; }
      .hero-grid { gap: 25px; }
      .service-grid, .segment-grid { grid-template-columns: repeat(2,1fr); }
      .visual-card { width: 320px; }
    }
    @media (max-width: 760px) {
      .section { padding: 78px 0; }
      .nav { min-height: 70px; }
      .menu-toggle { display: block; }
      .nav-actions > .btn { display: none; }
      .nav-links {
        display: none; position: absolute; top: 70px; left: 0; right: 0; padding: 18px 22px 23px;
        background: #07101e; border-bottom: 1px solid var(--line); flex-direction: column; align-items: stretch; gap: 0;
      }
      .nav-links.open { display: flex; }
      .nav-links a { padding: 12px 0; font-size: 14px; border-bottom: 1px solid rgba(255,255,255,.05); }
      .hero { min-height: auto; padding: 130px 0 75px; }
      .hero-grid, .problem-grid, .diagnostic-wrap, .why-grid, .contact-grid { grid-template-columns: 1fr; }
      .hero h1 { font-size: clamp(43px, 12vw, 62px); }
      .hero-copy { font-size: 16px; }
      .hero-visual { min-height: 380px; margin-top: 5px; }
      .chip-one { left: 0; } .chip-two { right: 0; }
      .trust-inner { padding: 23px 0; }
      .trust-items { gap: 13px 20px; }
      .process-grid { grid-template-columns: 1fr 1fr; }
      .process-step { padding: 23px 15px 23px 0; }
      .process-step + .process-step { padding-left: 15px; }
      .process-step:nth-child(3) { border-left: 0; padding-left: 0; border-top: 1px solid var(--line); }
      .process-step:nth-child(4) { border-top: 1px solid var(--line); }
      .portfolio-grid { grid-template-columns: 1fr; }
      .diagnostic-wrap { padding: 29px 23px; gap: 25px; }
      .contact-form { padding: 21px; }
    }
    @media (max-width: 480px) {
      .container { width: min(var(--max), calc(100% - 32px)); }
      .brand { font-size: 23px; }
      .hero-buttons { flex-direction: column; }
      .hero-buttons .btn { width: 100%; }
      .hero-visual { min-height: 330px; }
      .visual-card { width: 285px; padding: 20px; }
      .visual-logo { padding: 24px 0 20px; }
      .visual-logo strong { font-size: 29px; }
      .visual-orbit { width: 300px; }
      .floating-chip { font-size: 10px; padding: 9px 11px; }
      .chip-one { top: 28px; } .chip-two { bottom: 28px; }
      .service-grid, .segment-grid { grid-template-columns: 1fr; }
      .service-card { min-height: 240px; }
      .portfolio-images { grid-template-columns: 1fr 1fr; }
      .portfolio-image, .portfolio-image img { min-height: 175px; }
      .form-row { grid-template-columns: 1fr; gap: 0; }
      .problem-panel { padding: 25px 21px; }
      .float-whatsapp { right: 15px; bottom: 15px; width: 53px; height: 53px; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="container nav">
      <a class="brand" href="#inicio" aria-label="CAPTA+ início">
        <span class="brand-mark">C</span>
        <span>CAPTA<span class="brand-plus">+</span></span>
      </a>
      <nav class="nav-links" id="navLinks" aria-label="Navegação principal">
        <a href="#solucoes">Soluções</a>
        <a href="#segmentos">Para quem</a>
        <a href="#processo">Como funciona</a>
        <a href="#portfolio">Portfólio</a>
        <a href="#contato">Contato</a>
      </nav>
      <div class="nav-actions">
        <a class="btn btn-primary" href="#contato">Solicitar diagnóstico <span>→</span></a>
        <button class="menu-toggle" id="menuToggle" aria-label="Abrir menu" aria-expanded="false">☰</button>
      </div>
    </div>
  </header>

  <main>
    <section class="hero" id="inicio">
      <div class="container hero-grid">
        <div>
          <span class="eyebrow">CAPTA+ · PRESENÇA DIGITAL</span>
          <h1>Sua empresa merece ser <span class="gradient-text">encontrada.</span></h1>
          <p class="hero-copy">Construímos uma presença digital profissional para negócios que querem ser vistos, transmitir confiança e facilitar a chegada de novos clientes.</p>
          <div class="hero-buttons">
            <a class="btn btn-primary" href="#contato">Quero fortalecer minha empresa <span>→</span></a>
            <a class="btn btn-outline" href="#solucoes">Conhecer as soluções</a>
          </div>
          <div class="hero-points">
            <span>Sites profissionais</span>
            <span>Google e presença local</span>
            <span>Marketing digital</span>
          </div>
        </div>
        <div class="hero-visual" aria-label="Apresentação visual da CAPTA+">
          <div class="visual-orbit"></div>
          <div class="floating-chip chip-one">✦ Estratégia digital</div>
          <div class="floating-chip chip-two">⌁ Mais presença. Mais oportunidades.</div>
          <div class="visual-card">
            <div class="visual-card-top"><span><i class="live-dot"></i> PRESENÇA DIGITAL</span><span>CAPTA+</span></div>
            <div class="visual-logo">
              <div class="symbol">C</div>
              <strong>CAPTA<span class="brand-plus">+</span></strong>
              <small>PRESENÇA DIGITAL QUE CONECTA</small>
            </div>
            <div class="visual-stats">
              <div><b>01</b><span>SUA MARCA</span></div>
              <div><b>02</b><span>MAIS VISIBILIDADE</span></div>
              <div><b>03</b><span>CONEXÕES</span></div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="trust-strip">
      <div class="container trust-inner">
        <p>ESTRATÉGIA DIGITAL PARA NEGÓCIOS LOCAIS</p>
        <div class="trust-items"><span>Google</span><span>Sites</span><span>Instagram</span><span>Marketing</span><span>Irati e região</span></div>
      </div>
    </div>

    <section class="section">
      <div class="container problem-grid">
        <div>
          <span class="eyebrow">O desafio</span>
          <h2>Sua empresa está presente onde o <span class="gradient-text">cliente procura?</span></h2>
          <p class="section-intro">Antes de entrar em contato, muita gente pesquisa no Google, visita o Instagram, confere fotos e procura informações. Uma presença digital desorganizada pode fazer seu negócio perder oportunidades.</p>
        </div>
        <div class="problem-panel">
          <h3>Alguns sinais de que sua empresa pode melhorar:</h3>
          <ul class="problem-list">
            <li>O cliente não encontra informações atualizadas no Google.</li>
            <li>O Instagram não apresenta claramente seus produtos ou serviços.</li>
            <li>Não existe um site para reunir informações importantes.</li>
            <li>É difícil encontrar um botão ou caminho rápido para contato.</li>
          </ul>
          <p class="problem-note">A CAPTA+ ajuda a organizar esses pontos e construir uma presença digital mais profissional.</p>
        </div>
      </div>
    </section>

    <section class="section services-section" id="solucoes">
      <div class="container">
        <div class="section-heading">
          <span class="eyebrow">Nossas soluções</span>
          <h2>O digital trabalhando a favor do <span class="gradient-text">seu negócio.</span></h2>
          <p class="section-intro">Soluções práticas para apresentar melhor sua empresa, fortalecer sua marca e facilitar o contato com seus clientes.</p>
        </div>
        <div class="service-grid">
          <article class="service-card">
            <div class="service-icon">⌕</div><div class="service-number">01 / VISIBILIDADE</div>
            <h3>Google e Maps</h3>
            <p>Organização do Perfil da Empresa no Google, informações, fotos e orientações para fortalecer sua presença nas buscas locais.</p>
            <span class="service-foot">PRESENÇA LOCAL</span>
          </article>
          <article class="service-card">
            <div class="service-icon">▣</div><div class="service-number">02 / PRESENÇA</div>
            <h3>Sites profissionais</h3>
            <p>Páginas modernas, adaptadas ao celular, com apresentação dos serviços e caminhos claros para o cliente entrar em contato.</p>
            <span class="service-foot">SITE + CONTATO</span>
          </article>
          <article class="service-card">
            <div class="service-icon">◎</div><div class="service-number">03 / CONTEÚDO</div>
            <h3>Instagram</h3>
            <p>Organização do perfil, identidade visual e conteúdos para comunicar melhor o valor da sua empresa.</p>
            <span class="service-foot">COMUNICAÇÃO DIGITAL</span>
          </article>
          <article class="service-card">
            <div class="service-icon">↗</div><div class="service-number">04 / ESTRATÉGIA</div>
            <h3>Marketing digital</h3>
            <p>Planejamento de ações digitais e orientação para divulgar produtos e serviços de forma mais estratégica.</p>
            <span class="service-foot">ESTRATÉGIA E CRESCIMENTO</span>
          </article>
        </div>
      </div>
    </section>

    <section class="section" id="segmentos">
      <div class="container">
        <div class="section-heading">
          <span class="eyebrow">Para quem trabalhamos</span>
          <h2>Seu segmento. Sua identidade. <span class="gradient-text">Sua presença.</span></h2>
          <p class="section-intro">Atendemos negócios locais de diferentes áreas. Cada empresa tem necessidades próprias — a estratégia deve acompanhar isso.</p>
        </div>
        <div class="segment-grid">
          <article class="segment-card"><span>✂</span><h3>Barbearias e salões</h3><p>Apresente seus serviços e facilite agendamentos.</p></article>
          <article class="segment-card"><span>⚙</span><h3>Oficinas e autopeças</h3><p>Mostre sua estrutura, especialidades e contatos.</p></article>
          <article class="segment-card"><span>⌁</span><h3>Academias e personais</h3><p>Valorize seu trabalho e conecte-se com alunos.</p></article>
          <article class="segment-card"><span>▤</span><h3>Lojas e comércios</h3><p>Divulgue produtos, diferenciais e localização.</p></article>
        </div>
      </div>
    </section>

    <section class="section" id="processo">
      <div class="container">
        <div class="section-heading">
          <span class="eyebrow">Como funciona</span>
          <h2>Um processo claro, do primeiro contato à <span class="gradient-text">entrega.</span></h2>
          <p class="section-intro">Você entende cada etapa e sabe o que está sendo feito pela presença digital da sua empresa.</p>
        </div>
        <div class="process-grid">
          <article class="process-step"><b>01 / CONVERSA</b><h3>Entendemos seu negócio</h3><p>Conhecemos sua empresa, seus objetivos e o que precisa melhorar.</p></article>
          <article class="process-step"><b>02 / ANÁLISE</b><h3>Identificamos oportunidades</h3><p>Observamos sua presença digital e definimos prioridades.</p></article>
          <article class="process-step"><b>03 / EXECUÇÃO</b><h3>Colocamos em prática</h3><p>Desenvolvemos os materiais e ajustes definidos no projeto.</p></article>
          <article class="process-step"><b>04 / ACOMPANHAMENTO</b><h3>Orientamos os próximos passos</h3><p>Apresentamos o que foi realizado e oportunidades de evolução.</p></article>
        </div>
      </div>
    </section>

    <section class="section portfolio-section" id="portfolio">
      <div class="container">
        <div class="section-heading">
          <span class="eyebrow">Demonstrações visuais</span>
          <h2>Veja como uma apresentação pode <span class="gradient-text">evoluir.</span></h2>
          <p class="section-intro">Exemplos ilustrativos de organização visual. Cada projeto real é desenvolvido de acordo com a identidade e os objetivos do cliente.</p>
        </div>
        <div class="portfolio-grid">
          <article class="portfolio-card">
            <div class="portfolio-images">
              <div class="portfolio-image"><span class="image-label">EXEMPLO ANTES</span><img src="/imagens/antes1.png" alt="Exemplo ilustrativo de presença digital antes"></div>
              <div class="portfolio-image"><span class="image-label">EXEMPLO DEPOIS</span><img src="/imagens/depois1.png" alt="Exemplo ilustrativo de presença digital depois"></div>
            </div>
            <div class="portfolio-info"><h3>Organização da presença digital</h3><p>Uma apresentação mais clara, consistente e alinhada à identidade do negócio.</p></div>
          </article>
          <article class="portfolio-card">
            <div class="portfolio-images">
              <div class="portfolio-image"><span class="image-label">EXEMPLO ANTES</span><img src="/imagens/antes2.png" alt="Segundo exemplo ilustrativo antes"></div>
              <div class="portfolio-image"><span class="image-label">EXEMPLO DEPOIS</span><img src="/imagens/depois2.png" alt="Segundo exemplo ilustrativo depois"></div>
            </div>
            <div class="portfolio-info"><h3>Comunicação mais profissional</h3><p>Uma demonstração de como a comunicação visual pode valorizar a apresentação de uma empresa.</p></div>
          </article>
        </div>
        <p class="portfolio-disclaimer">As imagens desta seção são demonstrações visuais, não representam resultados ou depoimentos de clientes.</p>
      </div>
    </section>

    <section class="section">
      <div class="container">
        <div class="diagnostic-wrap">
          <div>
            <span class="eyebrow">Primeiro passo</span>
            <h2>Descubra oportunidades para melhorar sua <span class="gradient-text">presença digital.</span></h2>
            <p>Converse com a CAPTA+ e solicite uma análise inicial da presença digital da sua empresa. Vamos entender seu momento e indicar possíveis melhorias.</p>
            <div style="margin-top:24px"><a class="btn btn-primary" href="#contato">Solicitar diagnóstico gratuito <span>→</span></a></div>
          </div>
          <div class="diagnostic-points">
            <div><span>01</span> Como sua empresa aparece no Google?</div>
            <div><span>02</span> Seu Instagram transmite confiança?</div>
            <div><span>03</span> O cliente encontra facilmente seus contatos?</div>
            <div><span>04</span> Seu negócio tem uma apresentação digital profissional?</div>
          </div>
        </div>
      </div>
    </section>

    <section class="section">
      <div class="container why-grid">
        <div>
          <span class="eyebrow">Por que CAPTA+</span>
          <h2>Não é só estar na internet. É estar <span class="gradient-text">bem apresentado.</span></h2>
          <p class="section-intro">Uma presença digital organizada ajuda o cliente a entender quem você é, o que oferece e como pode entrar em contato.</p>
          <div style="margin-top:25px"><a class="text-link" href="#contato">Vamos conversar sobre sua empresa →</a></div>
        </div>
        <div class="why-list">
          <div class="why-item"><h3>Atendimento próximo</h3><p>Conversa direta para entender a realidade e as necessidades do seu negócio.</p></div>
          <div class="why-item"><h3>Soluções objetivas</h3><p>Foco no que realmente faz sentido para a presença digital da sua empresa.</p></div>
          <div class="why-item"><h3>Visual profissional</h3><p>Comunicação alinhada à identidade e ao posicionamento da sua marca.</p></div>
          <div class="why-item"><h3>Atuação regional</h3><p>Atendimento para empresas de Irati e região.</p></div>
        </div>
      </div>
    </section>

    <section class="section" style="background:#080f1d">
      <div class="container">
        <div class="section-heading">
          <span class="eyebrow">Dúvidas frequentes</span>
          <h2>O que você precisa <span class="gradient-text">saber.</span></h2>
        </div>
        <div class="faq-list">
          <details class="faq-item"><summary>A CAPTA+ atende somente empresas de Irati?</summary><p class="faq-answer">Nossa atuação é focada em Irati e região, mas podemos conversar sobre projetos em outras localidades.</p></details>
          <details class="faq-item"><summary>Preciso ter conhecimento de marketing digital?</summary><p class="faq-answer">Não. Explicamos as etapas de forma simples e orientamos você durante o projeto.</p></details>
          <details class="faq-item"><summary>Como faço para saber o valor de um projeto?</summary><p class="faq-answer">Entre em contato e conte um pouco sobre sua empresa. A proposta depende dos serviços e das necessidades de cada projeto.</p></details>
          <details class="faq-item"><summary>Vocês garantem aumento de vendas?</summary><p class="faq-answer">Não prometemos resultados específicos. Nosso trabalho é melhorar a apresentação, a organização e as oportunidades de contato da sua empresa no ambiente digital.</p></details>
          <details class="faq-item"><summary>Como começo?</summary><p class="faq-answer">É simples: envie uma mensagem pelo WhatsApp ou preencha o formulário desta página para iniciar uma conversa.</p></details>
        </div>
      </div>
    </section>

    <section class="section contact-section" id="contato">
      <div class="container contact-grid">
        <div>
          <span class="eyebrow">Vamos conversar</span>
          <h2>O próximo passo da sua empresa começa com uma <span class="gradient-text">conversa.</span></h2>
          <p class="section-intro">Conte um pouco sobre seu negócio. Vamos entender o que você procura e conversar sobre como a CAPTA+ pode ajudar.</p>
          <div class="contact-details">
            <div class="contact-detail"><span>⌖</span><div><strong>Atendimento</strong><br>Irati e região</div></div>
            <div class="contact-detail"><span>◉</span><div><strong>Instagram</strong><br><a class="text-link" href="${INSTAGRAM_URL}" target="_blank" rel="noopener">@capta.plus</a></div></div>
            <div class="contact-detail"><span>↗</span><div><strong>WhatsApp</strong><br>(42) 99875-3570</div></div>
          </div>
        </div>
        <form class="contact-form" id="contactForm">
          <div class="form-row">
            <div class="field"><label for="name">Seu nome</label><input id="name" name="name" type="text" placeholder="Como podemos chamar você?" required></div>
            <div class="field"><label for="business">Nome da empresa</label><input id="business" name="business" type="text" placeholder="Nome do seu negócio"></div>
          </div>
          <div class="form-row">
            <div class="field"><label for="segment">Segmento</label><select id="segment" name="segment" required><option value="">Selecione</option><option>Barbearia / Salão</option><option>Oficina / Autopeças</option><option>Academia / Personal</option><option>Loja / Comércio</option><option>Restaurante</option><option>Prestador de serviços</option><option>Outro</option></select></div>
            <div class="field"><label for="interest">O que você procura?</label><select id="interest" name="interest" required><option value="">Selecione</option><option>Site profissional</option><option>Google / Maps</option><option>Instagram</option><option>Marketing digital</option><option>Quero uma análise geral</option></select></div>
          </div>
          <div class="field"><label for="message">Conte um pouco sobre o que precisa</label><textarea id="message" name="message" placeholder="Descreva sua ideia ou necessidade (opcional)"></textarea></div>
          <button class="btn btn-primary" type="submit">Enviar pelo WhatsApp <span>→</span></button>
          <p class="form-note">Ao enviar, você será direcionado ao WhatsApp para concluir a conversa.</p>
        </form>
      </div>
    </section>
  </main>

  <footer>
    <div class="container footer-inner">
      <a class="brand" href="#inicio"><span class="brand-mark">C</span><span>CAPTA<span class="brand-plus">+</span></span></a>
      <p class="footer-copy">Presença digital que conecta. © <span id="year"></span> CAPTA+. Todos os direitos reservados.</p>
      <div class="footer-links">
        <a href="${INSTAGRAM_URL}" target="_blank" rel="noopener">Instagram</a>
        <a href="https://wa.me/${WHATSAPP_NUMBER}" target="_blank" rel="noopener">WhatsApp</a>
        <a href="#inicio">Voltar ao topo ↑</a>
      </div>
    </div>
  </footer>

  <style>
    #capta-chat-launch{position:fixed;right:24px;bottom:24px;z-index:2000;border:0;border-radius:999px;background:linear-gradient(120deg,#0874ff,#21c8f6);color:#fff;padding:15px 20px;font-weight:800;box-shadow:0 10px 35px #0874ff55;cursor:pointer}
    #capta-chat-box{display:none;position:fixed;right:24px;bottom:88px;z-index:2001;width:min(360px,calc(100vw - 32px));height:480px;max-height:70vh;background:#0b1424;border:1px solid #29415f;border-radius:18px;box-shadow:0 20px 70px #0009;overflow:hidden;color:#f5f8ff;font:14px Arial,sans-serif}
    #capta-chat-box.open{display:flex;flex-direction:column}#capta-chat-head{padding:16px;background:#10213a;display:flex;justify-content:space-between;align-items:center;font-weight:800}
    #capta-chat-close{background:none;border:0;color:#fff;font-size:22px;cursor:pointer}#capta-chat-messages{padding:14px;flex:1;overflow:auto;display:flex;flex-direction:column;gap:9px}
    .capta-chat-msg{max-width:85%;padding:10px 12px;border-radius:12px;background:#172a43;overflow-wrap:anywhere}.capta-chat-msg.mine{align-self:flex-end;background:#075dbd}
    #capta-chat-form{padding:12px;border-top:1px solid #29415f;display:flex;gap:8px}#capta-chat-form input{min-width:0;flex:1;border:1px solid #29415f;border-radius:9px;background:#07101e;color:#fff;padding:11px}
    #capta-chat-form button,#capta-chat-start button{border:0;border-radius:9px;background:#0874ff;color:white;padding:10px 13px;font-weight:800;cursor:pointer}
    #capta-chat-start{padding:18px;display:flex;flex-direction:column;gap:10px}#capta-chat-start input{padding:12px;border-radius:9px;border:1px solid #29415f;background:#07101e;color:white}
    #capta-chat-note{padding:0 14px 10px;color:#9baac0;font-size:11px}
  </style>
  <button id="capta-chat-launch" type="button">💬 Fale conosco</button>
  <section id="capta-chat-box" aria-label="Chat CAPTA+">
    <header id="capta-chat-head"><span>Atendimento CAPTA+</span><button id="capta-chat-close" type="button" aria-label="Fechar">×</button></header>
    <div id="capta-chat-start"><strong>Olá! Como podemos te chamar?</strong><input id="capta-chat-name" maxlength="80" placeholder="Seu nome"><button id="capta-chat-begin" type="button">Iniciar conversa</button></div>
    <div id="capta-chat-messages" style="display:none"></div>
    <div id="capta-chat-note">Nossa equipe responderá por aqui. Mantenha esta página aberta para acompanhar.</div>
    <form id="capta-chat-form" style="display:none"><input id="capta-chat-input" maxlength="1500" autocomplete="off" placeholder="Digite sua mensagem..."><button type="submit">Enviar</button></form>
  </section>
  <script>
  (()=>{
    const launch=document.getElementById('capta-chat-launch'),box=document.getElementById('capta-chat-box');
    const start=document.getElementById('capta-chat-start'),messages=document.getElementById('capta-chat-messages'),form=document.getElementById('capta-chat-form');
    const nameInput=document.getElementById('capta-chat-name'),input=document.getElementById('capta-chat-input');
    let conversation=localStorage.getItem('capta_chat_id')||'',poller=null,lastCount=0;
    launch.onclick=()=>box.classList.add('open');document.getElementById('capta-chat-close').onclick=()=>box.classList.remove('open');
    function addMessage(m){const el=document.createElement('div');el.className='capta-chat-msg '+(m.sender==='client'?'mine':'');el.textContent=m.message;messages.appendChild(el);}
    async function api(url,opts={}){const r=await fetch(url,{headers:{'Content-Type':'application/json'},...opts});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Não foi possível enviar.');return d;}
    async function refresh(){if(!conversation)return;try{const rows=await api('/api/chat/'+encodeURIComponent(conversation)+'/messages');if(rows.length!==lastCount){messages.innerHTML='';rows.forEach(addMessage);lastCount=rows.length;messages.scrollTop=messages.scrollHeight;}}catch(e){}}
    async function begin(){const name=nameInput.value.trim();if(!name){alert('Digite seu nome para começar.');return;}try{const d=await api('/api/chat/start',{method:'POST',body:JSON.stringify({name})});conversation=d.id;localStorage.setItem('capta_chat_id',conversation);start.style.display='none';messages.style.display='flex';form.style.display='flex';await refresh();if(poller)clearInterval(poller);poller=setInterval(refresh,4000);input.focus();}catch(e){alert(e.message);}}
    document.getElementById('capta-chat-begin').onclick=begin;
    form.addEventListener('submit',async e=>{e.preventDefault();const message=input.value.trim();if(!message||!conversation)return;input.value='';try{await api('/api/chat/'+encodeURIComponent(conversation)+'/messages',{method:'POST',body:JSON.stringify({message})});await refresh();}catch(err){alert(err.message);input.value=message;}});
    if(conversation){start.style.display='none';messages.style.display='flex';form.style.display='flex';refresh();poller=setInterval(refresh,4000);}
  })();
  </script>

  <a class="float-whatsapp" href="https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("Olá, CAPTA+! Conheci o site e gostaria de conversar sobre a presença digital da minha empresa.")}" target="_blank" rel="noopener" aria-label="Fale com a CAPTA+ pelo WhatsApp">◔</a>

  <script>
    const menuToggle = document.getElementById("menuToggle");
    const navLinks = document.getElementById("navLinks");

    menuToggle.addEventListener("click", () => {
      const isOpen = navLinks.classList.toggle("open");
      menuToggle.setAttribute("aria-expanded", String(isOpen));
      menuToggle.textContent = isOpen ? "×" : "☰";
    });

    navLinks.querySelectorAll("a").forEach(link => {
      link.addEventListener("click", () => {
        navLinks.classList.remove("open");
        menuToggle.setAttribute("aria-expanded", "false");
        menuToggle.textContent = "☰";
      });
    });

    document.getElementById("year").textContent = new Date().getFullYear();

    document.getElementById("contactForm").addEventListener("submit", function(event) {
      event.preventDefault();

      const name = document.getElementById("name").value.trim();
      const business = document.getElementById("business").value.trim();
      const segment = document.getElementById("segment").value;
      const interest = document.getElementById("interest").value;
      const message = document.getElementById("message").value.trim();

      const text = [
        "Olá, CAPTA+! Gostaria de conversar sobre a presença digital da minha empresa.",
        "",
        "Nome: " + name,
        "Empresa: " + (business || "Não informado"),
        "Segmento: " + segment,
        "Interesse: " + interest,
        "Mensagem: " + (message || "Gostaria de receber mais informações.")
      ].join("\\n");

      const url = "https://wa.me/${WHATSAPP_NUMBER}?text=" + encodeURIComponent(text);
      window.open(url, "_blank", "noopener");
    });
  </script>
</body>
</html>`);
});

// Página simples para verificar se o serviço está ativo.
app.get("/status", (req, res) => {
  res.json({ status: "online", projeto: "CAPTA+", horario: new Date().toISOString() });
});

// Tratamento de rota inexistente.
app.use((req, res) => {
  res.status(404).send("Página não encontrada.");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("================================");
  console.log("          CAPTA+ ONLINE");
  console.log("================================");
  console.log("Servidor iniciado na porta " + PORT);
});

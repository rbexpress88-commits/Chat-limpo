// Chat privado para duas pessoas. Sem dependências, sem banco de dados.
// As mensagens ficam só na memória: reiniciar o servidor apaga tudo.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

// Aceita nomes com acento, minúsculas ou espaços (ex.: "Usuário 1").
const limpo = s => s.normalize('NFD').replace(/[^a-z0-9]/gi, '').toUpperCase();
const NOMES = ['USUARIO1', 'SENHA1', 'USUARIO2', 'SENHA2'], conf = {};
for (const [k, v] of Object.entries(process.env)) {
  const n = limpo(k);
  if (NOMES.includes(n) && v.trim() && (!conf[n] || k === n)) conf[n] = v.trim();
}
const { USUARIO1, SENHA1, USUARIO2, SENHA2 } = conf;
const norm = s => String(s).trim().toLowerCase();
const erros = NOMES.filter(n => !conf[n]).map(n => `Falta preencher ${n}.`);
for (const n of ['SENHA1', 'SENHA2']) if (conf[n] && conf[n].length < 8) erros.push(`${n} é curta: use pelo menos 8 caracteres.`);
if (USUARIO1 && USUARIO2 && norm(USUARIO1) === norm(USUARIO2)) erros.push('USUARIO1 e USUARIO2 precisam ser diferentes.');
if (erros.length) {
  console.error('CONFIGURAÇÃO INCOMPLETA:\n- ' + erros.join('\n- '));
  // Mostra o que falta no próprio link (nunca os valores) em vez de derrubar o servidor.
  const aviso = `<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Falta configurar</title><body style="font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:40px auto;padding:0 20px"><h1 style="font-size:24px">Falta pouco</h1><p>Corrija isto em Environment, no Render:</p><ul>${erros.map(e => `<li>${e}</li>`).join('')}</ul><p>Depois toque em <b>Save, rebuild, and deploy</b> e abra este link de novo.</p></body></html>`;
  http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(aviso);
  }).listen(process.env.PORT || 3000);
  return;
}

const key = crypto.randomBytes(32);
const hash = s => crypto.createHmac('sha256', key).update(String(s)).digest();
const users = new Map([[norm(USUARIO1), { id: 1, pass: hash(SENHA1) }], [norm(USUARIO2), { id: 2, pass: hash(SENHA2) }]]);

const DIA = 864e5, MAX_MSGS = 500, JANELA = 6e5, MAX_FALHAS = 30;
const sessions = new Map(); // token -> { id, exp }
const streams = new Set();  // { id, token, res }
let messages = [], seq = 0, falhas = [];

const page = fs.readFileSync(path.join(__dirname, 'index.html'));
const json = (res, code, body, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const send = (s, type, data) => s.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
const online = id => [...streams].some(s => s.id === id);
const presence = () => { for (const s of streams) send(s, 'presenca', { online: online(3 - s.id) }); };
const view = (m, id) => ({ n: m.n, texto: m.texto, hora: m.hora, minha: m.de === id });

function token(req) {
  const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m && m[1];
}
function auth(req) {
  const t = token(req), s = t && sessions.get(t);
  if (!s) return null;
  if (s.exp < Date.now()) { sessions.delete(t); return null; }
  return { id: s.id, t };
}
function body(req) {
  return new Promise((ok, no) => {
    const parts = []; let size = 0;
    req.on('data', c => { size += c.length; if (size <= 20000) parts.push(c); });
    req.on('end', () => {
      if (size > 20000) return no(new Error('grande'));
      try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); ok(v && typeof v === 'object' ? v : {}); } catch (e) { no(e); }
    });
    req.on('error', no);
  });
}

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url = req.url.split('?')[0];

  if (req.method === 'GET' && url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page);
  }
  // Exigir JSON impede que outro site envie ações em nome do usuário.
  if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { erro: 'Formato inválido.' });
  const https = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';

  if (req.method === 'POST' && url === '/entrar') {
    const b = await body(req), now = Date.now();
    falhas = falhas.filter(t => t > now - JANELA);
    if (falhas.length >= MAX_FALHAS) return json(res, 429, { erro: 'Muitas tentativas. Aguarde alguns minutos.' });
    const u = users.get(norm(b.usuario));
    const ok = crypto.timingSafeEqual(hash(String(b.senha).trim()), u ? u.pass : key);
    if (!u || !ok) { falhas.push(now); return json(res, 401, { erro: 'Usuário ou senha incorretos.' }); }
    const t = crypto.randomBytes(32).toString('hex');
    for (const [k, s] of sessions) if (s.exp < now) sessions.delete(k);
    sessions.set(t, { id: u.id, exp: now + DIA });
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400${https}` });
  }

  const me = auth(req);
  if (!me) return json(res, 401, { erro: 'Entre novamente.' });

  if (req.method === 'GET' && url === '/eventos') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const s = { id: me.id, token: me.t, res };
    streams.add(s);
    send(s, 'historico', messages.map(m => view(m, me.id)));
    presence();
    res.on('close', () => { streams.delete(s); presence(); });
    return;
  }
  if (req.method === 'POST' && url === '/mensagem') {
    const b = await body(req);
    const texto = typeof b.texto === 'string' ? b.texto.trim() : '';
    if (!texto || texto.length > 4000) return json(res, 400, { erro: 'A mensagem deve ter de 1 a 4000 caracteres.' });
    const m = { n: ++seq, de: me.id, texto, hora: Date.now() };
    messages.push(m); if (messages.length > MAX_MSGS) messages.shift();
    for (const s of streams) send(s, 'mensagem', view(m, s.id));
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url === '/apagar') {
    messages = [];
    for (const s of streams) send(s, 'historico', []);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url === '/sair') {
    sessions.delete(me.t);
    for (const s of [...streams]) if (s.token === me.t) s.res.end();
    return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${https}` });
  }
  json(res, 404, { erro: 'Não encontrado.' });
}

setInterval(() => {
  for (const s of streams) {
    const sess = sessions.get(s.token);
    if (!sess || sess.exp < Date.now()) s.res.end(); else s.res.write(': ok\n\n');
  }
}, 25000).unref();

const port = process.env.PORT || 3000;
http.createServer((req, res) => handle(req, res).catch(() => {
  if (!res.headersSent) json(res, 400, { erro: 'Pedido inválido.' }); else res.end();
})).listen(port, () => console.log('Chat no ar na porta ' + port));

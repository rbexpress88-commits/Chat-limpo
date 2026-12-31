// Chat privado para duas pessoas. Mensagens e fotos somem depois de 24 horas.
// Com DATABASE_URL, ficam cifradas no banco; sem ela, só na memória (reiniciar apaga tudo).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), webpush = require('web-push');

// Aceita nomes com acento, minúsculas ou espaços (ex.: "Usuário 1").
const limpo = s => s.normalize('NFD').replace(/[^a-z0-9]/gi, '').toUpperCase();
const NOMES = ['USUARIO1', 'SENHA1', 'USUARIO2', 'SENHA2'], conf = {};
let enderecoBanco = '', temBanco = false;
for (const [k, v] of Object.entries(process.env)) {
  const n = limpo(k);
  if (n === 'DATABASEURL' && v.trim()) {
    temBanco = true;
    enderecoBanco = (/postgres(?:ql)?:\/\/[^\s'"]+/.exec(v) || [''])[0]; // aceita também o comando "psql '...'"
  }
  if (NOMES.includes(n) && v.trim() && (!conf[n] || k === n)) conf[n] = v.trim();
}
const { USUARIO1, SENHA1, USUARIO2, SENHA2 } = conf;
const norm = s => String(s).trim().toLowerCase();
const erros = NOMES.filter(n => !conf[n]).map(n => `Falta preencher ${n}.`);
for (const n of ['SENHA1', 'SENHA2']) if (conf[n] && conf[n].length < 8) erros.push(`${n} é curta: use pelo menos 8 caracteres.`);
if (USUARIO1 && USUARIO2 && norm(USUARIO1) === norm(USUARIO2)) erros.push('USUARIO1 e USUARIO2 precisam ser diferentes.');
if (temBanco && !(URL.canParse(enderecoBanco) && new URL(enderecoBanco).password)) erros.push('DATABASE_URL está incompleta: copie no Neon a linha inteira que começa com postgresql://, com a senha visível.');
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
const fotos = new Map(); // id -> Buffer (JPEG), ou null se ainda está só no banco
const MAX_FOTO = 3e6, MAX_FOTOS = 40; // no máximo ~120 MB

const page = fs.readFileSync(path.join(__dirname, 'index.html'));
const arquivos = new Map([
  ['/sw.js', 'text/javascript; charset=utf-8'], ['/manifest.webmanifest', 'application/manifest+json'],
  ['/icone-180.png', 'image/png'], ['/icone-512.png', 'image/png'],
].map(([u, tipo]) => [u, { tipo, dados: fs.readFileSync(path.join(__dirname, u)) }]));

// Notificações. As chaves vêm da configuração, para continuarem iguais quando o servidor reinicia.
const segredo = crypto.scryptSync(process.env.CHAVE_NOTIFICACOES || JSON.stringify([SENHA1, SENHA2]), 'chat-privado-push-v1', 64, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
const ec = crypto.createECDH('prime256v1'); ec.setPrivateKey(segredo.subarray(0, 32));
const vapid = {
  subject: process.env.RENDER_EXTERNAL_URL || 'https://chat-limpo.onrender.com',
  publicKey: ec.getPublicKey().toString('base64url'), privateKey: segredo.subarray(0, 32).toString('base64url'),
};
const PUSH_OK = /^(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
// Mensagens guardadas por 24 horas
const banco = enderecoBanco ? require('./banco')(enderecoBanco, Buffer.from(crypto.hkdfSync('sha256', segredo, '', 'chat-privado-banco-v1', 32))) : null;
const falhaBanco = e => console.error('Falha no banco de dados:', e.code || e.message);
let pronto = !banco;
async function carregar() {
  try {
    const r = await banco.abrir(DIA);
    messages = r.mensagens.slice(-MAX_MSGS); seq = messages.length;
    for (const id of r.fotos.slice(-MAX_FOTOS)) fotos.set(id, null);
    pronto = true;
    console.log('Banco de dados conectado');
  } catch (e) { falhaBanco(e); setTimeout(carregar, 10000); }
}
const primeira = banco ? carregar() : null;
function esquecer(ids) {
  for (const id of ids) fotos.delete(id);
  if (banco && ids.length) banco.apagar(ids).catch(falhaBanco);
}
function vencer() {
  const limite = Date.now() - DIA, velhas = messages.filter(m => m.hora < limite);
  if (!velhas.length) return;
  messages = messages.filter(m => m.hora >= limite);
  esquecer(velhas.flatMap(m => m.foto ? [m.id, m.foto] : [m.id]));
  for (const s of streams) send(s, 'historico', messages.map(m => view(m, s.id)));
}
setInterval(vencer, 60000).unref();
let aparelhos = []; // { id, sub, t, fora } — 'fora' impede que um selo antigo reative quem saiu

function subValida(x) {
  try {
    const u = new URL(x.endpoint);
    if (u.protocol !== 'https:' || u.port || !PUSH_OK.test(u.hostname) || x.endpoint.length > 1000) return null;
    if (Buffer.from(x.keys.p256dh, 'base64url').length !== 65 || Buffer.from(x.keys.auth, 'base64url').length !== 16) return null;
    return { endpoint: x.endpoint, keys: { p256dh: x.keys.p256dh, auth: x.keys.auth } };
  } catch { return null; }
}
function registrar(id, sub, t, fora = false) {
  const velho = aparelhos.find(a => a.sub.endpoint === sub.endpoint);
  if (velho && velho.t >= t) return;
  aparelhos = aparelhos.filter(a => a !== velho).concat({ id, sub, t, fora }).sort((a, b) => b.t - a.t);
  let n = { 1: 0, 2: 0 };
  aparelhos = aparelhos.filter(a => ++n[a.id] <= 3);
}
// O "selo" é a lista de aparelhos cifrada. Cada celular guarda uma cópia que não consegue ler
// e a devolve ao entrar; assim os avisos sobrevivem a um reinício sem banco de dados.
function selar() {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', segredo.subarray(32), iv);
  const d = Buffer.concat([c.update(JSON.stringify(aparelhos)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), d]).toString('base64url');
}
function abrirSelo(txt) {
  try {
    const b = Buffer.from(txt, 'base64url'), c = crypto.createDecipheriv('aes-256-gcm', segredo.subarray(32), b.subarray(0, 12), { authTagLength: 16 });
    c.setAuthTag(b.subarray(12, 28));
    for (const a of JSON.parse(Buffer.concat([c.update(b.subarray(28)), c.final()]).toString())) registrar(a.id, a.sub, a.t, a.fora);
  } catch { /* selo antigo ou inválido: ignora */ }
}
const mandarSelo = () => { for (const s of streams) send(s, 'selo', selar()); };
function avisar(lista, corpo) {
  for (const a of lista) {
    if (a.fora) continue;
    webpush.sendNotification(a.sub, JSON.stringify({ corpo }), { vapidDetails: vapid, TTL: 3600, urgency: 'high', timeout: 10000 }).catch(e => {
      if (e.statusCode === 404 || e.statusCode === 410) { registrar(a.id, a.sub, Date.now(), true); mandarSelo(); }
      else console.error('Falha ao enviar notificação:', e.statusCode || e.code || 'erro');
    });
  }
}
const json = (res, code, body, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const send = (s, type, data) => s.res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
const online = id => [...streams].some(s => s.id === id);
const presence = () => { for (const s of streams) send(s, 'presenca', { online: online(3 - s.id) }); };
const view = (m, id) => ({ n: m.n, texto: m.texto, foto: m.foto, hora: m.hora, minha: m.de === id });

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
// Devolve null se o conteúdo passar do limite.
function raw(req, max) {
  return new Promise((ok, no) => {
    let parts = [], size = 0;
    req.on('data', c => { size += c.length; if (size <= max) parts.push(c); else parts = []; });
    req.on('end', () => ok(size > max ? null : Buffer.concat(parts)));
    req.on('error', no);
  });
}
async function body(req) {
  const b = await raw(req, 20000);
  if (!b) throw new Error('grande');
  const v = JSON.parse(b.toString() || '{}');
  return v && typeof v === 'object' ? v : {};
}
function publicar(m) {
  m.id = crypto.randomBytes(16).toString('hex');
  messages.push(m);
  if (banco) banco.gravar(m.id, Buffer.from(JSON.stringify(m)), false, m.hora).catch(falhaBanco);
  if (messages.length > MAX_MSGS) { const v = messages.shift(); esquecer(v.foto ? [v.id, v.foto] : [v.id]); }
  for (const s of streams) send(s, 'mensagem', view(m, s.id));
  const outro = 3 - m.de;
  if (!online(outro)) avisar(aparelhos.filter(a => a.id === outro), 'Nova mensagem'); // nunca inclui o conteúdo
}

async function handle(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const url = req.url.split('?')[0];

  if (!pronto) {
    await primeira;
    if (!pronto) {
      res.writeHead(url === '/' ? 200 : 503, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="10"><title>Conectando</title><body style="font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:40px auto;padding:0 20px"><h1 style="font-size:24px">Conectando ao banco de dados</h1><p>Esta página tenta de novo sozinha. Se continuar assim por mais de 1 minuto, confira a DATABASE_URL em Environment, no Render.</p></body></html>');
    }
  }
  if (req.method === 'GET' && url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page);
  }
  const arq = req.method === 'GET' && arquivos.get(url);
  if (arq) { res.writeHead(200, { 'Content-Type': arq.tipo }); return res.end(arq.dados); }
  // Exigir JSON (ou JPEG) impede que outro site envie ações em nome do usuário.
  if (req.method === 'POST' && !(url === '/foto' ? /^image\/jpeg$/ : /^application\/json/).test(req.headers['content-type'] || '')) return json(res, 415, { erro: 'Formato inválido.' });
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
    const s = { id: me.id, token: me.t, res, cx: crypto.randomBytes(8).toString('hex') };
    streams.add(s);
    send(s, 'conexao', s.cx);
    send(s, 'historico', messages.map(m => view(m, me.id)));
    presence();
    res.on('close', () => { streams.delete(s); presence(); });
    return;
  }
  if (req.method === 'POST' && url === '/mensagem') {
    const b = await body(req);
    const texto = typeof b.texto === 'string' ? b.texto.trim() : '';
    if (!texto || texto.length > 4000) return json(res, 400, { erro: 'A mensagem deve ter de 1 a 4000 caracteres.' });
    publicar({ n: ++seq, de: me.id, texto, hora: Date.now() });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url === '/foto') {
    const b = await raw(req, MAX_FOTO);
    if (!b) return json(res, 413, { erro: 'Foto grande demais.' });
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return json(res, 400, { erro: 'Este arquivo não é uma foto válida.' });
    const foto = crypto.randomBytes(16).toString('hex');
    fotos.set(foto, b);
    if (banco) banco.gravar(foto, b, true, Date.now()).catch(falhaBanco);
    if (fotos.size > MAX_FOTOS) esquecer([fotos.keys().next().value]);
    publicar({ n: ++seq, de: me.id, texto: '', foto, hora: Date.now() });
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.startsWith('/foto/')) {
    const id = url.slice(6);
    let b = fotos.get(id);
    if (b === null) { b = await banco.foto(id); if (b && fotos.has(id)) fotos.set(id, b); }
    if (!b) return json(res, 404, { erro: 'Foto não disponível.' });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': b.length });
    return res.end(b);
  }
  // O celular avisa quando o app vai para segundo plano, para a pessoa passar a receber notificações.
  if (req.method === 'POST' && url === '/fechar') {
    const b = await body(req);
    for (const s of [...streams]) if (s.id === me.id && s.cx === b.cx) { streams.delete(s); s.res.end(); }
    presence();
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && url === '/push') {
    const b = await body(req), antes = JSON.stringify(aparelhos);
    if (typeof b.selo === 'string') abrirSelo(b.selo);
    if (b.sub) {
      const sub = subValida(b.sub);
      if (!sub) return json(res, 400, { erro: 'Este navegador não é compatível com as notificações.' });
      const atual = aparelhos.find(a => a.sub.endpoint === sub.endpoint);
      if (b.sair) registrar(me.id, sub, Date.now(), true);
      else if (!atual || atual.id !== me.id || atual.fora) registrar(me.id, sub, Date.now());
      if (b.teste) avisar(aparelhos.filter(a => a.sub.endpoint === sub.endpoint), 'Notificações ativadas');
    }
    if (JSON.stringify(aparelhos) !== antes) mandarSelo();
    return json(res, 200, { chave: vapid.publicKey, selo: selar() });
  }
  if (req.method === 'POST' && url === '/apagar') {
    messages = []; fotos.clear();
    const apagado = banco ? await banco.limpar().then(() => true, e => { falhaBanco(e); return false; }) : true;
    for (const s of streams) send(s, 'historico', []);
    if (!apagado) return json(res, 503, { erro: 'Não consegui apagar a cópia guardada. Toque em Apagar tudo de novo.' });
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

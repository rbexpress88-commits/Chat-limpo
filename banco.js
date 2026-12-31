// Guarda mensagens e fotos cifradas no Postgres. O banco nunca recebe o conteúdo legível nem a chave.
const crypto = require('crypto');

module.exports = function criarBanco(endereco, chave) {
  const { Pool } = require('pg');
  const u = new URL(endereco);
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  u.search = ''; // o TLS é definido abaixo, sempre com verificação do certificado
  const pool = new Pool({ connectionString: u.href, ssl: local ? false : { rejectUnauthorized: true }, max: 2, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000, query_timeout: 15000 });
  pool.on('error', () => {}); // o banco grátis fecha conexões paradas; a próxima consulta reconecta

  const cifrar = (id, b) => {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chave, iv);
    c.setAAD(Buffer.from(id));
    const d = Buffer.concat([c.update(b), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), d]);
  };
  const decifrar = (id, b) => {
    try {
      const c = crypto.createDecipheriv('aes-256-gcm', chave, b.subarray(0, 12), { authTagLength: 16 });
      c.setAAD(Buffer.from(id)); c.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([c.update(b.subarray(28)), c.final()]);
    } catch { return null; } // gravado com outras senhas
  };

  // Uma gravação por vez, na ordem, para "Apagar tudo" nunca ser ultrapassado por uma mensagem anterior.
  let fila = Promise.resolve();
  const naFila = f => { const p = fila.then(f); fila = p.catch(() => {}); return p; };

  return {
    async abrir(validade) {
      await pool.query('CREATE TABLE IF NOT EXISTS chat_itens (ordem BIGSERIAL PRIMARY KEY, id TEXT UNIQUE NOT NULL, foto BOOLEAN NOT NULL, dados BYTEA NOT NULL, criado BIGINT NOT NULL)');
      await pool.query('DELETE FROM chat_itens WHERE criado < $1', [Date.now() - validade]);
      const m = await pool.query('SELECT id, dados FROM chat_itens WHERE NOT foto ORDER BY ordem');
      const f = await pool.query('SELECT id FROM chat_itens WHERE foto ORDER BY ordem');
      return {
        mensagens: m.rows.map(r => decifrar(r.id, r.dados)).filter(Boolean).map(b => JSON.parse(b.toString())),
        fotos: f.rows.map(r => r.id),
      };
    },
    gravar: (id, dados, foto, criado) => naFila(() => pool.query('INSERT INTO chat_itens (id, foto, dados, criado) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id, foto, cifrar(id, dados), criado])),
    async foto(id) {
      const r = await pool.query('SELECT dados FROM chat_itens WHERE id = $1 AND foto', [id]);
      return r.rows[0] ? decifrar(id, r.rows[0].dados) : null;
    },
    apagar: ids => naFila(() => pool.query('DELETE FROM chat_itens WHERE id = ANY($1)', [ids])),
    limpar: () => naFila(() => pool.query('DELETE FROM chat_itens')),
  };
};

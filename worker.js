// Cinemateca - Worker v2: chaves do TMDB/OMDb + contas, listas, notas, comentários e curtidas.
// Precisa de um banco D1 ligado com o nome DB. A conta nº 1 (a primeira criada) é a do administrador.
const enc = new TextEncoder();
let ready = false;
const COLORS = ['#7b2cbf','#c2185b','#1976d2','#00897b','#f57c00','#5d4037','#388e3c','#6a1b9a','#d84315','#0097a7'];
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const pub = u => ({ id: u.id, name: u.name, photo: u.photo || null, color: u.color });

async function hash(pass, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pass), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 100000, hash: 'SHA-256' }, k, 256));
}
async function init(db) {
  if (ready) return;
  await db.batch([
    'CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE COLLATE NOCASE,pass TEXT,salt TEXT,photo TEXT,color TEXT,created INTEGER)',
    'CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER,created INTEGER)',
    'CREATE TABLE IF NOT EXISTS items(user_id INTEGER,key TEXT,watched INTEGER,rating REAL,data TEXT,PRIMARY KEY(user_id,key))',
    'CREATE TABLE IF NOT EXISTS admin_ratings(key TEXT PRIMARY KEY,rating REAL)',
    'CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT,user_id INTEGER,text TEXT,created INTEGER)',
    'CREATE TABLE IF NOT EXISTS likes(comment_id INTEGER,user_id INTEGER,PRIMARY KEY(comment_id,user_id))',
    'CREATE INDEX IF NOT EXISTS i_items_key ON items(key)',
    'CREATE INDEX IF NOT EXISTS i_comments_key ON comments(key)',
  ].map(s => db.prepare(s)));
  ready = true;
}

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': (env.ALLOWED_ORIGIN || '*').trim(),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const reply = (b, s = 200) => new Response(typeof b === 'string' ? b : JSON.stringify(b),
      { status: s, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
    const url = new URL(request.url), P = url.pathname, Q = url.searchParams;
    const tmdbKey = (env.TMDB_KEY || '').trim(), omdbKey = (env.OMDB_KEY || '').trim();

    try {
      if (P === '/teste') return reply({ tmdb_tamanho: tmdbKey.length, omdb_tamanho: omdbKey.length, banco: env.DB ? 'ok' : 'faltando' });

      if (P.startsWith('/tmdb/')) {
        if (!tmdbKey) return reply({ erro: 'Falta o segredo TMDB_KEY' }, 500);
        const params = new URLSearchParams(url.search), headers = { accept: 'application/json' };
        if (tmdbKey.startsWith('eyJ')) headers.Authorization = 'Bearer ' + tmdbKey; else params.set('api_key', tmdbKey);
        const r = await fetch('https://api.themoviedb.org/3' + P.slice(5) + '?' + params, { headers });
        return reply(await r.text(), r.status);
      }
      if (P === '/omdb') {
        if (!omdbKey) return reply({ erro: 'Falta o segredo OMDB_KEY' }, 500);
        const params = new URLSearchParams(url.search); params.set('apikey', omdbKey);
        const r = await fetch('https://www.omdbapi.com/?' + params);
        return reply(await r.text(), r.status);
      }

      if (!env.DB) return reply({ erro: 'Banco D1 não ligado (binding DB).' }, 500);
      const db = env.DB; await init(db);
      const one = (sql, ...a) => db.prepare(sql).bind(...a).first();
      const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
      const run = (sql, ...a) => db.prepare(sql).bind(...a).run();
      const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
      const tok = (request.headers.get('Authorization') || '').replace('Bearer ', '').trim();
      const me = tok ? await one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', tok) : null;
      const isAdm = u => !!u && u.id === Number(env.ADMIN_ID || 1);
      const nota = v => v === null || v === undefined || v === '' || isNaN(v) ? null : Math.min(10, Math.max(0, Number(v)));

      // ---------- contas ----------
      if (P === '/auth/register' || P === '/auth/login') {
        const name = String(body.name || '').trim(), pass = String(body.pass || '');
        if (name.length < 2 || name.length > 24 || pass.length < 6) return reply({ erro: 'Use um nome de 2 a 24 letras e senha com pelo menos 6.' }, 400);
        let u = await one('SELECT * FROM users WHERE name=?', name);
        if (P === '/auth/register') {
          if (u) return reply({ erro: 'Esse nome já está em uso.' }, 409);
          const salt = rnd(16);
          await run('INSERT INTO users(name,pass,salt,color,created) VALUES(?,?,?,?,?)', name, await hash(pass, salt), salt, COLORS[Math.floor(Math.random() * COLORS.length)], Date.now());
          u = await one('SELECT * FROM users WHERE name=?', name);
        } else if (!u || await hash(pass, u.salt) !== u.pass) return reply({ erro: 'Nome ou senha incorretos.' }, 401);
        const token = rnd(32);
        await run('INSERT INTO sessions VALUES(?,?,?)', token, u.id, Date.now());
        return reply({ token, user: { ...pub(u), admin: isAdm(u) } });
      }

      // ---------- públicos (não precisam de conta) ----------
      if (P === '/user') { // perfil + assistidos com nota
        const u = await one('SELECT * FROM users WHERE id=?', Number(Q.get('id')));
        if (!u) return reply({ erro: 'Perfil não encontrado.' }, 404);
        const rows = await all('SELECT data FROM items WHERE user_id=? AND watched=1 ORDER BY rating IS NULL, rating DESC', u.id);
        return reply({ user: pub(u), watched: rows.map(r => JSON.parse(r.data)) });
      }
      if (P === '/title') { // estrelas + comentários de um título
        const key = Q.get('key') || '';
        const s = await one('SELECT AVG(rating) avg, COUNT(rating) n FROM items WHERE key=? AND watched=1 AND rating IS NOT NULL', key);
        const a = await one('SELECT rating FROM admin_ratings WHERE key=?', key);
        const cs = await all(`SELECT c.id,c.text,c.created,u.id uid,u.name,u.photo,u.color,
          (SELECT COUNT(*) FROM likes l WHERE l.comment_id=c.id) likes,
          (SELECT COUNT(*) FROM likes l WHERE l.comment_id=c.id AND l.user_id=?) liked
          FROM comments c JOIN users u ON u.id=c.user_id WHERE c.key=? ORDER BY likes DESC, c.created DESC LIMIT 200`, me ? me.id : 0, key);
        return reply({ avg: s.avg, count: s.n, admin: a ? a.rating : null,
          comments: cs.map(c => ({ id: c.id, text: c.text, created: c.created, likes: c.likes, liked: !!c.liked, mine: !!me && c.uid === me.id,
            user: { id: c.uid, name: c.name, photo: c.photo, color: c.color } })) });
      }
      if (P === '/titles') { // estrelas de vários títulos de uma vez: ?keys=movie1,tv2
        const keys = (Q.get('keys') || '').split(',').filter(Boolean).slice(0, 60);
        if (!keys.length) return reply({});
        const q = keys.map(() => '?').join(','), out = {};
        for (const r of await all(`SELECT key,AVG(rating) avg,COUNT(rating) n FROM items WHERE watched=1 AND rating IS NOT NULL AND key IN (${q}) GROUP BY key`, ...keys)) out[r.key] = { avg: r.avg, count: r.n };
        for (const r of await all(`SELECT key,rating FROM admin_ratings WHERE key IN (${q})`, ...keys)) (out[r.key] = out[r.key] || {}).admin = r.rating;
        return reply(out);
      }

      // ---------- daqui para baixo precisa estar logado ----------
      if (!me) return reply({ erro: 'Entre na sua conta.' }, 401);

      if (P === '/auth/logout') { await run('DELETE FROM sessions WHERE token=?', tok); return reply({ ok: true }); }
      if (P === '/me') {
        if (request.method === 'POST') {
          const name = body.name != null ? String(body.name).trim() : me.name;
          if (name.length < 2 || name.length > 24) return reply({ erro: 'Use um nome de 2 a 24 letras.' }, 400);
          if (name.toLowerCase() !== me.name.toLowerCase() && await one('SELECT 1 FROM users WHERE name=?', name)) return reply({ erro: 'Esse nome já está em uso.' }, 409);
          let photo = me.photo;
          if (body.photo !== undefined) photo = typeof body.photo === 'string' && body.photo.startsWith('data:image/') && body.photo.length < 150000 ? body.photo : null;
          await run('UPDATE users SET name=?,photo=? WHERE id=?', name, photo, me.id);
          Object.assign(me, { name, photo });
        }
        return reply({ user: { ...pub(me), admin: isAdm(me) } });
      }
      if (P === '/lib') {
        if (request.method === 'POST') {
          const list = Array.isArray(body.items) ? body.items : [body.item];
          const st = list.filter(it => it && it.key).slice(0, 2000).map(it => db.prepare('INSERT OR REPLACE INTO items VALUES(?,?,?,?,?)')
            .bind(me.id, String(it.key), it.watched ? 1 : 0, it.watched ? nota(it.rating) : null, JSON.stringify(it).slice(0, 20000)));
          if (st.length) await db.batch(st);
          return reply({ ok: true, salvos: st.length });
        }
        return reply({ lib: (await all('SELECT data FROM items WHERE user_id=?', me.id)).map(r => JSON.parse(r.data)) });
      }
      if (P === '/lib/del') { await run('DELETE FROM items WHERE user_id=? AND key=?', me.id, String(body.key)); return reply({ ok: true }); }

      if (P === '/comment') {
        const text = String(body.text || '').trim().slice(0, 1000);
        if (!text || !body.key) return reply({ erro: 'Escreva um comentário.' }, 400);
        const r = await run('INSERT INTO comments(key,user_id,text,created) VALUES(?,?,?,?)', String(body.key), me.id, text, Date.now());
        return reply({ ok: true, id: r.meta.last_row_id });
      }
      if (P === '/comment/del') {
        const c = await one('SELECT user_id FROM comments WHERE id=?', Number(body.id));
        if (!c || (c.user_id !== me.id && !isAdm(me))) return reply({ erro: 'Sem permissão.' }, 403);
        await db.batch([db.prepare('DELETE FROM comments WHERE id=?').bind(Number(body.id)), db.prepare('DELETE FROM likes WHERE comment_id=?').bind(Number(body.id))]);
        return reply({ ok: true });
      }
      if (P === '/like') { // curtir / descurtir (cada pessoa conta uma vez)
        const id = Number(body.id);
        const had = await one('SELECT 1 FROM likes WHERE comment_id=? AND user_id=?', id, me.id);
        await run(had ? 'DELETE FROM likes WHERE comment_id=? AND user_id=?' : 'INSERT INTO likes VALUES(?,?)', id, me.id);
        return reply({ liked: !had, likes: (await one('SELECT COUNT(*) n FROM likes WHERE comment_id=?', id)).n });
      }
      if (P === '/admin/rate') { // nota do administrador (estrelas vermelhas)
        if (!isAdm(me)) return reply({ erro: 'Só o administrador pode dar essa nota.' }, 403);
        const r = nota(body.rating);
        if (r === null) await run('DELETE FROM admin_ratings WHERE key=?', String(body.key));
        else await run('INSERT OR REPLACE INTO admin_ratings VALUES(?,?)', String(body.key), r);
        return reply({ ok: true });
      }
      return reply({ erro: 'Caminho não encontrado.' }, 404);
    } catch (e) {
      return reply({ erro: String(e) }, 502);
    }
  },
};

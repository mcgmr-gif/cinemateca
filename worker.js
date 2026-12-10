// Cloudflare Worker: guarda suas chaves em segredo e repassa só as consultas que o site precisa.
// Segredos a criar no Cloudflare: TMDB_KEY (obrigatório) e OMDB_KEY (opcional, para notas do IMDb e Rotten Tomatoes).
// Variável opcional: ALLOWED_ORIGIN = endereço do seu site (ex.: https://seunome.github.io). Sem ela, qualquer site pode usar o Worker.
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin'
    };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (req.method !== 'GET') return new Response('Método não permitido', { status: 405, headers: cors });

    let target;
    if (u.pathname.startsWith('/tmdb/')) {
      const path = u.pathname.slice(5);
      if (!/^\/(search\/multi|discover\/(movie|tv)|movie\/\d+|tv\/\d+)$/.test(path))
        return new Response('Consulta não permitida', { status: 403, headers: cors });
      const p = new URLSearchParams(u.search);
      p.delete('api_key');
      p.set('api_key', env.TMDB_KEY);
      target = 'https://api.themoviedb.org/3' + path + '?' + p;
    } else if (u.pathname === '/omdb') {
      const i = u.searchParams.get('i') || '';
      if (!/^tt\d+$/.test(i)) return new Response('Código inválido', { status: 400, headers: cors });
      if (!env.OMDB_KEY) return new Response('OMDb não configurado', { status: 501, headers: cors });
      target = 'https://www.omdbapi.com/?apikey=' + env.OMDB_KEY + '&i=' + i;
    } else {
      return new Response('Não encontrado', { status: 404, headers: cors });
    }

    const cache = caches.default, key = new Request(target);
    let r = await cache.match(key);
    if (!r) {
      const up = await fetch(target);
      r = new Response(up.body, up);
      r.headers.set('Cache-Control', 'public, max-age=21600');
      if (up.ok) await cache.put(key, r.clone());
    }
    const out = new Response(r.body, r);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  }
};

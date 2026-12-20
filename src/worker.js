export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // 1. Optional bearer token guard for cloud sync (set SYNC_TOKEN secret in Cloudflare if desired)
    const authOk = () => {
      if (!env.SYNC_TOKEN) return true;
      const h = request.headers.get('Authorization') || '';
      return h === `Bearer ${env.SYNC_TOKEN}`;
    };

    // 2. Cloud progress sync: GET /api/state
    if (url.pathname === '/api/state' && request.method === 'GET') {
      if (!authOk()) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      if (!env.GYM_KV) return new Response(JSON.stringify({ error: 'GYM_KV binding missing' }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      const data = await env.GYM_KV.get('gym_tracker_v1');
      return new Response(data || '{}', {
        headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      });
    }

    // 3. Cloud progress sync: PUT /api/state
    if (url.pathname === '/api/state' && request.method === 'PUT') {
      if (!authOk()) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      if (!env.GYM_KV) return new Response(JSON.stringify({ error: 'GYM_KV binding missing' }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      const body = await request.text();
      if (body.length > 5_000_000) return new Response(JSON.stringify({ error: 'Payload too large' }), { status: 413, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      await env.GYM_KV.put('gym_tracker_v1', body);
      return new Response(JSON.stringify({ ok: true, savedAt: new Date().toISOString() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 4. Gemini AI Vision proxy: POST /api/analyze (keeps GEMINI_API_KEY hidden on server)
    if (url.pathname === '/api/analyze' && request.method === 'POST') {
      if (!env.GEMINI_API_KEY) {
        return new Response(JSON.stringify({ error: 'Chưa cấu hình secret GEMINI_API_KEY trên Cloudflare Worker.' }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      try {
        const { imageBase64, mimeType, prompt } = await request.json();
        const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
        const resp = await fetch(apiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt || 'Phân tích calo và macro món ăn này bằng tiếng Việt dạng JSON.' },
                { inline_data: { mime_type: mimeType || 'image/jpeg', data: imageBase64 } }
              ]
            }],
            generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
          })
        });
        const data = await resp.json();
        if (!resp.ok) {
          return new Response(JSON.stringify({ error: data?.error?.message || `Gemini HTTP ${resp.status}` }), {
            status: resp.status,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        return new Response(JSON.stringify({ text }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message || 'Worker proxy error' }), {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 5. Serve static web app from ./public
    return env.ASSETS.fetch(request);
  }
};

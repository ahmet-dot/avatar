export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { songs } = req.body;
  if (!songs || songs.length < 1) return res.status(400).json({ error: 'No songs provided' });

  const songList = songs.map((s, i) => `${i + 1}. ${s}`).join('\n');

  // ── Step 1: Claude generates the character profile ──
  let character;
  try {
    const claudeRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1000,
        messages: [{
          role: 'user',
          content: `You are an anime character creator. Based on these songs a person loves, create their unique anime alter ego.

Songs:
${songList}

Respond ONLY with valid JSON, no markdown, no extra text. Use exactly this structure:
{
  "name": "character name (2-3 words, anime style, poetic)",
  "title": "their title or role (e.g. 'The Wandering Archivist')",
  "element": "one word element — choose from: void, storm, ember, glass, tide, shadow, bloom, frost, aether, cinder",
  "archetype": "one word (e.g. Wanderer, Oracle, Guardian, Phantom, Rebel, Sage)",
  "aesthetic": "2-3 words (e.g. Dark Academia, Ethereal Core, Cyber Noir)",
  "weakness": "one short phrase",
  "backstory": "2-3 poetic, emotional sentences inspired by the musical themes.",
  "powers": [
    {"name": "Intuition", "value": 87},
    {"name": "Resilience", "value": 73},
    {"name": "Intensity", "value": 91},
    {"name": "Mystery", "value": 65},
    {"name": "Creativity", "value": 78}
  ],
  "imagePrompt": "anime portrait, solo character, detailed face, expressive eyes, [describe hair color, eye color, outfit, expression, atmosphere based on their musical soul], studio lighting, high quality, ethereal atmosphere, soft bokeh background"
}`
        }]
      })
    });

    if (!claudeRes.ok) throw new Error('Claude API error: ' + claudeRes.status);
    const claudeData = await claudeRes.json();
    const raw = claudeData.content?.[0]?.text || '';
    const clean = raw.replace(/```json|```/g, '').trim();
    character = JSON.parse(clean);
  } catch (e) {
    console.error('Claude error:', e);
    return res.status(502).json({ error: 'Character generation failed' });
  }

  // ── Step 2: Replicate generates the anime portrait ──
  let imageUrl = null;
  try {
    const replicateToken = process.env.REPLICATE_API_TOKEN;
    if (replicateToken && character.imagePrompt) {

      // Start the prediction
      const startRes = await fetch('https://api.replicate.com/v1/models/black-forest-labs/flux-schnell/predictions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${replicateToken}`,
          'Prefer': 'wait', // wait up to 60s for result
        },
        body: JSON.stringify({
          input: {
            prompt: character.imagePrompt,
            aspect_ratio: '1:1',
            num_outputs: 1,
            output_format: 'webp',
            output_quality: 80,
          }
        })
      });

      if (startRes.ok) {
        const prediction = await startRes.json();
        // With Prefer: wait, output should be ready immediately
        if (prediction.output && prediction.output[0]) {
          imageUrl = prediction.output[0];
        } else if (prediction.id) {
          // Poll if not ready yet (fallback)
          imageUrl = await pollReplicate(prediction.id, replicateToken);
        }
      }
    }
  } catch (e) {
    console.error('Replicate error (non-fatal):', e);
    // Don't fail the whole request — generative CSS avatar will show instead
  }

  return res.status(200).json({ ...character, imageUrl });
}

async function pollReplicate(id, token, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    await new Promise(r => setTimeout(r, 2000));
    const r = await fetch(`https://api.replicate.com/v1/predictions/${id}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await r.json();
    if (data.status === 'succeeded' && data.output?.[0]) return data.output[0];
    if (data.status === 'failed') break;
  }
  return null;
}

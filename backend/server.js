import express from 'express';
import cors from 'cors';
import 'dotenv/config';

/* ---------- Configuration ---------- */

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MAX_TOKENS = Number(process.env.MAX_TOKENS) || 2048;
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'http://localhost:5500')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Only these model IDs can be requested by the frontend.
const ALLOWED_MODELS = new Set(['claude-haiku-5-5', 'claude-sonnet-5-6']);
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const MAX_MESSAGES = 60;
const MAX_MESSAGE_CHARS = 20000;
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SYSTEM_CHARS = 2000;

const BASE_SYSTEM_PROMPT =
  'You are AETHER, a helpful and precise AI assistant. Answer clearly and ' +
  'with good structure. Put code in fenced Markdown code blocks.';

if (!API_KEY) {
  console.error('Missing ANTHROPIC_API_KEY. Add it to your .env file.');
  process.exit(1);
}

/* ---------- Validation ---------- */

// Turns a data URL such as "data:image/png;base64,..." into its parts.
function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return null;
  return { mediaType: match[1], data: match[2] };
}

function validateBody(body) {
  if (!ALLOWED_MODELS.has(body.model)) {
    return { error: 'Unknown model.' };
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return { error: 'The messages field must be a non-empty array.' };
  }
  if (body.messages.length > MAX_MESSAGES) {
    return { error: `Too many messages. The limit is ${MAX_MESSAGES}.` };
  }

  const messages = [];
  for (const m of body.messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      return { error: 'Each message needs a role (user or assistant) and text content.' };
    }
    if (m.content.length > MAX_MESSAGE_CHARS) {
      return { error: 'A message is too long.' };
    }
    messages.push({ role: m.role, content: m.content });
  }

  // Anthropic expects the conversation to start with a user turn.
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return { error: 'The last message must come from the user.' };
  }

  const rawImages = Array.isArray(body.attachments) ? body.attachments : [];
  if (rawImages.length > MAX_IMAGES) {
    return { error: `You can send up to ${MAX_IMAGES} images at once.` };
  }

  const images = [];
  for (const item of rawImages) {
    const parsed = parseDataUrl(item && item.dataUrl);
    if (!parsed || !ALLOWED_IMAGE_TYPES.has(parsed.mediaType)) {
      return { error: 'Only PNG, JPEG, WebP, or GIF images are supported.' };
    }
    if (Math.floor((parsed.data.length * 3) / 4) > MAX_IMAGE_BYTES) {
      return { error: 'An image is larger than 5 MB.' };
    }
    images.push(parsed);
  }

  const system = typeof body.system === 'string' ? body.system.slice(0, MAX_SYSTEM_CHARS) : '';

  return { value: { model: body.model, messages, images, system } };
}

// Attaches any images to the newest user message, in Anthropic's format.
function toAnthropicMessages(messages, images) {
  const list = messages.map((m) => ({ role: m.role, content: m.content }));

  if (images.length) {
    const last = list[list.length - 1];
    last.content = [
      ...images.map((img) => ({
        type: 'image',
        source: { type: 'base64', media_type: img.mediaType, data: img.data },
      })),
      { type: 'text', text: last.content || 'Please describe the attached image.' },
    ];
  }

  return list;
}

/* ---------- Streaming helpers ---------- */

// Reads one Server-Sent Events block and writes any text it contains to the response.
function forwardTextDelta(rawEvent, res) {
  const dataLine = rawEvent.split('\n').find((line) => line.startsWith('data:'));
  if (!dataLine) return;

  const payload = dataLine.slice(5).trim();
  if (!payload) return;

  let event;
  try {
    event = JSON.parse(payload);
  } catch {
    return;
  }

  if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) {
    res.write(event.delta.text);
  } else if (event.type === 'error') {
    console.error('Upstream stream error:', event.error);
  }
}

/* ---------- App ---------- */

const app = express();

app.use(
  cors({
    origin(origin, callback) {
      // Requests without an Origin header (such as curl) are allowed.
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Origin not allowed'));
      }
    },
  })
);

app.use(express.json({ limit: '12mb' }));

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.post('/api/chat', async (req, res) => {
  const result = validateBody(req.body || {});
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }

  const { model, messages, images, system } = result.value;

  // Cancel the upstream request if the browser stops or disconnects.
  const upstreamController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) upstreamController.abort();
  });

  let upstream;
  try {
    upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        stream: true,
        system: [BASE_SYSTEM_PROMPT, system].filter(Boolean).join('\n\n'),
        messages: toAnthropicMessages(messages, images),
      }),
      signal: upstreamController.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') return;
    console.error('Could not reach the AI service:', err.message);
    return res.status(502).json({ error: 'Could not reach the AI service.' });
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    console.error('AI service error', upstream.status, detail);
    const status = upstream.status === 429 ? 429 : 502;
    return res.status(status).json({ error: 'The AI service returned an error.' });
  }

  // The frontend reads this response as a text stream.
  res.status(200);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  try {
    const decoder = new TextDecoder();
    let buffer = '';

    for await (const chunk of upstream.body) {
      buffer += decoder.decode(chunk, { stream: true });

      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        forwardTextDelta(rawEvent, res);
      }
    }
  } catch (err) {
    if (err.name !== 'AbortError') console.error('Stream interrupted:', err.message);
  }

  res.end();
});

// Catches CORS rejections and malformed JSON.
app.use((err, req, res, next) => {
  if (err.message === 'Origin not allowed') {
    return res.status(403).json({ error: 'Origin not allowed.' });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'The request body is not valid JSON.' });
  }
  console.error(err);
  res.status(500).json({ error: 'Server error.' });
});

app.listen(PORT, () => {
  console.log(`AETHER backend running on http://localhost:${PORT}`);
});

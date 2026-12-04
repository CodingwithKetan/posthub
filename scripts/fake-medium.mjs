#!/usr/bin/env node
// A fake Medium API (v1) for smoke tests and demos. Nothing reaches Medium. It answers the calls
// PostHub makes with an existing integration token (/me, /images, /users/{id}/posts) and remembers
// the stories so a test can check them.
//
//   node scripts/fake-medium.mjs                  # listens on 127.0.0.1:12000
//   PORT=12100 HOST=0.0.0.0 node scripts/fake-medium.mjs
//
// Point PostHub at it with MEDIUM_API_BASE=http://localhost:12000/v1 (from docker compose:
// http://host.docker.internal:12000/v1). Any token works and belongs to @fakewriter, except:
//   …BADTOKEN…    401, "Token was invalid"
//   …DROP…        creating a story cuts the connection after it was saved (did it post? unknown)
//
// GET  /stories   what was created, newest last
// POST /reset     forget everything
import http from "node:http";

const PORT = Number(process.env.PORT ?? 12000);
const HOST = process.env.HOST ?? "127.0.0.1";
const ME = { id: "1f86fake0000a1", username: "fakewriter", name: "Fake Writer", url: "https://medium.com/@fakewriter", imageUrl: "https://cdn-images-1.medium.com/fit/c/400/400/fake.png" };

let stories = [];
let images = 0;

const fail = (code, message, errCode) => [code, { errors: [{ message, code: errCode }] }];

async function handle(method, path, token, body, socket) {
  if (token.includes("BADTOKEN")) return fail(401, "Token was invalid.", 6003);
  if (method === "GET" && path === "/v1/me") return [200, { data: ME }];
  if (method === "POST" && path === "/v1/images") {
    if (!body.image) return fail(400, "Image is missing.", 6025);
    images++;
    return [201, { data: { url: `https://cdn-images-1.medium.com/fake/${images}.jpg`, md5: `fake${images}` } }];
  }
  const m = /^\/v1\/users\/([^/]+)\/posts$/.exec(path);
  if (method === "POST" && m) {
    if (m[1] !== ME.id) return fail(403, "You do not have permission to publish as that user.", 6027);
    if (!body.title || !body.content) return fail(400, "Title and content are required.", 2004);
    const id = `fake${(Date.now() % 1e8).toString(16)}${stories.length}`;
    const story = {
      id,
      title: body.title,
      authorId: ME.id,
      tags: (body.tags ?? []).slice(0, 3), // like the real API: only the first three are kept
      url: `https://medium.com/@${ME.username}/${String(body.title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${id}`,
      canonicalUrl: body.canonicalUrl ?? "",
      publishStatus: body.publishStatus ?? "public",
      publishedAt: Date.now(),
      license: body.license ?? "all-rights-reserved",
      licenseUrl: "https://medium.com/policy/9db0094a1e0f",
      contentFormat: body.contentFormat,
      content: body.content,
      notifyFollowers: body.notifyFollowers ?? null,
    };
    stories.push(story);
    if (token.includes("DROP")) {
      socket.destroy();
      return null;
    }
    const { content: _c, contentFormat: _f, notifyFollowers: _n, ...shown } = story;
    return [201, { data: shown }];
  }
  return fail(404, "Not found.", 0);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  const send = (code, body) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && url.pathname === "/stories") return send(200, stories);
  if (req.method === "POST" && url.pathname === "/reset") {
    stories = [];
    images = 0;
    return send(200, { ok: true });
  }
  const auth = req.headers.authorization ?? "";
  if (!auth.startsWith("Bearer ") || auth.length < 12) return send(401, { errors: [{ message: "Token was invalid.", code: 6003 }] });
  let body = {};
  try {
    const type = req.headers["content-type"] ?? "";
    if (type.includes("multipart/form-data")) {
      const form = await new Request("http://x/", { method: "POST", headers: { "content-type": type }, body: raw }).formData();
      for (const [k, v] of form.entries()) body[k] = typeof v === "string" ? v : { name: v.name, size: v.size, type: v.type };
    } else if (raw.length) body = JSON.parse(raw.toString("utf8"));
  } catch {
    return send(400, { errors: [{ message: "Bad request.", code: 2000 }] });
  }
  const out = await handle(req.method, url.pathname, auth.slice(7), body, req.socket);
  if (!out) return;
  console.log(`${new Date().toISOString()} ${req.method} ${url.pathname} → ${out[0]}`);
  send(out[0], out[1]);
});

server.listen(PORT, HOST, () => console.log(`fake Medium API on http://${HOST}:${PORT}/v1`));

/**
 * Local stand-ins for Supabase Storage and Ollama, so the security suite never talks to real services.
 * Every call is recorded; tests read the log through GET /__log and reset it with POST /__reset.
 */
import http from "node:http";

export function startFakeServices({ storagePort, ollamaPort, serviceRoleKey }) {
  const log = [];
  const objects = new Map(); // "bucket/path" -> { contentType, body }

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const readRaw = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => resolve(Buffer.concat(chunks)));
    });
  const readBody = async (req) => (await readRaw(req)).toString("utf8");

  // Fake GitHub: "era-demo/lessons" is public (POST /__github/bump makes a new commit that changes loops.py),
  // "era-demo/secret" is private, "era-demo/huge" has too many files, anything else is 404.
  const github = { revision: 1 };
  const sha = (n) => String(n).repeat(40).slice(0, 40).replace(/[^0-9a-f]/g, "a");
  const notebook = JSON.stringify({
    metadata: { kernelspec: { language: "python" } },
    cells: [
      { cell_type: "markdown", source: ["# Lists\n", "A list keeps items in order."] },
      { cell_type: "code", source: "nums = [1, 2, 3]\nfor n in nums:\n    print(n * 2)", outputs: [{ output_type: "stream", text: ["2\n", "4\n", "6\n"] }, { output_type: "display_data", data: { "image/png": "iVBORw0KGgo=" } }] }
    ]
  });
  const repoFiles = () => ({
    "README.md": "# Demo lessons\n\nGITHUB_README_MARKER for the course.",
    "lessons/intro.ipynb": notebook,
    "lessons/loops.py": `def count(limit):\n    for i in range(limit):\n        print(i)  # revision ${github.revision}\n`,
    "lessons/diagram.png": "PNGDATA"
  });
  const fakeGithub = (url, req, res) => {
    if (url.pathname === "/__github/bump") {
      github.revision += 1;
      return send(res, 200, { revision: github.revision });
    }
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (parts[0] === "github-raw") {
      const [, owner, repo, commit, ...path] = parts;
      const files = owner === "era-demo" && repo === "lessons" && commit === sha(github.revision) ? repoFiles() : {};
      const content = files[path.join("/")];
      if (content === undefined) return send(res, 404, "404: Not Found");
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(content);
    }
    const [, kind, owner, repo, ...rest] = parts;
    if (kind !== "repos" || owner !== "era-demo" || !["lessons", "secret", "huge"].includes(repo)) return send(res, 404, { message: "Not Found" });
    if (rest.length === 0) return send(res, 200, { private: repo === "secret", default_branch: "main" });
    if (rest[0] === "commits") return rest[1] === "main" ? send(res, 200, { sha: sha(github.revision) }) : send(res, 404, { message: "No commit found" });
    if (rest[0] === "git" && rest[1] === "trees") {
      const files = repo === "huge" ? Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}.md`, "x"])) : repoFiles();
      return send(res, 200, { truncated: false, tree: Object.entries(files).map(([path, content]) => ({ path, type: "blob", size: Buffer.byteLength(content) })) });
    }
    return send(res, 404, { message: "Not Found" });
  };

  const storage = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${storagePort}`);
    const raw = await readRaw(req);
    const body = raw.toString("utf8");
    if (url.pathname === "/__log") return send(res, 200, log);
    if (url.pathname === "/__reset") {
      log.length = 0;
      return send(res, 200, { ok: true });
    }

    const authorized = req.headers.authorization === `Bearer ${serviceRoleKey}`;
    const entry = { method: req.method, path: url.pathname, body: body ? safeJson(body) : null, upsert: req.headers["x-upsert"] ?? null, authorized };
    log.push(entry);

    // Browsers upload straight to signed URLs (cross-origin), like Supabase Storage: answer CORS preflights.
    if (url.pathname.startsWith("/storage/v1/object/upload/sign/")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "PUT, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "content-type, x-upsert, authorization");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
      }
    }
    // Telegram user-account (MTProto) stand-in for teachers' own numbers. Magic values drive each outcome.
    if (url.pathname.startsWith("/mtproto/") && req.method === "POST") {
      const input = entry.body ?? {};
      const LIVE = "live-session-SECRET";
      const user = { id: "4242", username: "nodira_opa", name: "Nodira Opa" };
      switch (url.pathname.slice("/mtproto/".length)) {
        case "sendCode":
          return send(res, 200, String(input.phone).endsWith("0000") ? { error: "PHONE_NUMBER_INVALID" } : { session: "pending-session", phoneCodeHash: "hash-1" });
        case "signIn":
          if (input.code === "11111") return send(res, 200, { session: LIVE, user });
          if (input.code === "22222") return send(res, 200, { session: "pending-2fa-session", passwordNeeded: true });
          return send(res, 200, { error: "PHONE_CODE_INVALID" });
        case "password":
          return send(res, 200, input.password === "secret-pass" ? { session: LIVE, user } : { error: "PASSWORD_HASH_INVALID" });
        case "send": {
          if (input.session !== LIVE) return send(res, 200, { error: "AUTH_KEY_UNREGISTERED" });
          const outcomes = {
            "@flood_user": { error: "FLOOD_WAIT", seconds: 300 },
            "@private_user": { error: "USER_PRIVACY_RESTRICTED" },
            "@revoke_me": { error: "SESSION_REVOKED" },
            "@peer_flood": { error: "PEER_FLOOD" }
          };
          return send(res, 200, outcomes[input.target] ?? { ok: true });
        }
        case "logout":
          return send(res, 200, { ok: true });
        default:
          return send(res, 404, { error: "unknown" });
      }
    }
    // Telegram Bot API stand-in (homework reminders): chat "blocked" behaves like a user who blocked the bot.
    if (/^\/bot[^/]+\/sendMessage$/.test(url.pathname) && req.method === "POST") {
      const message = entry.body ?? {};
      if (String(message.chat_id) === "blocked") return send(res, 403, { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" });
      return send(res, 200, { ok: true, result: { message_id: log.length } });
    }
    // GitHub stand-in (Phase 3 learning materials): API under /github-api, raw files under /github-raw.
    if (url.pathname.startsWith("/github-api/") || url.pathname.startsWith("/github-raw/") || url.pathname === "/__github/bump") {
      return fakeGithub(url, req, res);
    }
    // Browser upload to a signed URL (Prompt 09 Knowledge Base): store the real bytes.
    let upload = /^\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (upload && req.method === "PUT") {
      objects.set(`${upload[1]}/${decodeURIComponent(upload[2])}`, raw);
      return send(res, 200, { Key: `${upload[1]}/${upload[2]}` });
    }
    // Server download with the service key.
    upload = /^\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (upload && req.method === "GET") {
      if (!authorized) return send(res, 401, { message: "invalid key" });
      const stored = objects.get(`${upload[1]}/${decodeURIComponent(upload[2])}`);
      if (!stored) return send(res, 404, { message: "not found" });
      res.writeHead(200, { "content-type": "application/octet-stream" });
      return res.end(stored);
    }

    // Signed upload URL
    let m = /^\/storage\/v1\/object\/upload\/sign\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (m && req.method === "POST") {
      if (!authorized) return send(res, 401, { message: "invalid key SECRET_PROVIDER_DETAIL" });
      return send(res, 200, { url: `/object/upload/sign/${m[1]}/${m[2]}?token=upload-token` });
    }
    // Signed read URL
    m = /^\/storage\/v1\/object\/sign\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (m && req.method === "POST") {
      if (!authorized) return send(res, 401, { message: "invalid key" });
      const { expiresIn } = safeJson(body) ?? {};
      return send(res, 200, { signedURL: `/object/sign/${m[1]}/${m[2]}?token=signed-${expiresIn}` });
    }
    if (m && req.method === "GET") {
      return send(res, 200, "file-bytes", { "content-type": "application/pdf" });
    }
    // Delete
    m = /^\/storage\/v1\/object\/([^/]+)$/.exec(url.pathname);
    if (m && req.method === "DELETE") {
      if (!authorized) return send(res, 401, { message: "invalid key" });
      return send(res, 200, []);
    }
    // Public object reads (should never be needed for private files)
    if (url.pathname.startsWith("/storage/v1/object/public/")) {
      return send(res, 200, "public-bytes", { "content-type": "application/octet-stream" });
    }
    return send(res, 404, { message: "not found" });
  });

  /*
   * Fake LLM server (port `ollamaPort`): Ollama /api/chat (NDJSON), Anthropic /v1/messages (SSE) and OpenAI
   * /v1/chat/completions (SSE). The last user message controls behaviour:
   *   FORCE_PROVIDER_FAILURE → HTTP 500 with an internal-looking error
   *   FORCE_STREAM_CUT       → two chunks, then the socket is destroyed
   *   SLOW_STREAM            → one chunk every 250 ms for 10 s (cancellation tests)
   *   FORCE_REFUSAL          → Anthropic refusal stop reason
   * Every request is logged with its full system prompt and messages (prompt-injection assertions).
   */
  const rateLimitedOnce = new Set();
  const ollama = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${ollamaPort}`);
    const body = safeJson(await readBody(req)) ?? {};
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const userMessages = messages.filter((message) => message.role === "user");
    // The last user message with TEXT (Anthropic sends tool results as user turns of tool_result blocks).
    const textOf = (message) =>
      typeof message?.content === "string"
        ? message.content
        : Array.isArray(message?.content)
          ? message.content.filter((block) => block?.type === "text").map((block) => block.text).join("")
          : "";
    const lastTextIndex = messages.map((message) => message.role === "user" && textOf(message) !== "").lastIndexOf(true);
    const last = lastTextIndex >= 0 ? textOf(messages[lastTextIndex]) : String(userMessages.at(-1)?.content ?? "");
    // Scripted tool use (Student Management tests): lines "TOOLCALL <name> <json>" in the user's message make the
    // fake model call those tools; once their results are in the transcript it answers with the results.
    const toolResults = messages.slice(lastTextIndex + 1).flatMap((message) => {
      if (message.role === "tool") return [String(message.content ?? "")];
      if (message.role === "user" && Array.isArray(message.content)) {
        return message.content.filter((block) => block?.type === "tool_result").map((block) => (typeof block.content === "string" ? block.content : JSON.stringify(block.content)));
      }
      return [];
    });
    const offeredTools = Array.isArray(body.tools) ? body.tools.map((tool) => tool.name ?? tool.function?.name) : [];
    const directives = [...last.matchAll(/^TOOLCALL (\w+) (\{.*\})\s*$/gm)].map((match, index) => ({ id: `toolu_fake_${index + 1}`, name: match[1], input: safeJson(match[2]) }));
    const wantsTools = directives.length > 0 && toolResults.length === 0;
    const system =
      typeof body.system === "string" ? body.system : String(messages.find((message) => message.role === "system")?.content ?? "");
    // Fake embedding endpoints (Prompt 09): Voyage/OpenAI-style /v1/embeddings and Ollama /api/embed.
    if (url.pathname === "/v1/embeddings" || url.pathname === "/api/embed") {
      const inputs = Array.isArray(body.input) ? body.input.map(String) : [String(body.input ?? "")];
      log.push({ method: req.method, path: `embed:${url.pathname}`, count: inputs.length, model: body.model, auth: req.headers.authorization ?? null });
      if (inputs.some((text) => text.includes("FAIL_EMBED_500"))) return send(res, 500, { error: "embedding backend exploded" });
      if (inputs.some((text) => text.includes("FAIL_EMBED_401"))) return send(res, 401, { error: "bad key" });
      const dims = Number(body.output_dimension ?? body.dimensions ?? 8);
      const vectorFor = (text) => Array.from({ length: dims }, (_, i) => ((text.length * (i + 3)) % 17) / 17 - 0.5 + (i === 0 ? 0.01 : 0));
      if (url.pathname === "/api/embed") return send(res, 200, { model: body.model, embeddings: inputs.map(vectorFor) });
      const wrongShape = inputs.some((text) => text.includes("WRONG_DIMENSIONS"));
      return send(res, 200, { data: inputs.map((text, index) => ({ index, embedding: wrongShape ? [1, 2, 3] : vectorFor(text) })), usage: { total_tokens: inputs.length * 5 } });
    }

    const kind = url.pathname === "/api/chat" ? "ollama" : url.pathname === "/v1/messages" ? "anthropic" : url.pathname === "/v1/chat/completions" ? "openai" : "unknown";
    log.push({ method: req.method, path: `${kind === "ollama" ? "ollama" : kind}:${url.pathname}`, question: last, system, messages, model: body.model, auth: req.headers.authorization ?? req.headers["x-api-key"] ?? null, body });

    const studyAnswer = studyFake(system, last);
    const answer = studyAnswer
      ? studyAnswer
      : toolResults.length
      ? `Tool results: ${toolResults.join(" | ").slice(0, 6000)}`
      : directives.length && !offeredTools.length
        ? "No tools were offered to me."
        : `Fake tutor answer to: ${last.slice(0, 80)}`;
    const pieces = [answer.slice(0, 12), answer.slice(12)];

    if (kind === "anthropic" && (req.headers["x-api-key"] === "bad-key" || req.headers.authorization === "Bearer bad-key")) {
      return send(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key SECRET_PROVIDER_DETAIL" } });
    }
    // FORCE_RATE_LIMIT_ONCE: the first such request gets 429 + retry-after 1; the retry succeeds.
    // FORCE_RATE_LIMIT_LONG: always 429 with a long wait (per-day limit).
    if (last.includes("FORCE_RATE_LIMIT_LONG")) {
      res.setHeader("retry-after", "600");
      return send(res, 429, { error: { message: "Rate limit reached for model `m` in organization `org_SECRET123` on tokens per day (TPD): Limit 200000, Used 199990, Requested 5000. Please try again in 10m." } });
    }
    if (last.includes("FORCE_RATE_LIMIT_ONCE") && !rateLimitedOnce.has(last)) {
      rateLimitedOnce.add(last);
      res.setHeader("retry-after", "1");
      return send(res, 429, { error: { message: "Rate limit reached on tokens per minute (TPM): Limit 8000, Used 7000, Requested 3000." } });
    }
    if (last.includes("FORCE_PROVIDER_FAILURE")) {
      return send(res, 500, { error: "model exploded at /internal/secret/path" });
    }

    const slow = last.includes("SLOW_STREAM");
    const cut = last.includes("FORCE_STREAM_CUT");
    const chunks = slow ? Array.from({ length: 40 }, (_, i) => `chunk${i} `) : pieces;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let closed = false;
    req.on("close", () => (closed = true));
    res.on("close", () => (closed = true));

    if (kind === "ollama" && wantsTools) {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(JSON.stringify({ model: body.model, message: { role: "assistant", content: "", tool_calls: directives.map((call) => ({ function: { name: call.name, arguments: call.input } })) }, done: false }) + "\n");
      res.end(JSON.stringify({ model: body.model, message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 40, eval_count: 5 }) + "\n");
      return;
    }

    if (kind === "anthropic" && wantsTools) {
      const event = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      event("message_start", {
        message: { id: "msg_fake_tools", type: "message", role: "assistant", content: [], model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }
      });
      directives.forEach((call, index) => {
        event("content_block_start", { index, content_block: { type: "tool_use", id: call.id, name: call.name, input: {} } });
        event("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
        event("content_block_stop", { index });
      });
      event("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 12 } });
      event("message_stop", {});
      return res.end();
    }

    if (kind === "ollama") {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      for (const [index, chunk] of chunks.entries()) {
        if (closed) return;
        res.write(JSON.stringify({ model: body.model, message: { role: "assistant", content: chunk }, done: false }) + "\n");
        if (cut && index === 1) return void setTimeout(() => res.socket.destroy(), 80); // let the chunks flush first
        if (slow) await wait(250);
      }
      res.end(JSON.stringify({ model: body.model, message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 42, eval_count: 7 }) + "\n");
      return;
    }

    if (kind === "anthropic") {
      const event = (name, data) => res.write(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      event("message_start", {
        message: { id: "msg_fake", type: "message", role: "assistant", content: [], model: body.model, stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }
      });
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      for (const [index, chunk] of chunks.entries()) {
        if (closed) return;
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text: chunk } });
        if (cut && index === 1) return void setTimeout(() => res.socket.destroy(), 80); // let the chunks flush first
        if (slow) await wait(250);
      }
      event("content_block_stop", { index: 0 });
      const refused = last.includes("FORCE_REFUSAL");
      event("message_delta", { delta: { stop_reason: refused ? "refusal" : "end_turn", stop_sequence: null, ...(refused ? { stop_details: { type: "refusal", category: "cyber", explanation: "fake" } } : {}) }, usage: { output_tokens: 30 } });
      event("message_stop", {});
      return res.end();
    }

    if (kind === "openai") {
      if (!String(req.headers.authorization ?? "").startsWith("Bearer ")) return send(res, 401, { error: { message: "no key" } });
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const [index, chunk] of chunks.entries()) {
        res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] })}\n\n`);
        if (cut && index === 1) return void setTimeout(() => res.socket.destroy(), 80); // let the chunks flush first
      }
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ model: body.model, choices: [], usage: { prompt_tokens: 55, completion_tokens: 9 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      return res.end();
    }

    return send(res, 404, { error: "not found" });
  });

  objects.clear();
  return Promise.all([
    new Promise((resolve) => storage.listen(storagePort, "127.0.0.1", resolve)),
    new Promise((resolve) => ollama.listen(ollamaPort, "127.0.0.1", resolve))
  ]).then(() => ({
    close: () => Promise.all([new Promise((r) => storage.close(r)), new Promise((r) => ollama.close(r))])
  }));
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Study room (docs/ERA_STUDY_ROOM.md): the fake model returns valid JSON for the generation and grading prompts.
 * The chapter echoes SOURCE_MARK_* words from the teacher's material, so tests can see the material was used.
 */
function studyFake(system, last) {
  const choice = (prompt, correct = 1) => ({ prompt, options: ["A variant", "B variant", "C variant", "D variant"], correct, explanation: `Because of ${prompt}` });
  if (system.includes("writing a study guide")) {
    if (last.includes("Write the study guide as JSON")) {
      const mark = (last.match(/SOURCE_MARK_\w+/) ?? ["NO_SOURCE"])[0];
      return JSON.stringify({
        title: "Ma'lumotlarni tayyorlash",
        briefing: `Bu dars ma'lumotlarni tozalash haqida. ${mark}`,
        outcomes: ["Yetishmayotgan qiymatlar", "Normalizatsiya"],
        keyPoints: ["Tozalash muhim", "Masshtablash"],
        keyTerms: [{ term: "Normalizatsiya", definition: "Qiymatlarni 0 va 1 oralig'iga keltirish" }],
        sections: [
          { title: "Yetishmayotgan qiymatlar", body: `Yetishmayotgan qiymatlarni o'rtacha bilan to'ldirish mumkin. ${mark}` },
          { title: "Normalizatsiya", body: "Normalizatsiya \\( x' = (x - min)/(max - min) \\) formulasi bilan qilinadi." },
          { title: "Kategorik belgilar", body: "One-hot encoding kategoriyalarni ustunlarga aylantiradi." }
        ]
      });
    }
    if (last.includes("Write practice questions")) {
      const many = (level, count) => Array.from({ length: count }, (_, index) => choice(`${level} savol ${index + 1}`, index % 4));
      return JSON.stringify({
        checkpoints: [1, 2, 3].map((section) => ({ section, questions: [choice(`Tekshiruv ${section}.1`, 0), choice(`Tekshiruv ${section}.2`, 2)] })),
        easy: many("Oson", 5),
        medium: many("O'rta", 5),
        advanced: Array.from({ length: 5 }, (_, index) => ({ prompt: `Intervyu savoli ${index + 1}: nega masshtablash kerak?`, modelAnswer: "Masofaga asoslangan modellar uchun.", explanation: "Masshtab" }))
      });
    }
    if (last.includes("Translate this Uzbek study guide")) {
      const json = JSON.parse(last.slice(last.indexOf("{")));
      json.title = `EN ${json.title}`;
      json.sections = json.sections.map((section) => ({ ...section, title: `EN ${section.title}` }));
      // A "translation" that tries to change the right answers: the server must keep the reviewed ones.
      json.questions = json.questions.map((question) => ({ ...question, prompt: `EN ${question.prompt}`, correct: question.correct === null ? null : 3 }));
      return JSON.stringify(json);
    }
  }
  if (system.includes("grading a student's written answer")) {
    return last.includes("answer to the follow-up question")
      ? JSON.stringify({ score: 80, feedback: "Yaxshi qo'shimcha javob.", followUp: "" })
      : JSON.stringify({ score: 65, feedback: "Qisman to'g'ri.", followUp: "k-NN uchun masshtab nega muhim?" });
  }
  return null;
}

// Claude用 道具箱 (Cloudflare Worker版 MCPサーバー)
// 道具: ask_other_ai (Kilo Gateway無料モデル), web_search, hyperframes_video_plan
// 認証: Authorization: Bearer <TOOLBOX_TOKEN> (Workerのシークレット)
const TOOLS = [
  {
    name: "ask_other_ai",
    description: "Ask another AI model a question and get its answer. Use for a second opinion, draft, or checking your own answer. Do not send personal or sensitive information.",
    inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  {
    name: "web_search",
    description: "Search the web for a topic and get a short summary with related topics. Use to fact-check trivia, check dates, and find trending topics before writing a script. Do not send personal or sensitive information.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "hyperframes_video_plan",
    description: "Make a HyperFrames-style vertical 9:16 short-video plan from a script. Returns scene-by-scene HTML/CSS layout (title band on top, big yellow subtitles with black border at 2/3 height, Ken Burns zoom, bright BGM) that Muse renders with ffmpeg and VOICEVOX. Use for trivia Shorts video production.",
    inputSchema: { type: "object", properties: { title: { type: "string" }, script: { type: "string" } }, required: ["title", "script"] },
  },
];

async function askOtherAi(question) {
  const models = [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "openrouter/free",
  ];
  let lastError = "";
  for (const model of models) {
    try {
      const res = await fetch("https://api.kilo.ai/api/gateway/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: question }],
          max_tokens: 2000,
        }),
      });
      if (!res.ok) { lastError = `HTTP ${res.status}`; continue; }
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content;
      if (text) return text;
      lastError = "empty answer";
    } catch (e) { lastError = String(e); }
  }
  return `error: other AI unavailable (${lastError})`;
}

function hyperframesPlan(title, script) {
  const scenes = String(script).split(/\n+/).filter(Boolean).slice(0, 6);
  const lines = scenes.map((s, i) => `Scene ${i + 1} (${i % 2 ? "zoom out" : "zoom in"}): ${s.slice(0, 120)}`).join("\n");
  return `HyperFrames video plan (9:16, 1080x1920)\nTitle: ${title}\nLayout: 280px black title band on top (white title, yellow accent), image 1080x1640 below, big yellow subtitles with black border at y=1180-1250 (2 lines max, 80pt), VOICEVOX:青山龍星 fast narration, bright BGM at low volume, loudnorm -14 LUFS.\n${lines}\nRender: Muse assembles with ffmpeg (Ken Burns crop zoom + fade), one segment per scene.`;
}

async function webSearch(query) {
  try {
    const res = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`);
    if (!res.ok) return `error: search unavailable (HTTP ${res.status})`;
    const data = await res.json();
    const parts = [];
    if (data.AbstractText) parts.push(data.AbstractText);
    if (data.AbstractURL) parts.push(`Source: ${data.AbstractURL}`);
    const topics = (data.RelatedTopics || []).slice(0, 5).map(t => t.Text).filter(Boolean);
    if (topics.length) parts.push("Related:\n- " + topics.join("\n- "));
    return parts.join("\n") || "No summary found. Try a different query.";
  } catch (e) { return `error: search unavailable (${e})`; }
}

async function callTool(name, args) {
  if (name === "hyperframes_video_plan") {
    return hyperframesPlan(String(args?.title ?? ""), String(args?.script ?? ""));
  }
  if (name === "web_search") {
    const q = String(args?.query ?? "").slice(0, 500);
    if (!q) return "query is empty";
    return (await webSearch(q)).slice(0, 8000);
  }
  if (name === "ask_other_ai") {
    const q = String(args?.question ?? "").slice(0, 4000);
    if (!q) return "question is empty";
    return (await askOtherAi(q)).slice(0, 8000);
  }
  return `unknown tool: ${name}`;
}

export default {
  async fetch(request, env) {
    if (request.method === "GET") return new Response("claude-toolbox ok");
    if (request.method !== "POST") return new Response("method not allowed", { status: 405 });
    if (request.headers.get("Authorization") !== `Bearer ${env.TOOLBOX_TOKEN}`) {
      return new Response("unauthorized", { status: 401 });
    }
    let req;
    try { req = await request.json(); } catch { return new Response("bad json", { status: 400 }); }
    const { method, id } = req;
    if (method?.startsWith("notifications/")) return new Response(null, { status: 202 });
    let result;
    if (method === "initialize") {
      result = {
        protocolVersion: req.params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "claude-toolbox", version: "1.0" },
      };
    } else if (method === "tools/list") {
      result = { tools: TOOLS };
    } else if (method === "tools/call") {
      try {
        const text = await callTool(req.params?.name ?? "", req.params?.arguments ?? {});
        result = { content: [{ type: "text", text }] };
      } catch (e) {
        result = { content: [{ type: "text", text: `error: ${e}` }], isError: true };
      }
    } else if (method === "ping") {
      result = {};
    } else {
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
    }
    return Response.json({ jsonrpc: "2.0", id, result });
  },
};

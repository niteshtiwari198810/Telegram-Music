import { createClient } from "@supabase/supabase-js";

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_KEY: string;
  TG_BOT_TOKEN: string;
  TG_WEBHOOK_SECRET?: string;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
};

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);

    // 1. TELEGRAM WEBHOOK: Save new messages & music to Supabase
    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (env.TG_WEBHOOK_SECRET && secret !== env.TG_WEBHOOK_SECRET) {
        return new Response("Unauthorized", { status: 401 });
      }

      const update = (await request.json()) as any;
      const msg = update.channel_post || update.message;
      if (!msg) return new Response("OK");

      const audio =
        msg.audio ||
        msg.voice ||
        (msg.document?.mime_type?.startsWith("audio/") ? msg.document : null);

      if (audio) {
        await supabase.from("media_items").upsert(
          {
            message_id: msg.message_id,
            type: "audio",
            title: audio.title || audio.file_name || "Untitled Track",
            artist: audio.performer || "Unknown Artist",
            caption: msg.caption || "",
            file_id: audio.file_id,
            mime_type: audio.mime_type || "audio/mpeg",
            duration: audio.duration || 0,
          },
          { onConflict: "message_id" }
        );
      } else if (msg.text) {
        await supabase.from("media_items").upsert(
          {
            message_id: msg.message_id,
            type: "message",
            caption: msg.text,
          },
          { onConflict: "message_id" }
        );
      }

      return new Response("OK");
    }

    // 2. API ENDPOINT: Fetch all messages & tracks for GitHub Pages
    if (url.pathname === "/api/items" && request.method === "GET") {
      const { data, error } = await supabase
        .from("media_items")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);

      if (error) {
        return new Response(JSON.stringify({ error: error.message }), {
          status: 500,
          headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify(data), {
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    // 3. AUDIO STREAM PROXY: Stream directly from Telegram without leaking Bot Token
    if (url.pathname.startsWith("/stream/")) {
      const fileId = decodeURIComponent(url.pathname.replace("/stream/", ""));
      if (!fileId) return new Response("Missing file_id", { status: 400 });

      const tgRes = await fetch(
        `https://api.telegram.org/bot${env.TG_BOT_TOKEN}/getFile?file_id=${fileId}`
      );
      const tgData = (await tgRes.json()) as {
        ok: boolean;
        result?: { file_path?: string };
      };

      if (!tgData.ok || !tgData.result?.file_path) {
        return new Response("File not found or exceeds 20MB limit", { status: 404 });
      }

      const fileUrl = `https://api.telegram.org/file/bot${env.TG_BOT_TOKEN}/${tgData.result.file_path}`;
      const rangeHeader = request.headers.get("Range");

      const fileRes = await fetch(fileUrl, {
        headers: rangeHeader ? { Range: rangeHeader } : {},
      });

      const headers = new Headers(CORS_HEADERS);
      const rawType = fileRes.headers.get("Content-Type");
      headers.set(
        "Content-Type",
        rawType && rawType !== "application/octet-stream" ? rawType : "audio/mpeg"
      );
      headers.set("Accept-Ranges", "bytes");
      if (fileRes.headers.has("Content-Length")) {
        headers.set("Content-Length", fileRes.headers.get("Content-Length")!);
      }
      if (fileRes.headers.has("Content-Range")) {
        headers.set("Content-Range", fileRes.headers.get("Content-Range")!);
      }

      return new Response(fileRes.body, {
        status: fileRes.status,
        headers,
      });
    }

    return new Response("Not Found", { status: 404 });
  },

  // 4. CRON HANDLER: Keeps free Supabase project awake
  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);
    await supabase.from("media_items").select("id").limit(1);
  },
} satisfies ExportedHandler<Env>;




// /**
//  * Welcome to Cloudflare Workers! This is your first worker.
//  *
//  * - Run `npm run dev` in your terminal to start a development server
//  * - Open a browser tab at http://localhost:8787/ to see your worker in action
//  * - Run `npm run deploy` to publish your worker
//  *
//  * Bind resources to your worker in `wrangler.jsonc`. After adding bindings, a type definition for the
//  * `Env` object can be regenerated with `npm run cf-typegen`.
//  *
//  * Learn more at https://developers.cloudflare.com/workers/
//  */

// export default {
// 	async fetch(request, env, ctx): Promise<Response> {
// 		return new Response("Hello World!");
// 	},
// } satisfies ExportedHandler<Env>;

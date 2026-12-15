import { createClient } from "@supabase/supabase-js";

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_KEY: string;
  TG_BOT_TOKEN: string;
  TG_WEBHOOK_SECRET?: string;
}

interface MediaItemRow {
  message_id: number;
  type: "audio" | "video" | "message";
  category: string;
  title: string | null;
  artist: string | null;
  caption: string;
  file_id: string | null;
  mime_type: string | null;
  duration: number | null;
  file_size: number | null;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges",
};

const AUDIO_EXT_REGEX = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|alac|aiff|aif|wma|amr|m4r|mid|midi)$/i;
const VIDEO_EXT_REGEX = /\.(mp4|mkv|webm|mov|avi|m4v|3gp|flv|wmv)$/i;

function cleanText(str?: string | null): string {
  return (str || "").replace(/^\uFEFF/, "").trim();
}

function extractHashtagCategory(text: string): string | null {
  const match = text.match(/#([a-zA-Z0-9_-]{2,30})/);
  if (!match) return null;
  return match[1]
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function detectCategory(
  mediaType: "audio" | "video" | "message",
  rawText: string,
  isVoice = false,
  isVideoNote = false
): string {
  const tagCategory = extractHashtagCategory(rawText);
  if (tagCategory) return tagCategory;

  const text = rawText.toLowerCase();

  if (mediaType === "audio") {
    if (isVoice) return "Voice Notes";
    if (/\b(bhojpuri|folk|desi|bollywood|hindi|punjabi|bhajan|ghazal)\b/.test(text)) {
      return "Regional & Desi";
    }
    if (/\b(lofi|lo-fi|chill|ambient|study|sleep|rain|piano|instrumental|meditation)\b/.test(text)) {
      return "Chill & Lo-Fi";
    }
    if (/\b(rock|metal|guitar|punk|edm|remix|dj|bass|phonk|trap|workout|gym)\b/.test(text)) {
      return "High Energy & Rock";
    }
    if (/\b(podcast|episode|interview|audiobook|lecture|talk|speech)\b/.test(text)) {
      return "Podcasts & Talks";
    }
    return "Music";
  }

  if (mediaType === "video") {
    if (isVideoNote) return "Video Notes";
    if (/\b(tutorial|course|coding|dsa|lecture|class|guide|howto|devops|aws)\b/.test(text)) {
      return "Tutorials & Study";
    }
    if (/\b(music|song|mv|official video|live|concert|remix|audio)\b/.test(text)) {
      return "Music Videos";
    }
    if (/\b(clip|reel|short|meme|funny|status|edit)\b/.test(text)) {
      return "Clips & Reels";
    }
    return "Videos";
  }

  if (/https?:\/\/\S+/i.test(text)) return "Links & Bookmarks";
  if (/\b(todo|task|reminder|buy|call|pending)\b/.test(text)) return "Tasks";
  if (/\b(code|api|sql|docker|aws|git|bug|deploy|worker|supabase)\b/.test(text)) return "Tech Notes";
  return "Notes";
}

function parseMediaMessage(msg: any): MediaItemRow | null {
  const caption = cleanText(msg.caption);
  const docName = cleanText(msg.document?.file_name);
  const docMime = (msg.document?.mime_type || "").toLowerCase();

  const isDocAudio =
    msg.document && (docMime.startsWith("audio/") || AUDIO_EXT_REGEX.test(docName));
  const audioObj = msg.audio || msg.voice || (isDocAudio ? msg.document : null);

  if (audioObj) {
    const isVoice = Boolean(msg.voice);
    const title =
      cleanText(audioObj.title) ||
      cleanText(audioObj.file_name) ||
      (isVoice ? `Voice Note #${msg.message_id}` : "Untitled Track");
    const artist = cleanText(audioObj.performer) || (isVoice ? "Voice Recording" : "Unknown Artist");
    const searchable = `${title} ${artist} ${caption}`;

    return {
      message_id: msg.message_id,
      type: "audio",
      category: detectCategory("audio", searchable, isVoice, false),
      title,
      artist,
      caption,
      file_id: audioObj.file_id,
      mime_type: audioObj.mime_type || (isVoice ? "audio/ogg" : "audio/mpeg"),
      duration: audioObj.duration || 0,
      file_size: audioObj.file_size || null,
    };
  }

  const isDocVideo =
    msg.document && (docMime.startsWith("video/") || VIDEO_EXT_REGEX.test(docName));
  const videoObj = msg.video || msg.video_note || (isDocVideo ? msg.document : null);

  if (videoObj) {
    const isVideoNote = Boolean(msg.video_note);
    const title =
      cleanText(videoObj.file_name) ||
      (caption ? caption.slice(0, 60) : isVideoNote ? `Video Note #${msg.message_id}` : `Video #${msg.message_id}`);
    const searchable = `${title} ${caption}`;

    return {
      message_id: msg.message_id,
      type: "video",
      category: detectCategory("video", searchable, false, isVideoNote),
      title,
      artist: isVideoNote ? "Video Note" : "Video",
      caption,
      file_id: videoObj.file_id,
      mime_type: videoObj.mime_type || "video/mp4",
      duration: videoObj.duration || 0,
      file_size: videoObj.file_size || null,
    };
  }

  const text = cleanText(msg.text);
  if (text && !text.startsWith("/")) {
    return {
      message_id: msg.message_id,
      type: "message",
      category: detectCategory("message", text),
      title: null,
      artist: null,
      caption: text,
      file_id: null,
      mime_type: null,
      duration: null,
      file_size: null,
    };
  }

  return null;
}

function resolveMimeType(filePath: string, telegramHeader: string | null): string {
  if (telegramHeader && telegramHeader !== "application/octet-stream") {
    return telegramHeader;
  }
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  const map: Record<string, string> = {
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    aac: "audio/aac",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    opus: "audio/ogg",
    wav: "audio/wav",
    flac: "audio/flac",
    webm: "video/webm",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
  };
  return map[ext] || "application/octet-stream";
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);

    // 1. TELEGRAM WEBHOOK
    if (url.pathname === "/webhook" && request.method === "POST") {
      const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
      if (env.TG_WEBHOOK_SECRET && secret !== env.TG_WEBHOOK_SECRET) {
        return new Response("Unauthorized", { status: 401 });
      }

      const update = (await request.json()) as any;
      const msg = update.channel_post || update.message;
      if (!msg) return new Response("OK");

      const parsed = parseMediaMessage(msg);
      if (parsed) {
        const { error } = await supabase
          .from("media_items")
          .upsert(parsed, { onConflict: "message_id" });

        if (error) {
          return new Response(error.message, { status: 500 });
        }
      }

      return new Response("OK");
    }

    // 2. API ENDPOINT: Fetch indexed items
    if (url.pathname === "/api/items" && request.method === "GET") {
      const { data, error } = await supabase
        .from("media_items")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(1000);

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

    // 3. MEDIA STREAM PROXY (<= 20 MB Telegram Bot API limit)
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
        return new Response("File not found or exceeds 20MB Bot API limit", {
          status: 404,
          headers: CORS_HEADERS,
        });
      }

      const fileUrl = `https://api.telegram.org/file/bot${env.TG_BOT_TOKEN}/${tgData.result.file_path}`;
      const rangeHeader = request.headers.get("Range");

      const fileRes = await fetch(fileUrl, {
        headers: rangeHeader ? { Range: rangeHeader } : {},
      });

      const headers = new Headers(CORS_HEADERS);
      headers.set(
        "Content-Type",
        resolveMimeType(tgData.result.file_path, fileRes.headers.get("Content-Type"))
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

    // 4. CHANNEL HISTORY BACKFILL
    if (url.pathname === "/api/backfill" && request.method === "POST") {
      const secret = url.searchParams.get("secret");
      if (env.TG_WEBHOOK_SECRET && secret !== env.TG_WEBHOOK_SECRET) {
        return new Response("Unauthorized", { status: 401 });
      }

      const channelId = url.searchParams.get("channel_id");
      const adminChatId = url.searchParams.get("admin_chat_id");
      const fromId = Number(url.searchParams.get("from") || "1");
      const requestedTo = Number(url.searchParams.get("to") || String(fromId + 19));
      const toId = Math.min(requestedTo, fromId + 19);

      if (!channelId || !adminChatId) {
        return new Response("Missing channel_id or admin_chat_id", { status: 400 });
      }

      const rows: MediaItemRow[] = [];

      for (let msgId = fromId; msgId <= toId; msgId++) {
        const fwdRes = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/forwardMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: adminChatId,
            from_chat_id: channelId,
            message_id: msgId,
            disable_notification: true,
          }),
        });

        const fwdData = (await fwdRes.json()) as { ok: boolean; result?: any };
        if (fwdData.ok && fwdData.result) {
          await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/deleteMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: adminChatId,
              message_id: fwdData.result.message_id,
            }),
          });

          const parsed = parseMediaMessage({ ...fwdData.result, message_id: msgId });
          if (parsed) rows.push(parsed);
        }
      }

      if (rows.length > 0) {
        const { error } = await supabase
          .from("media_items")
          .upsert(rows, { onConflict: "message_id" });

        if (error) {
          return new Response(JSON.stringify({ error: error.message }), {
            status: 500,
            headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
          });
        }
      }

      return new Response(
        JSON.stringify({
          ok: true,
          scanned: `${fromId}..${toId}`,
          indexed: rows.length,
          next_from: toId + 1,
        }),
        { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
      );
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);
    await supabase.from("media_items").select("id").limit(1);
  },
} satisfies ExportedHandler<Env>;

// import { createClient } from "@supabase/supabase-js";

// export interface Env {
//   SUPABASE_URL: string;
//   SUPABASE_SERVICE_KEY: string;
//   TG_BOT_TOKEN: string;
//   TG_WEBHOOK_SECRET?: string;
// }

// interface MediaItemRow {
//   message_id: number;
//   type: "audio" | "video" | "message";
//   category: string;
//   title: string | null;
//   artist: string | null;
//   caption: string;
//   file_id: string | null;
//   mime_type: string | null;
//   duration: number | null;
// }

// const CORS_HEADERS: Record<string, string> = {
//   "Access-Control-Allow-Origin": "*",
//   "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
//   "Access-Control-Allow-Headers": "Content-Type, Range",
// };

// const AUDIO_EXT_REGEX = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|alac|aiff|aif|wma|amr|m4r|mid|midi)$/i;
// const VIDEO_EXT_REGEX = /\.(mp4|mkv|webm|mov|avi|m4v|3gp|flv|wmv)$/i;

// function cleanText(str?: string | null): string {
//   return (str || "").replace(/^\uFEFF/, "").trim();
// }

// function extractHashtagCategory(text: string): string | null {
//   const match = text.match(/#([a-zA-Z0-9_-]{2,30})/);
//   if (!match) return null;
//   return match[1]
//     .replace(/[_-]+/g, " ")
//     .replace(/\b\w/g, (c) => c.toUpperCase());
// }

// function detectCategory(
//   mediaType: "audio" | "video" | "message",
//   rawText: string,
//   isVoice = false,
//   isVideoNote = false
// ): string {
//   const tagCategory = extractHashtagCategory(rawText);
//   if (tagCategory) return tagCategory;

//   const text = rawText.toLowerCase();

//   if (mediaType === "audio") {
//     if (isVoice) return "Voice Notes";
//     if (/\b(bhojpuri|folk|desi|bollywood|hindi|punjabi|bhajan|ghazal)\b/.test(text)) {
//       return "Regional & Desi";
//     }
//     if (/\b(lofi|lo-fi|chill|ambient|study|sleep|rain|piano|instrumental|meditation)\b/.test(text)) {
//       return "Chill & Lo-Fi";
//     }
//     if (/\b(rock|metal|guitar|punk|edm|remix|dj|bass|phonk|trap|workout|gym)\b/.test(text)) {
//       return "High Energy & Rock";
//     }
//     if (/\b(podcast|episode|interview|audiobook|lecture|talk|speech)\b/.test(text)) {
//       return "Podcasts & Talks";
//     }
//     return "Music";
//   }

//   if (mediaType === "video") {
//     if (isVideoNote) return "Video Notes";
//     if (/\b(tutorial|course|coding|dsa|lecture|class|guide|howto|devops|aws)\b/.test(text)) {
//       return "Tutorials & Study";
//     }
//     if (/\b(music|song|mv|official video|live|concert|remix|audio)\b/.test(text)) {
//       return "Music Videos";
//     }
//     if (/\b(clip|reel|short|meme|funny|status|edit)\b/.test(text)) {
//       return "Clips & Reels";
//     }
//     return "Videos";
//   }

//   if (/https?:\/\/\S+/i.test(text)) return "Links & Bookmarks";
//   if (/\b(todo|task|reminder|buy|call|pending)\b/.test(text)) return "Tasks";
//   if (/\b(code|api|sql|docker|aws|git|bug|deploy|worker|supabase)\b/.test(text)) return "Tech Notes";
//   return "Notes";
// }

// function parseMediaMessage(msg: any): MediaItemRow | null {
//   const caption = cleanText(msg.caption);
//   const docName = cleanText(msg.document?.file_name);
//   const docMime = (msg.document?.mime_type || "").toLowerCase();

//   // 1. Audio (standard audio, voice notes, or audio sent as document)
//   const isDocAudio =
//     msg.document && (docMime.startsWith("audio/") || AUDIO_EXT_REGEX.test(docName));
//   const audioObj = msg.audio || msg.voice || (isDocAudio ? msg.document : null);

//   if (audioObj) {
//     const isVoice = Boolean(msg.voice);
//     const title =
//       cleanText(audioObj.title) ||
//       cleanText(audioObj.file_name) ||
//       (isVoice ? `Voice Note #${msg.message_id}` : "Untitled Track");
//     const artist = cleanText(audioObj.performer) || (isVoice ? "Voice Recording" : "Unknown Artist");
//     const searchable = `${title} ${artist} ${caption}`;

//     return {
//       message_id: msg.message_id,
//       type: "audio",
//       category: detectCategory("audio", searchable, isVoice, false),
//       title,
//       artist,
//       caption,
//       file_id: audioObj.file_id,
//       mime_type: audioObj.mime_type || (isVoice ? "audio/ogg" : "audio/mpeg"),
//       duration: audioObj.duration || 0,
//     };
//   }

//   // 2. Video (standard video, round video notes, or video sent as document)
//   const isDocVideo =
//     msg.document && (docMime.startsWith("video/") || VIDEO_EXT_REGEX.test(docName));
//   const videoObj = msg.video || msg.video_note || (isDocVideo ? msg.document : null);

//   if (videoObj) {
//     const isVideoNote = Boolean(msg.video_note);
//     const title =
//       cleanText(videoObj.file_name) ||
//       (caption ? caption.slice(0, 60) : isVideoNote ? `Video Note #${msg.message_id}` : `Video #${msg.message_id}`);
//     const searchable = `${title} ${caption}`;

//     return {
//       message_id: msg.message_id,
//       type: "video",
//       category: detectCategory("video", searchable, false, isVideoNote),
//       title,
//       artist: isVideoNote ? "Video Note" : "Video",
//       caption,
//       file_id: videoObj.file_id,
//       mime_type: videoObj.mime_type || "video/mp4",
//       duration: videoObj.duration || 0,
//     };
//   }

//   // 3. Text Messages
//   const text = cleanText(msg.text);
//   if (text && !text.startsWith("/")) {
//     return {
//       message_id: msg.message_id,
//       type: "message",
//       category: detectCategory("message", text),
//       title: null,
//       artist: null,
//       caption: text,
//       file_id: null,
//       mime_type: null,
//       duration: null,
//     };
//   }

//   return null;
// }

// function resolveMimeType(filePath: string, telegramHeader: string | null): string {
//   if (telegramHeader && telegramHeader !== "application/octet-stream") {
//     return telegramHeader;
//   }
//   const ext = filePath.split(".").pop()?.toLowerCase() || "";
//   const map: Record<string, string> = {
//     mp3: "audio/mpeg",
//     m4a: "audio/mp4",
//     aac: "audio/aac",
//     ogg: "audio/ogg",
//     oga: "audio/ogg",
//     opus: "audio/ogg",
//     wav: "audio/wav",
//     flac: "audio/flac",
//     webm: "video/webm",
//     mp4: "video/mp4",
//     m4v: "video/mp4",
//     mov: "video/quicktime",
//     mkv: "video/x-matroska",
//     avi: "video/x-msvideo",
//   };
//   return map[ext] || "application/octet-stream";
// }

// export default {
//   async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
//     if (request.method === "OPTIONS") {
//       return new Response(null, { headers: CORS_HEADERS });
//     }

//     const url = new URL(request.url);
//     const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);

//     // 1. TELEGRAM WEBHOOK: Save new audio, video & text messages to Supabase
//     if (url.pathname === "/webhook" && request.method === "POST") {
//       const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
//       if (env.TG_WEBHOOK_SECRET && secret !== env.TG_WEBHOOK_SECRET) {
//         return new Response("Unauthorized", { status: 401 });
//       }

//       const update = (await request.json()) as any;
//       const msg = update.channel_post || update.message;
//       if (!msg) return new Response("OK");

//       const parsed = parseMediaMessage(msg);
//       if (parsed) {
//         const { error } = await supabase
//           .from("media_items")
//           .upsert(parsed, { onConflict: "message_id" });

//         if (error) {
//           console.error("Supabase upsert error:", error.message);
//           return new Response(error.message, { status: 500 });
//         }
//       }

//       return new Response("OK");
//     }

//     // 2. API ENDPOINT: Fetch all items for GitHub Pages
//     if (url.pathname === "/api/items" && request.method === "GET") {
//       const { data, error } = await supabase
//         .from("media_items")
//         .select("*")
//         .order("created_at", { ascending: false })
//         .limit(200);

//       if (error) {
//         return new Response(JSON.stringify({ error: error.message }), {
//           status: 500,
//           headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
//         });
//       }

//       return new Response(JSON.stringify(data), {
//         headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
//       });
//     }

//     // 3. MEDIA STREAM PROXY: Stream audio & video with HTTP Range seeking support
//     if (url.pathname.startsWith("/stream/")) {
//       const fileId = decodeURIComponent(url.pathname.replace("/stream/", ""));
//       if (!fileId) return new Response("Missing file_id", { status: 400 });

//       const tgRes = await fetch(
//         `https://api.telegram.org/bot${env.TG_BOT_TOKEN}/getFile?file_id=${fileId}`
//       );
//       const tgData = (await tgRes.json()) as {
//         ok: boolean;
//         result?: { file_path?: string };
//       };

//       if (!tgData.ok || !tgData.result?.file_path) {
//         return new Response("File not found or exceeds Telegram Bot API 20MB limit", {
//           status: 404,
//           headers: CORS_HEADERS,
//         });
//       }

//       const fileUrl = `https://api.telegram.org/file/bot${env.TG_BOT_TOKEN}/${tgData.result.file_path}`;
//       const rangeHeader = request.headers.get("Range");

//       const fileRes = await fetch(fileUrl, {
//         headers: rangeHeader ? { Range: rangeHeader } : {},
//       });

//       const headers = new Headers(CORS_HEADERS);
//       headers.set(
//         "Content-Type",
//         resolveMimeType(tgData.result.file_path, fileRes.headers.get("Content-Type"))
//       );
//       headers.set("Accept-Ranges", "bytes");

//       if (fileRes.headers.has("Content-Length")) {
//         headers.set("Content-Length", fileRes.headers.get("Content-Length")!);
//       }
//       if (fileRes.headers.has("Content-Range")) {
//         headers.set("Content-Range", fileRes.headers.get("Content-Range")!);
//       }

//       return new Response(fileRes.body, {
//         status: fileRes.status,
//         headers,
//       });
//     }
// // 5. CHANNEL HISTORY BACKFILL: Index old channel posts by message_id range (max 20 per call)
//     if (url.pathname === "/api/backfill" && request.method === "POST") {
//       const secret = url.searchParams.get("secret");
//       if (env.TG_WEBHOOK_SECRET && secret !== env.TG_WEBHOOK_SECRET) {
//         return new Response("Unauthorized", { status: 401 });
//       }

//       const channelId = url.searchParams.get("channel_id"); // e.g., -1001234567890
//       const adminChatId = url.searchParams.get("admin_chat_id"); // Your personal numeric Telegram ID
//       const fromId = Number(url.searchParams.get("from") || "1");
//       const requestedTo = Number(url.searchParams.get("to") || String(fromId + 19));
//       // Cap at 20 messages per call to stay safely under Cloudflare's 50-subrequest free limit
//       const toId = Math.min(requestedTo, fromId + 19);

//       if (!channelId || !adminChatId) {
//         return new Response("Missing channel_id or admin_chat_id", { status: 400 });
//       }

//       const rows: MediaItemRow[] = [];

//       for (let msgId = fromId; msgId <= toId; msgId++) {
//         const fwdRes = await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/forwardMessage`, {
//           method: "POST",
//           headers: { "Content-Type": "application/json" },
//           body: JSON.stringify({
//             chat_id: adminChatId,
//             from_chat_id: channelId,
//             message_id: msgId,
//             disable_notification: true,
//           }),
//         });

//         const fwdData = (await fwdRes.json()) as { ok: boolean; result?: any };
//         if (fwdData.ok && fwdData.result) {
//           // Immediately delete the temporary forwarded copy so your chat stays clean
//           await fetch(`https://api.telegram.org/bot${env.TG_BOT_TOKEN}/deleteMessage`, {
//             method: "POST",
//             headers: { "Content-Type": "application/json" },
//             body: JSON.stringify({
//               chat_id: adminChatId,
//               message_id: fwdData.result.message_id,
//             }),
//           });

//           // Preserve the original channel message_id
//           const parsed = parseMediaMessage({ ...fwdData.result, message_id: msgId });
//           if (parsed) rows.push(parsed);
//         }
//       }

//       if (rows.length > 0) {
//         const { error } = await supabase
//           .from("media_items")
//           .upsert(rows, { onConflict: "message_id" });

//         if (error) {
//           return new Response(JSON.stringify({ error: error.message }), {
//             status: 500,
//             headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
//           });
//         }
//       }

//       return new Response(
//         JSON.stringify({
//           ok: true,
//           scanned: `${fromId}..${toId}`,
//           indexed: rows.length,
//           next_from: toId + 1,
//         }),
//         { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } }
//       );
//     }
//     return new Response("Not Found", { status: 404 });
//   },

//   // 4. CRON HANDLER: Keeps free Supabase project awake
//   async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
//     const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_KEY);
//     await supabase.from("media_items").select("id").limit(1);
//   },
// } satisfies ExportedHandler<Env>;
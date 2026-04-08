interface Env {
  AI: Ai;
  DB: D1Database;
  VECTORIZE_INDEX: VectorizeIndex;
  EVIDENCE_BUCKET: R2Bucket;
  AUTH_MATCH_THRESHOLD?: string;
  VISION_MODEL?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  REALTIMEKIT_APP_ID?: string;
  REALTIMEKIT_API_TOKEN?: string;
  REALTIMEKIT_PRESET_NAME?: string;
  REALTIMEKIT_DEFAULT_MEETING_ID?: string;
}

interface RealtimeKitTokenRequest {
  customParticipantId?: string;
  meetingId?: string;
  name?: string;
  picture?: string;
  presetName?: string;
}

interface RealtimeKitParticipantResponse {
  success: boolean;
  data?: {
    id: string;
    token: string;
    created_at: string;
    custom_participant_id: string;
    preset_name: string;
    updated_at: string;
    name?: string;
    picture?: string;
  };
  errors?: Array<{ message?: string }>;
}

interface AuthenticateRequest {
  userId?: string;
  imageBase64?: string;
}

interface EnrollRequest {
  userId?: string;
  imageBase64?: string;
  examSessionId?: string;
  metadata?: Record<string, unknown>;
}

interface LogRequest {
  userId?: string;
  eventType?: string;
  message?: string;
  metadata?: Record<string, unknown>;
  snapshotBase64?: string;
}

interface EmbeddingResponse {
  data: number[][];
  shape?: number[];
}

const TEXT_EMBED_MODEL = "@cf/baai/bge-base-en-v1.5";
const DEFAULT_VISION_MODEL = "@cf/meta/llama-3.2-11b-vision-instruct";

export default {
  async fetch(request, env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    const url = new URL(request.url);

    try {
      if (url.pathname === "/api/enroll" && request.method === "POST") {
        return withCors(await handleEnroll(request, env));
      }

      if (url.pathname === "/api/authenticate" && request.method === "POST") {
        return withCors(await handleAuthenticate(request, env));
      }

      if (url.pathname === "/api/log" && request.method === "POST") {
        return withCors(await handleLog(request, env));
      }

      if (url.pathname === "/api/realtimekit/token" && request.method === "POST") {
        return withCors(await handleRealtimeKitToken(request, env));
      }

      return withCors(json({ error: "Not found" }, 404));
    } catch (error) {
      console.error("Worker request failed", error);
      return withCors(
        json(
          {
            error: "Internal server error",
            details: error instanceof Error ? error.message : "Unknown error",
          },
          500,
        ),
      );
    }
  },
} satisfies ExportedHandler<Env>;

async function handleAuthenticate(request: Request, env: Env) {
  const payload = (await request.json()) as AuthenticateRequest;
  const requestedUserId = payload.userId?.trim();
  const imageBase64 = payload.imageBase64?.trim();

  if (!imageBase64) {
    return json({ error: "`imageBase64` is required." }, 400);
  }

  const embedding = await createFaceEmbedding(imageBase64, env);
  const query = await env.VECTORIZE_INDEX.query(embedding, {
    topK: 3,
    returnMetadata: "all",
  });

  const bestMatch = query.matches[0] ?? null;
  const requestedUserMatch = requestedUserId
    ? query.matches.find((match) => {
        const metadata = match.metadata as Record<string, unknown> | undefined;
        return metadata?.userId === requestedUserId;
      }) ?? null
    : null;
  const threshold = Number(env.AUTH_MATCH_THRESHOLD ?? "0.9");
  const selectedMatch = requestedUserMatch ?? bestMatch;
  const similarity = selectedMatch?.score ?? 0;

  return json({
    authenticated: similarity >= threshold,
    threshold,
    similarity,
    requestedUserId: requestedUserId ?? null,
    requestedUserMatch,
    match: selectedMatch,
    matches: query.matches,
    count: query.count,
  });
}

async function handleEnroll(request: Request, env: Env) {
  const payload = (await request.json()) as EnrollRequest;
  const userId = payload.userId?.trim();
  const imageBase64 = payload.imageBase64?.trim();

  if (!userId || !imageBase64) {
    return json({ error: "`userId` and `imageBase64` are required." }, 400);
  }

  const embedding = await createFaceEmbedding(imageBase64, env);
  const vectorId = `user:${userId}`;
  const enrolledAt = new Date().toISOString();
  const metadata: Record<string, string | number | boolean> = {
    userId,
    enrolledAt,
    source: "api.enroll",
  };

  if (payload.examSessionId) {
    metadata.examSessionId = payload.examSessionId;
  }

  for (const [key, value] of Object.entries(payload.metadata ?? {})) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      metadata[key] = value;
    }
  }

  const upsertResult = await env.VECTORIZE_INDEX.upsert([
    {
      id: vectorId,
      values: embedding,
      metadata,
    },
  ]);

  return json({
    ok: true,
    userId,
    vectorId,
    enrolledAt,
    result: upsertResult,
  });
}

async function handleLog(request: Request, env: Env) {
  const payload = (await request.json()) as LogRequest;

  if (!payload.userId || !payload.eventType) {
    return json({ error: "`userId` and `eventType` are required." }, 400);
  }

  let evidenceKey: string | null = null;
  if (payload.snapshotBase64) {
    evidenceKey = await storeSnapshot(payload.userId, payload.snapshotBase64, env);
  }

  const createdAt = new Date().toISOString();
  const insertResult = await env.DB.prepare(
    `INSERT INTO logs (user_id, event_type, message, metadata_json, evidence_key, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      payload.userId,
      payload.eventType,
      payload.message ?? null,
      JSON.stringify(payload.metadata ?? {}),
      evidenceKey,
      createdAt,
    )
    .run();

  return json({
    ok: insertResult.success,
    insertedRowId: insertResult.meta.last_row_id ?? null,
    evidenceKey,
    createdAt,
  });
}

async function handleRealtimeKitToken(request: Request, env: Env) {
  const payload = (await request.json()) as RealtimeKitTokenRequest;
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const appId = env.REALTIMEKIT_APP_ID?.trim();
  const apiToken = env.REALTIMEKIT_API_TOKEN?.trim();
  const meetingId = payload.meetingId?.trim() || env.REALTIMEKIT_DEFAULT_MEETING_ID?.trim();
  const customParticipantId = payload.customParticipantId?.trim();
  const presetName = payload.presetName?.trim() || env.REALTIMEKIT_PRESET_NAME?.trim() || "default";

  if (!accountId || !appId || !apiToken) {
    return json(
      { error: "RealtimeKit API credentials are not configured in Worker environment." },
      500,
    );
  }

  if (!meetingId || !customParticipantId) {
    return json({ error: "`meetingId` and `customParticipantId` are required." }, 400);
  }

  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/realtime/kit/${appId}/meetings/${meetingId}/participants`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiToken}`,
      },
      body: JSON.stringify({
        custom_participant_id: customParticipantId,
        preset_name: presetName,
        name: payload.name?.trim() || undefined,
        picture: payload.picture?.trim() || undefined,
      }),
    },
  );

  const result = (await response.json()) as RealtimeKitParticipantResponse;
  if (!response.ok || !result.success || !result.data?.token) {
    return json(
      {
        error: result.errors?.[0]?.message ?? "Failed to issue RealtimeKit participant token.",
        details: result,
      },
      response.status || 500,
    );
  }

  return json({
    token: result.data.token,
    participantId: result.data.id,
    meetingId,
    customParticipantId: result.data.custom_participant_id,
    presetName: result.data.preset_name,
    createdAt: result.data.created_at,
  });
}

async function createFaceEmbedding(imageBase64: string, env: Env) {
  const imageDataUrl = normalizeImageDataUrl(imageBase64);
  const visualSignature = await describeFaceForEmbedding(imageDataUrl, env);

  const embeddingResponse = (await env.AI.run(TEXT_EMBED_MODEL, {
    text: [visualSignature],
  })) as EmbeddingResponse;

  const vector = embeddingResponse.data?.[0];
  if (!vector) {
    throw new Error("Workers AI did not return an embedding vector.");
  }

  return vector;
}

async function describeFaceForEmbedding(imageDataUrl: string, env: Env) {
  const visionModel = (env.VISION_MODEL ?? DEFAULT_VISION_MODEL) as keyof AiModels;
  const response = await env.AI.run(visionModel, {
    messages: [
      {
        role: "system",
        content:
          "Create a short facial signature for one face using stable visual traits only. Avoid names, emotions, and unverifiable claims. Return plain text only.",
      },
      {
        role: "user",
        content: [
          {
            type: "image",
            image: imageDataUrl,
          },
          {
            type: "text",
            text: "Describe the face in 40 words or less for identity similarity matching.",
          },
        ],
      },
    ],
  });

  const text = extractAiText(response);
  if (!text) {
    throw new Error("Vision model did not return a usable face description.");
  }

  return text;
}

async function storeSnapshot(userId: string, imageBase64: string, env: Env) {
  const imageDataUrl = normalizeImageDataUrl(imageBase64);
  const { mimeType, bytes } = decodeDataUrl(imageDataUrl);
  const extension = mimeType.split("/")[1] || "jpg";
  const objectKey = `violations/${userId}/${crypto.randomUUID()}.${extension}`;

  await env.EVIDENCE_BUCKET.put(objectKey, bytes, {
    httpMetadata: {
      contentType: mimeType,
    },
  });

  return objectKey;
}

function extractAiText(response: unknown) {
  if (typeof response === "string") {
    return response;
  }

  if (response && typeof response === "object") {
    const candidate = response as {
      response?: string;
      result?: { response?: string };
      output_text?: string;
    };
    return candidate.response ?? candidate.result?.response ?? candidate.output_text ?? null;
  }

  return null;
}

function normalizeImageDataUrl(value: string) {
  if (value.startsWith("data:")) {
    return value;
  }

  return `data:image/jpeg;base64,${value}`;
}

function decodeDataUrl(dataUrl: string) {
  const match = dataUrl.match(/^data:(.+);base64,(.+)$/);
  if (!match) {
    throw new Error("Image must be a valid base64 data URL or raw base64 string.");
  }

  const [, mimeType, base64] = match;
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));

  return { mimeType, bytes };
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}

function withCors(response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders())) {
    headers.set(key, value);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

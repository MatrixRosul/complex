import { ApiError, type ApiLang, type Availability } from "./types";

/**
 * SSE-клієнт чату «Лисичка» (POST /assistant/chat).
 *
 * ⚠️ ЧОМУ НЕ EventSource. EventSource вміє лише GET і не дозволяє передати тіло
 * запиту інакше, ніж рядком у query — для повідомлення користувача (до 1000 символів)
 * це і незручно, і небезпечно (кеш проксі в URL). Бекенд стрімить POST-відповіддю
 * (`StreamingHttpResponse`, `text/event-stream` — PLAN §2.9), тож стрім читаємо руками:
 * `fetch(POST)` → `res.body.getReader()` → `TextDecoder` → парсинг кадрів `data: {...}\n\n`.
 * У проєкті це перший SSE/ReadableStream-клієнт — патерну звідки скалькувати не було.
 *
 * ⚠️ ФОРМАТ КАДРУ — ПРИПУЩЕННЯ, ЗАДОКУМЕНТОВАНЕ НАВМИСНЕ. `backend/assistant/api.py`
 * і `schemas.py` на момент написання цього файлу ще порожні (пишуться паралельно
 * агентом B1), тож точної форми SSE-кадру звірити з кодом не було змоги. Контракт
 * нижче — з PLAN §2.8/§2.9 (events: session · thinking · token · tool · products ·
 * link · done · error) плюс послідовний стиль «дискримінатор `type` + плоскі поля»
 * (session.token, token.text, tool.names, products.items, link.url/label — а не
 * вкладені об'єкти). Якщо бекенд віддасть інше — міняти рівно `parseEvent()` тут,
 * жодного компонента.
 */

const BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8001/api/v1";

/**
 * Компактна картка товару в результаті інструмента (PLAN §2.5: «не 40 полів — це прямі
 * гроші на токенах»). Ціна — рядком, ніколи float (PLAN §1.5).
 */
export type AssistantProduct = {
  id: number;
  sku: string;
  name: string;
  price: string;
  old_price: string | null;
  availability: Availability;
  /** Шлях товару (канонічний, локалізований бекендом) — /{locale}/p/{id}/{slug}. */
  url: string;
  image: string | null;
};

export type AssistantEvent =
  | { type: "session"; token: string }
  | { type: "thinking" }
  | { type: "token"; text: string }
  | { type: "tool"; names: string[] }
  | { type: "products"; items: AssistantProduct[] }
  | { type: "link"; url: string; label: string | null }
  | { type: "done" }
  | { type: "error"; message: string; code: string | null };

export type ChatInput = {
  message: string;
  locale: ApiLang;
  /** null для першого повідомлення сесії — бекенд заведе сесію сам і поверне token у 'session'. */
  sessionToken: string | null;
};

/** Розбирає байтовий потік на сирі SSE-кадри (роздільник — порожній рядок). */
async function* readSseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);

        // SSE дозволяє кілька рядків `data:` на один кадр — склеюємо через \n
        // (специфікація), хоча наш бекенд шле по одному JSON-об'єкту на кадр.
        const payload = frame
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n");

        if (payload) yield payload;
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Валідує сирий JSON у типовану подію. Невідомий тип або зіпсоване поле — `null`,
 * а не виняток: один незрозумілий кадр не має рвати весь стрім користувачу.
 */
function parseEvent(raw: string): AssistantEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !("type" in data)) return null;

  const d = data as Record<string, unknown>;

  switch (d.type) {
    case "session":
      return typeof d.token === "string" ? { type: "session", token: d.token } : null;
    case "thinking":
      return { type: "thinking" };
    case "token":
      return typeof d.text === "string" ? { type: "token", text: d.text } : null;
    case "tool":
      return {
        type: "tool",
        names: Array.isArray(d.names) ? d.names.map(String) : [],
      };
    case "products":
      return Array.isArray(d.items)
        ? { type: "products", items: d.items as AssistantProduct[] }
        : null;
    case "link":
      return typeof d.url === "string"
        ? { type: "link", url: d.url, label: typeof d.label === "string" ? d.label : null }
        : null;
    case "done":
      return { type: "done" };
    case "error":
      return {
        type: "error",
        message: typeof d.message === "string" ? d.message : "",
        code: typeof d.code === "string" ? d.code : null,
      };
    default:
      return null;
  }
}

/**
 * Чому чат не відповів — від цього залежить, ЩО сказати людині.
 *
 * ⚠️ Раніше будь-який ApiError показувався як «Немає зв'язку з сервером. Перевірте
 * інтернет». Коли бекенд віддавав 500, сайт звинувачував інтернет користувача у
 * власній поломці. Тепер:
 *   • `network`    — браузер сам каже, що офлайн (`navigator.onLine === false`);
 *   • `rate_limit` — 429 від тротлінгу бекенда (20 запитів/хв);
 *   • `server`     — 5xx, не-SSE відповідь, обірваний стрім, а також fetch, що впав
 *                    при ОНЛАЙН-браузері: 500 без CORS-заголовків браузер теж віддає
 *                    як «мережеву» помилку, тож чесніше вважати це нашою проблемою;
 *   • `client`     — інші 4xx (наш запит не сподобався бекенду).
 */
export type ChatFailureKind = "network" | "rate_limit" | "server" | "client";

export class AssistantChatError extends ApiError {
  constructor(
    readonly kind: ChatFailureKind,
    status: number,
    message: string,
    body?: unknown,
  ) {
    super(status, message, body);
    this.name = "AssistantChatError";
  }
}

/** Офлайн лише тоді, коли браузер це ЯВНО знає; у решті випадків винні не користувач. */
function transportFailureKind(): ChatFailureKind {
  return typeof navigator !== "undefined" && navigator.onLine === false ? "network" : "server";
}

function statusFailureKind(status: number): ChatFailureKind {
  if (status === 429) return "rate_limit";
  if (status >= 400 && status < 500) return "client";
  return "server";
}

/** Будь-яку помилку з `streamChat()` зводить до одного з видів вище. */
export function chatFailureKind(cause: unknown): ChatFailureKind {
  if (cause instanceof AssistantChatError) return cause.kind;
  if (cause instanceof ApiError) {
    return cause.status === 0 ? transportFailureKind() : statusFailureKind(cause.status);
  }
  // TypeError з reader.read() — стрім обірвався посередині.
  return transportFailureKind();
}

/**
 * Стрімить відповідь асистента. Кожен `yield` — одна SSE-подія.
 *
 * Помилки транспорту (мережа впала / бекенд відповів не 2xx або не SSE ще ДО початку
 * стріму, стрім обірвався посередині) — `AssistantChatError` із видом `kind`. Помилки
 * ВСЕРЕДИНІ стріму (бюджет вичерпано, refusal, обрізана відповідь) бекенд шле подією
 * `error` — це не виняток, а звичайний елемент послідовності: чат-панель показує її
 * як повідомлення асистента.
 */
export async function* streamChat(input: ChatInput): AsyncGenerator<AssistantEvent> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/assistant/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: input.message,
        locale: input.locale,
        session_token: input.sessionToken,
      }),
    });
  } catch (cause) {
    throw new AssistantChatError(
      transportFailureKind(),
      0,
      "POST /assistant/chat → недоступний",
      cause,
    );
  }

  if (!res.ok) {
    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      payload = await res.text().catch(() => undefined);
    }
    throw new AssistantChatError(
      statusFailureKind(res.status),
      res.status,
      `POST /assistant/chat → ${res.status}`,
      payload,
    );
  }

  // 200, але не SSE (HTML-сторінка проксі/хостингу, JSON замість стріму) — це зламаний
  // бекенд, а не «порожня відповідь»: без цієї перевірки парсер мовчки нічого не знайшов
  // би, і людина побачила б вічне «Друкує…».
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    throw new AssistantChatError(
      "server",
      res.status,
      `POST /assistant/chat → не SSE (${contentType || "без content-type"})`,
      undefined,
    );
  }

  if (!res.body) {
    throw new AssistantChatError("server", res.status, "POST /assistant/chat → порожній потік відповіді");
  }

  try {
    for await (const raw of readSseFrames(res.body)) {
      const event = parseEvent(raw);
      if (event) yield event;
    }
  } catch (cause) {
    throw new AssistantChatError(
      transportFailureKind(),
      0,
      "POST /assistant/chat → стрім обірвався",
      cause,
    );
  }
}

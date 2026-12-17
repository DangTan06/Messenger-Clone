import crypto from 'node:crypto';
import type { Server as SocketIOServer } from 'socket.io';
import type { AppConfig } from '../config/env.js';
import { AI_ASSISTANT_USER_ID } from '../db/schema.js';
import type { MessageService } from './messageService.js';

export interface AiHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiPredictResult {
  intent: string;
  confidence: number;
  reply: string;
  fallback: boolean;
  suggestions: string[];
}

const GROUP_AI_MENTION_RE = /(?:^|\s)@ai(?=\s|$|[.,!?;:!?])/i;
const STRIP_AI_MENTION_GLOBAL_RE = /(?:^|\s)@ai(?=\s|$|[.,!?;:!?])/gi;

export function extractGroupAiQuery(text: string): string | null {
  if (!GROUP_AI_MENTION_RE.test(text)) {
    return null;
  }
  const stripped = text.replace(STRIP_AI_MENTION_GLOBAL_RE, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length > 0 ? stripped : 'trợ giúp';
}

export function splitReplyIntoChunks(reply: string): string[] {
  // Split preserving whitespace and line breaks while grouping 3-5 words per chunk
  const tokens = reply.match(/\S+\s*/g);
  if (!tokens || tokens.length === 0) {
    return reply ? [reply] : [];
  }

  const chunks: string[] = [];
  let i = 0;
  let stepToggle = 0;
  while (i < tokens.length) {
    const size = 3 + (stepToggle % 3); // 3, 4, or 5 words per chunk
    stepToggle += 1;
    chunks.push(tokens.slice(i, i + size).join(''));
    i += size;
  }
  return chunks;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AiServiceOptions {
  config: AppConfig;
  messageService: MessageService;
  timeoutMs?: number;
  chunkDelayMinMs?: number;
  chunkDelayMaxMs?: number;
}

export class AiClientService {
  private readonly config: AppConfig;
  private readonly messageService: MessageService;
  private readonly timeoutMs: number;
  private readonly chunkDelayMinMs: number;
  private readonly chunkDelayMaxMs: number;

  constructor(options: AiServiceOptions) {
    this.config = options.config;
    this.messageService = options.messageService;
    this.timeoutMs = options.timeoutMs ?? 3000;
    this.chunkDelayMinMs = options.chunkDelayMinMs ?? 30;
    this.chunkDelayMaxMs = options.chunkDelayMaxMs ?? 60;
  }

  public async predict(message: string, history: AiHistoryItem[]): Promise<AiPredictResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const safeMessage = message.trim().slice(0, 500);
    const safeHistory = history.slice(-10).map((item) => ({
      role: item.role,
      text: item.text.trim().slice(0, 500),
    }));

    try {
      const baseUrl = this.config.aiServiceUrl.replace(/\/+$/, '');
      const response = await fetch(`${baseUrl}/predict`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': this.config.aiInternalToken,
        },
        body: JSON.stringify({
          message: safeMessage,
          history: safeHistory,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(`AI_HTTP_${response.status}`);
      }

      const data = (await response.json()) as Partial<AiPredictResult>;
      if (
        typeof data.intent !== 'string' ||
        typeof data.confidence !== 'number' ||
        typeof data.reply !== 'string'
      ) {
        throw new Error('AI_INVALID_RESPONSE');
      }

      return {
        intent: data.intent,
        confidence: data.confidence,
        reply: data.reply,
        fallback: Boolean(data.fallback),
        suggestions: Array.isArray(data.suggestions)
          ? data.suggestions.filter((s): s is string => typeof s === 'string').slice(0, 5)
          : [],
      };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Asynchronously invokes the local AI service, streams chunks via ai:chunk,
   * encrypts & persists the final AI reply in SQLite, then emits ai:done.
   * Never throws or blocks normal chat flow; emits friendly ai:error on failure/timeout.
   */
  public async handleConversationPrompt(params: {
    io: SocketIOServer;
    room: string;
    conversationId: string;
    requesterUserId: string;
    promptText: string;
    triggerMessageId: string;
  }): Promise<void> {
    const { io, room, conversationId, requesterUserId, promptText, triggerMessageId } = params;

    try {
      // Fetch last 10 decrypted messages strictly for this authorized conversation
      const history = this.messageService.getRecentAiHistoryForUser(
        conversationId,
        requesterUserId,
        triggerMessageId,
        10
      );

      const result = await this.predict(promptText, history);
      const streamId = crypto.randomUUID();
      const chunks = splitReplyIntoChunks(result.reply);

      let accumulated = '';
      for (let idx = 0; idx < chunks.length; idx += 1) {
        const chunk = chunks[idx] ?? '';
        accumulated += chunk;
        io.to(room).emit('ai:chunk', {
          conversationId,
          streamId,
          chunk,
          accumulated,
          isFirst: idx === 0,
        });

        if (idx < chunks.length - 1 && this.chunkDelayMaxMs > 0) {
          const span = Math.max(0, this.chunkDelayMaxMs - this.chunkDelayMinMs);
          const delay = this.chunkDelayMinMs + (span > 0 ? Math.floor(Math.random() * (span + 1)) : 0);
          if (delay > 0) {
            await sleep(delay);
          }
        }
      }

      // Encrypt & persist AI reply into SQLite when streaming finishes
      const savedMessage = this.messageService.saveAiReplyMessage({
        conversationId,
        content: result.reply,
        replyToMessageId: triggerMessageId,
      });

      io.to(room).emit('ai:done', {
        conversationId,
        streamId,
        messageId: savedMessage.id,
        message: savedMessage,
        content: savedMessage.content,
        intent: result.intent,
        confidence: result.confidence,
        fallback: result.fallback,
        suggestions: result.suggestions,
      });
    } catch (err) {
      // Safe logging: never log user prompts, tokens, or internal details to client
      const reason =
        err instanceof Error && err.name === 'AbortError'
          ? 'TIMEOUT'
          : err instanceof Error
            ? err.message
            : 'UNKNOWN';
      console.error(`[AI] Không thể phản hồi cho hội thoại (${reason})`);

      io.to(room).emit('ai:error', {
        conversationId,
        error:
          'AI Assistant hiện không phản hồi hoặc quá thời gian chờ. Bạn vẫn có thể tiếp tục trò chuyện bình thường và thử lại sau.',
      });
    }
  }
}

export { AI_ASSISTANT_USER_ID };

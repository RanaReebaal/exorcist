export type ProviderId = "openai" | "anthropic" | "gemini" | "local" | "mock";

export interface Message {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: Message[];
  maxTokens?: number;
}

export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ChatResult {
  text: string;
  usage: Usage;
}

export interface Provider {
  id: ProviderId;
  chat(req: ChatRequest): Promise<ChatResult>;
}

export interface Msg {
  role: "user" | "assistant";
  content: string;
}

export interface CompleteRequest {
  system: string;
  messages: Msg[];
  model: string;
  maxTokens: number;
}

export interface CompleteResult {
  text: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface LLMProvider {
  readonly name: string;
  complete(req: CompleteRequest): Promise<CompleteResult>;
}

export class ProviderError extends Error {
  constructor(
    public provider: string,
    public status: number,
    message: string
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

import { CompleteRequest, CompleteResult, LLMProvider, ProviderError } from "./provider";

interface AnthropicResponse {
  content: Array<{ type: string; text?: string }>;
  usage: { input_tokens: number; output_tokens: number };
  model: string;
}

export class AnthropicProvider implements LLMProvider {
  readonly name = "anthropic";

  constructor(private apiKey: string) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: req.model,
        system: req.system,
        max_tokens: req.maxTokens,
        messages: req.messages,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ProviderError("anthropic", res.status, body.slice(0, 500));
    }

    const data = (await res.json()) as AnthropicResponse;
    const text = data.content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("");

    return {
      text,
      inputTokens: data.usage.input_tokens,
      outputTokens: data.usage.output_tokens,
      model: data.model,
    };
  }
}

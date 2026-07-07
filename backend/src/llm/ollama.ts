import { CompleteRequest, CompleteResult, LLMProvider, ProviderError } from "./provider";

interface OllamaChatResponse {
  message?: { content?: string };
  model: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

/**
 * Local Ollama provider (real inference, not a mock). The gateway runs on the
 * host, so it reaches Ollama directly on the host — workspace containers still
 * only ever talk to the gateway, so egress lockdown is unaffected.
 */
export class OllamaProvider implements LLMProvider {
  readonly name = "ollama";

  constructor(
    private baseUrl: string,
    private model: string
  ) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const messages = [
      ...(req.system ? [{ role: "system", content: req.system }] : []),
      ...req.messages,
    ];

    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        messages,
        stream: false,
        options: { num_predict: req.maxTokens },
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ProviderError("ollama", res.status, body.slice(0, 500));
    }

    const data = (await res.json()) as OllamaChatResponse;
    return {
      text: data.message?.content ?? "",
      inputTokens: data.prompt_eval_count ?? 0,
      outputTokens: data.eval_count ?? 0,
      model: data.model,
    };
  }
}

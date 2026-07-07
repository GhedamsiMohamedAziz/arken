import { CompleteRequest, CompleteResult, LLMProvider, ProviderError } from "./provider";

interface OpenAIResponse {
  choices: Array<{ message: { content: string | null } }>;
  usage: { prompt_tokens: number; completion_tokens: number };
  model: string;
}

export class OpenAIProvider implements LLMProvider {
  readonly name = "openai";

  constructor(private apiKey: string) {}

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: req.model,
        max_tokens: req.maxTokens,
        messages: [{ role: "system", content: req.system }, ...req.messages],
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new ProviderError("openai", res.status, body.slice(0, 500));
    }

    const data = (await res.json()) as OpenAIResponse;
    return {
      text: data.choices[0]?.message?.content ?? "",
      inputTokens: data.usage.prompt_tokens,
      outputTokens: data.usage.completion_tokens,
      model: data.model,
    };
  }
}

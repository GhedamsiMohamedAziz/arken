/**
 * Workflow step templating (§3). Exactly two placeholders are supported:
 * {{input}} and {{previous.output}}. Plain string substitution — no eval,
 * no Function, no expression language.
 */
export interface TemplateVars {
  input: string;
  previousOutput: string;
}

export function renderTemplate(template: string, vars: TemplateVars): string {
  return template
    .split("{{input}}")
    .join(vars.input)
    .split("{{previous.output}}")
    .join(vars.previousOutput);
}

/** Validation helper: reject templates using unknown {{placeholders}}. */
export function findUnknownPlaceholders(template: string): string[] {
  const matches = template.match(/\{\{[^}]*\}\}/g) ?? [];
  return matches.filter((m) => m !== "{{input}}" && m !== "{{previous.output}}");
}

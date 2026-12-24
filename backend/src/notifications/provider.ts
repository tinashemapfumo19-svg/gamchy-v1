export interface OutgoingTemplateMessage {
  /** E.164, e.g. +263771234567 */
  to: string;
  /** The provider-side (Meta-approved) template name. */
  templateName: string;
  language: string;
  /** Body parameters in the order the approved template expects them ({{1}}, {{2}}, …). */
  bodyParams: string[];
}

export type SendResult =
  | { status: 'ACCEPTED'; providerMessageId: string }
  /** The provider did not attempt delivery (e.g. no provider configured). Never retried. */
  | { status: 'NOT_SENT'; reason: string };

export class ProviderError extends Error {
  constructor(message: string, public readonly retryable: boolean) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface WhatsAppProvider {
  readonly name: string;
  send(message: OutgoingTemplateMessage): Promise<SendResult>;
}

/**
 * Development provider. It does NOT send and does NOT report delivery: every message ends as
 * FAILED with an explicit reason, so nobody mistakes "queued in dev" for "the recipient has the code".
 */
export class NullProvider implements WhatsAppProvider {
  readonly name = 'null';
  async send(): Promise<SendResult> {
    return { status: 'NOT_SENT', reason: 'No WhatsApp provider configured (NullProvider): message was not sent' };
  }
}

export interface MetaCloudOptions {
  apiVersion: string;
  phoneNumberId: string;
  accessToken: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** WhatsApp Business Cloud API (graph.facebook.com). Sends approved templates only. */
export class MetaCloudProvider implements WhatsAppProvider {
  readonly name = 'meta';
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: MetaCloudOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async send(m: OutgoingTemplateMessage): Promise<SendResult> {
    const url = `https://graph.facebook.com/${this.opts.apiVersion}/${encodeURIComponent(this.opts.phoneNumberId)}/messages`;
    const body = {
      messaging_product: 'whatsapp',
      to: m.to.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: m.templateName,
        language: { code: m.language },
        components: [{ type: 'body', parameters: m.bodyParams.map((text) => ({ type: 'text', text })) }],
      },
    };
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.opts.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      });
    } catch (err) {
      throw new ProviderError(`Network error calling WhatsApp: ${(err as Error).message}`, true);
    }
    const json = (await res.json().catch(() => ({}))) as { messages?: Array<{ id: string }>; error?: { message?: string; code?: number } };
    if (res.ok && json.messages?.[0]?.id) return { status: 'ACCEPTED', providerMessageId: json.messages[0].id };
    const message = `WhatsApp API ${res.status}: ${json.error?.message ?? 'unexpected response'}`;
    // 429 and 5xx are transient; other 4xx (bad number, unapproved template, auth) will not succeed on retry.
    throw new ProviderError(message, res.status === 429 || res.status >= 500);
  }
}

/** Placeholder names in template order: "Hi {{name}}, code {{code}}" → ["name", "code"]. */
export function templateParamOrder(body: string): string[] {
  const names: string[] = [];
  for (const m of body.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) if (!names.includes(m[1])) names.push(m[1]);
  return names;
}

/**
 * Safety gate for real email and texts (D33). Outside production nothing leaves CareFlow, whatever
 * MAIL_MODE / TEXT_MESSAGE_MODE say, unless ALLOW_REAL_OUTBOUND_MESSAGES=true is set on purpose.
 * Production (NODE_ENV=production, set in the Dockerfile) is unaffected.
 *
 * Why: a laptop or dev server with a copied .env (e.g. MAIL_MODE=acs and `az login`) could otherwise
 * email or text real office staff, carers and families from test data, e.g. the RC4 alert emails,
 * on-call texts and SOS escalations.
 */
export function realOutboundMessagesAllowed(
  env: Record<string, unknown> = process.env,
): boolean {
  const nodeEnv =
    typeof env.NODE_ENV === 'string' ? env.NODE_ENV.trim().toLowerCase() : '';
  if (nodeEnv === 'production') return true;
  const flag =
    typeof env.ALLOW_REAL_OUTBOUND_MESSAGES === 'string'
      ? env.ALLOW_REAL_OUTBOUND_MESSAGES.trim().toLowerCase()
      : '';
  return flag === 'true';
}

export const OUTBOUND_BLOCKED_REASON =
  'Real email and texts are blocked outside production (set ALLOW_REAL_OUTBOUND_MESSAGES=true to allow them on this server).';

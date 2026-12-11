/**
 * Safety gate for real email and texts (D33). Outside production nothing leaves CareFlow, whatever
 * MAIL_MODE / TEXT_MESSAGE_MODE say, unless ALLOW_REAL_OUTBOUND_MESSAGES=true is set on purpose.
 * Production (NODE_ENV=production, set in the Dockerfile) sends as before, unless
 * ALLOW_REAL_OUTBOUND_MESSAGES=false (for a staging or demo container built from the same image).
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
  const flag =
    typeof env.ALLOW_REAL_OUTBOUND_MESSAGES === 'string'
      ? env.ALLOW_REAL_OUTBOUND_MESSAGES.trim().toLowerCase()
      : '';
  // "false" blocks even a production build: a staging or demo container (the Dockerfile always sets
  // NODE_ENV=production) is made safe by setting it.
  if (flag === 'false') return false;
  if (nodeEnv === 'production') return true;
  return flag === 'true';
}

/**
 * A mail catcher on this machine (e.g. Mailpit on 127.0.0.1:1025) keeps every email locally, so SMTP
 * to a loopback host is not "real" sending and is allowed anywhere. Only exact loopback names count:
 * a LAN or tunnel address could relay onwards.
 */
export function isLocalMailSink(host: string | null | undefined): boolean {
  const h = (host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

export const OUTBOUND_BLOCKED_REASON =
  'Real email and texts are blocked on this server (outside production, or ALLOW_REAL_OUTBOUND_MESSAGES=false).';

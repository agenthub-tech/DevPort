export function secretTerms(secrets) {
  const terms = new Set();
  for (const value of secrets) {
    const secret = typeof value === 'string' ? value : String(value ?? '');
    if (!secret) continue;
    terms.add(secret);
    terms.add(JSON.stringify(secret).slice(1, -1));
    terms.add(Buffer.from(`:${secret}`).toString('base64'));
  }
  return [...terms].filter(Boolean).sort((left, right) => right.length - left.length);
}

export function redactTerms(value, terms) {
  let text = String(value ?? '');
  for (const term of terms) if (text.includes(term)) text = text.split(term).join('[REDACTED]');
  return text;
}

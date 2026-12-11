const unsupported = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function encodeStored(value) {
  if (typeof value === 'string') return unsupported.test(value) ? { $dtString: Buffer.from(value, 'utf16le').toString('base64') } : value;
  if (Array.isArray(value)) return value.map(encodeStored);
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value);
  if (entries.some(([key]) => unsupported.test(key) || key === '$dtString' || key === '$dtObject')) return { $dtObject: entries.map(([key, entry]) => [encodeStored(key), encodeStored(entry)]) };
  return Object.fromEntries(entries.map(([key, entry]) => [key, encodeStored(entry)]));
}

export function decodeStored(value) {
  if (Array.isArray(value)) return value.map(decodeStored);
  if (!value || typeof value !== 'object') return value;
  if (Object.keys(value).length === 1) {
    if (typeof value.$dtString === 'string') return Buffer.from(value.$dtString, 'base64').toString('utf16le');
    if (Array.isArray(value.$dtObject)) return Object.fromEntries(value.$dtObject.map(([key, entry]) => [decodeStored(key), decodeStored(entry)]));
  }
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodeStored(entry)]));
}

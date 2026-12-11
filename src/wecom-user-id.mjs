const wecomUserIdPattern = /^[A-Za-z0-9_@.-]{1,128}$/;

export function validWecomUserId(value) {
  return typeof value === 'string' && wecomUserIdPattern.test(value);
}

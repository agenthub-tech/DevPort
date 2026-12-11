export function webAccess(personal, delegatedUser = 'administrator') {
  return { source: 'console', userId: personal ? 'owner' : delegatedUser, administrator: true };
}

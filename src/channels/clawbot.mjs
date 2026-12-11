export function clawbotAccess(ilinkUserId, scope) {
  return {
    source: 'clawbot', userId: scope ? 'owner' : ilinkUserId, recipient: ilinkUserId,
    senderId: ilinkUserId, externalUserId: ilinkUserId,
    ...(scope ? { projectId: scope.projectId, channelId: scope.channelId } : {}),
  };
}

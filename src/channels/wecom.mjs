export function wecomAccess(externalUserId, scope, route = {}) {
  const group = route.group === true;
  const recipient = group ? route.chatId : externalUserId;
  return {
    source: 'wecom', userId: scope ? 'owner' : externalUserId, recipient,
    senderId: externalUserId, externalUserId, ...(group ? { group: true, chatId: route.chatId } : {}),
    ...(scope ? { projectId: scope.projectId, channelId: scope.channelId } : {}),
  };
}

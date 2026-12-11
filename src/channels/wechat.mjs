export function wechatAccess(openId, scope) {
  return {
    source: 'wechat', userId: scope ? 'owner' : openId, recipient: openId,
    senderId: openId, externalUserId: openId,
    ...(scope ? { projectId: scope.projectId, channelId: scope.channelId } : {}),
  };
}

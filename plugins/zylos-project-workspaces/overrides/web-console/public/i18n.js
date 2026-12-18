/**
 * Shared UI localization layer.
 *
 * Keep all display strings here so views only refer to stable keys. New
 * screens should use `t()` for generated content and `data-i18n` for markup.
 */
const UI_MESSAGES = {
  en: {
    reasoning_low: 'Low', reasoning_medium: 'Medium', reasoning_high: 'High',
    restrictedUser: 'Restricted user', modelNotConfigured: 'Not configured', restrictedNotReady: 'Workspace needs setup', restrictedSetupRequired: 'Ask an administrator to configure the model service and check the restricted workspace.', restrictedModelManaged: 'The model is configured by an administrator. Model selection is not available.',
    nodeLastError: 'Last error', nodeControlSubtitle: 'Manage nodes and open a dedicated control session', nodeSessionNotFound: 'This node is unavailable or was not found.', nodeSessionTitle: 'Node control session', nodeConversationTitle: 'Zylos conversation', nodeConversationHint: 'Conversation is bound to this node', nodeConversationPlaceholder: 'Describe what you want this node to do...', nodeSendMessage: 'Send', nodeReconnect: 'Reconnect', nodeNodeOffline: 'This node is offline. Tasks are paused until it reconnects.', nodeNodeReconnected: 'Node connection restored.', nodeRiskConfirm: 'This request may change the node or run a privileged operation. Review and confirm before sending.', nodeConfirm: 'Confirm and send', nodeCancel: 'Cancel', nodeTaskConsole: 'Task console', nodeTaskConsoleHint: 'Run controlled tasks on this node', nodeSessionReady: 'Session ready. Choose a controlled task to begin.', nodeTaskHistory: 'Task history', nodeTaskRequest: 'Task', nodeTaskPlan: 'Execution plan', scrollToBottom: 'Jump to latest message',
    nodeRunCommand: 'Run diagnostic', nodeCommandSystemInfo: 'System info', nodeCommandWorkingDirectory: 'Working directory', nodeCommandWhoami: 'Current user', nodeCommandRunning: 'Running…', nodeCommandNoOutput: 'No output',
    nodeFilePath: 'Sandbox-relative path', nodeFileContent: 'Text content for write', nodeFileList: 'List', nodeFileRead: 'Read', nodeFileWrite: 'Write', nodeFileRunning: 'File operation running…', nodeFileNoOutput: 'No file result',
    loginHint: 'Sign in to your private workspace', username: 'Username', password: 'Password', remember: 'Remember me', login: 'Login',
    newProject: '+ New project', skillsGuide: 'Skills & guide', myUsage: 'My usage', dashboard: 'Operations dashboard', usageAudit: 'Usage audit', manageAccounts: 'Manage accounts', nodes: 'Nodes', nodeControl: 'Node Control', nodeEnrollment: 'Enroll node', createEnrollmentCode: 'Create enrollment code', enrollmentCode: 'Enrollment code', enrollmentCodeHint: 'Copy this one-time code now. It will not be shown again.', nodeName: 'Node', nodePlatform: 'Platform', nodeVersion: 'Agent version', nodeStatus: 'Status', nodeLastSeen: 'Last seen', nodeOnline: 'Online', nodeOffline: 'Offline', nodeRevoked: 'Revoked', revokeNode: 'Revoke', revokeNodeConfirm: 'Revoke {node}? It will disconnect immediately and cannot reconnect.', noNodes: 'No nodes enrolled yet.', nodeOpen: 'Open', nodeBack: 'Back to nodes', nodeDetails: 'Node details', nodeId: 'Node ID', nodeArchitecture: 'Architecture', nodeEnrolled: 'Enrolled', nodeCapabilities: 'Capabilities', nodeP0Capabilities: 'Enrollment and heartbeat only; remote commands and file access are disabled.', nodeControlRoute: 'Node Control', expiresMinutes: 'Expires in minutes', model: 'Model', conversationModel: 'Conversation model', modelsUnavailable: 'No models available', reasoningEffort: 'Reasoning effort', useGlobalModel: 'Use global settings', save: 'Save', cancel: 'Cancel', messagePlaceholder: 'Type your message...', openNavigation: 'Open navigation', closeNavigation: 'Close navigation',
    projectName: 'Project name', newProjectName: 'New project', conversationName: 'Conversation name', newConversation: 'New conversation',
    newConversationIn: 'New conversation in {project}', renameProject: 'Rename project', deleteProject: 'Delete {project}', renameConversation: 'Rename conversation', deleteConversation: 'Delete conversation',
    deleteProjectConfirm: 'Delete project “{project}” and all of its conversations and files? This cannot be undone.', deleteConversationConfirm: 'Delete “{conversation}” from your workspace? Its messages are retained in the system audit log.',
    disconnected: 'Disconnected', connectionError: 'Connection error', busy: 'Zylos is busy', ready: 'Zylos is ready', offline: 'Zylos is offline', unknownStatus: 'Unknown status', unavailable: 'Unavailable', defaultReasoning: 'Default', sending: 'Sending...', failedToSend: 'Failed to send', thinking: 'Zylos is thinking',
    attach: 'Attach images or files', attachLabel: 'Attach', attachment: 'attachment', image: 'Image', file: 'FILE', uploadInProgress: 'Uploading…', uploadFailed: 'Upload failed',
    noActivity: 'No activity recorded yet.', signedIn: 'Signed in', projectCreated: 'Created a project', projectDeleted: 'Deleted a project', conversationCreated: 'Created a conversation', conversationDeleted: 'Deleted a conversation', messageSent: 'Sent a message', attachmentUploaded: 'Uploaded an attachment',
    projects: 'Projects', conversations: 'Conversations', messagesSent: 'Messages sent', attachments: 'Attachments', uploaded: 'Uploaded', recentActivity: 'Recent activity', skillsGuideTitle: 'Skills & guide', guideIntro: 'Skills are used automatically when your request matches them. You can simply describe your goal in the chat; the examples below are ready to copy and adapt.', howToUse: 'How to use:', connectFirst: 'connect first',
    allUsers: 'All users', user: 'User', role: 'Role', lastActive: 'Last active', disable: 'Disable', disableConfirm: 'Disable {user}?', createAccount: 'Create account', accountManagement: 'Account management', close: 'Close', changePassword: 'Change password', changePasswordTitle: 'Change password', currentPassword: 'Current password', newPassword: 'New password (at least 10 characters)', confirmPassword: 'Confirm new password', updatePassword: 'Update password', passwordsDoNotMatch: 'The new passwords do not match', passwordUpdated: 'Password updated. Other devices have been signed out.',
    nativeUsage: 'Native usage', estimatedTokens: 'Estimated tokens', nativeTokens: 'Native tokens', requests: 'Requests', activeUsers: 'Active users', workspaces: 'Workspaces', lastDays: 'last {days} days', input: 'Input', cache: 'Cache', output: 'Output', reasoning: 'Reasoning', noRoutedActivity: 'No routed conversation activity in this period.', noActiveAccounts: 'No active accounts.', auditEvents: 'Audit events', dashboardUnavailable: 'Dashboard unavailable', monitoringOverview: 'Monitoring overview', userTokenRanking: 'User token ranking', tokenTrend: 'Token trend', allTime: 'all time'
  },
  zh: {
    reasoning_low: '低', reasoning_medium: '中', reasoning_high: '高',
    restrictedUser: '受限用户', modelNotConfigured: '未配置', restrictedNotReady: '受限空间待配置', restrictedSetupRequired: '请联系管理员配置模型服务并检查受限空间。', restrictedModelManaged: '当前模型由管理员配置，暂不支持用户切换。',
    nodeLastError: '最近错误', nodeControlSubtitle: '管理节点并打开独立控制会话', nodeSessionNotFound: '节点不可用或不存在。', nodeSessionTitle: '节点控制会话', nodeConversationTitle: 'Zylos 节点会话', nodeConversationHint: '对话已绑定当前节点', nodeConversationPlaceholder: '描述希望这个节点完成的目标…', nodeSendMessage: '发送', nodeReconnect: '重新连接', nodeNodeOffline: '节点当前离线，重连前将暂停任务。', nodeRiskConfirm: '该请求可能修改节点或执行高权限操作，请确认后再发送。', nodeConfirm: '确认并发送', nodeCancel: '取消', nodeTaskConsole: '任务控制台', nodeTaskConsoleHint: '在此节点上运行受控任务', nodeSessionReady: '会话已准备就绪，请描述你的目标。', nodeTaskHistory: '任务记录', nodeTaskRequest: '任务', nodeTaskPlan: '执行计划', scrollToBottom: '回到底部',
    nodeRunCommand: '运行诊断', nodeCommandSystemInfo: '系统信息', nodeCommandWorkingDirectory: '工作目录', nodeCommandWhoami: '当前用户', nodeCommandRunning: '执行中…', nodeCommandNoOutput: '无输出',
    nodeFilePath: '沙箱相对路径', nodeFileContent: '写入文本内容', nodeFileList: '列表', nodeFileRead: '读取', nodeFileWrite: '写入', nodeFileRunning: '文件操作执行中…', nodeFileNoOutput: '无文件结果',
    loginHint: '登录你的专属工作区', username: '用户名', password: '密码', remember: '记住登录状态', login: '登录',
    newProject: '+ 新建项目', skillsGuide: '技能与使用指南', myUsage: '我的使用情况', dashboard: '运行驾驶舱', usageAudit: '用户使用审计', manageAccounts: '账号管理', nodes: '节点', nodeControl: '节点控制', nodeEnrollment: '注册节点', createEnrollmentCode: '创建配对码', enrollmentCode: '配对码', enrollmentCodeHint: '请立即复制这段一次性配对码，之后不会再次显示。', nodeName: '节点', nodePlatform: '平台', nodeVersion: 'Agent 版本', nodeStatus: '状态', nodeLastSeen: '最后心跳', nodeOnline: '在线', nodeOffline: '离线', nodeRevoked: '已撤销', revokeNode: '撤销', revokeNodeConfirm: '撤销 {node}？该节点会立即断开且不能再次连接。', noNodes: '尚未注册节点。', nodeOpen: '进入', nodeBack: '返回节点列表', nodeDetails: '节点详情', nodeId: '节点 ID', nodeArchitecture: '架构', nodeEnrolled: '注册时间', nodeCapabilities: '能力范围', nodeP0Capabilities: '当前仅支持注册和心跳；远程命令及文件访问已禁用。', nodeControlRoute: '节点控制', expiresMinutes: '有效分钟数', model: '模型', conversationModel: '会话模型', modelsUnavailable: '暂无可用模型', reasoningEffort: '思考深度', useGlobalModel: '使用全局设置', save: '保存', cancel: '取消', messagePlaceholder: '输入消息...', openNavigation: '打开导航', closeNavigation: '关闭导航',
    projectName: '项目名称', newProjectName: '新项目', conversationName: '对话名称', newConversation: '新对话',
    newConversationIn: '在“{project}”中新建对话', renameProject: '重命名项目', deleteProject: '删除“{project}”', renameConversation: '重命名对话', deleteConversation: '删除对话',
    deleteProjectConfirm: '删除项目“{project}”及其所有对话和文件？此操作无法撤销。', deleteConversationConfirm: '从工作区删除“{conversation}”？系统审计日志仍会保留其消息记录。',
    disconnected: '连接已断开', connectionError: '连接错误', busy: 'Zylos 正在处理', ready: 'Zylos 已就绪', offline: 'Zylos 已离线', unknownStatus: '状态未知', unavailable: '不可用', defaultReasoning: '默认', sending: '发送中...', failedToSend: '发送失败', thinking: 'Zylos 正在思考',
    attach: '添加图片或文件', attachLabel: '附件', attachment: '附件', image: '图片', file: '文件', uploadInProgress: '上传中…', uploadFailed: '上传失败',
    noActivity: '暂无活动记录。', signedIn: '已登录', projectCreated: '已创建项目', projectDeleted: '已删除项目', conversationCreated: '已创建对话', conversationDeleted: '已删除对话', messageSent: '已发送消息', attachmentUploaded: '已上传附件',
    projects: '项目', conversations: '对话', messagesSent: '已发送消息', attachments: '附件', uploaded: '已上传', recentActivity: '最近活动', skillsGuideTitle: '技能与使用指南', guideIntro: '当你的请求与某项技能匹配时，系统会自动使用它。只需在对话中描述目标；以下示例可以直接复制并按需调整。', howToUse: '使用方法：', connectFirst: '需先连接',
    allUsers: '全部用户', user: '用户', role: '角色', lastActive: '最近活跃', disable: '停用', disableConfirm: '停用 {user}？', createAccount: '创建账号', accountManagement: '账号管理', close: '关闭', changePassword: '修改密码', changePasswordTitle: '修改密码', currentPassword: '当前密码', newPassword: '新密码（至少 10 位）', confirmPassword: '确认新密码', updatePassword: '更新密码', passwordsDoNotMatch: '两次输入的新密码不一致', passwordUpdated: '密码已更新，其他设备已退出登录。',
    nativeUsage: '原生用量', estimatedTokens: '预估 Token', nativeTokens: '原生 Token', requests: '请求次数', activeUsers: '活跃用户', workspaces: '工作区', lastDays: '最近 {days} 天', input: '输入', cache: '缓存', output: '输出', reasoning: '推理', noRoutedActivity: '此期间暂无路由对话活动。', noActiveAccounts: '暂无活跃账号。', auditEvents: '审计事件', dashboardUnavailable: '驾驶舱不可用', monitoringOverview: '监控概览', userTokenRanking: '用户 Token 排名', tokenTrend: 'Token 趋势', allTime: '全部时间'
  }
};

const LOCALE_STORAGE_KEY = 'zylos.locale';
let activeLocale = localStorage.getItem(LOCALE_STORAGE_KEY) || (navigator.language.startsWith('zh') ? 'zh' : 'en');

function t(key, values = {}) {
  const template = UI_MESSAGES[activeLocale]?.[key] || UI_MESSAGES.en[key] || key;
  return template.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? `{${name}}`));
}

function applyLocale() {
  document.documentElement.lang = activeLocale === 'zh' ? 'zh-CN' : 'en';
  document.querySelectorAll('[data-i18n]').forEach((node) => { node.textContent = t(node.dataset.i18n); });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((node) => { node.placeholder = t(node.dataset.i18nPlaceholder); });
  document.querySelectorAll('[data-i18n-title]').forEach((node) => { node.title = t(node.dataset.i18nTitle); });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((node) => { node.setAttribute('aria-label', t(node.dataset.i18nAriaLabel)); });
  document.querySelectorAll('[data-language-toggle]').forEach((toggle) => { toggle.textContent = activeLocale === 'zh' ? 'EN' : '中文'; });
  window.dispatchEvent(new CustomEvent('zylos:locale-change'));
}

function setupLanguageSwitcher() {
  const toggles = [document.getElementById('language-toggle'), document.getElementById('login-language-toggle')].filter(Boolean);
  toggles.forEach((toggle) => {
    toggle.dataset.languageToggle = 'true';
    if (toggle.dataset.ready) return;
    toggle.dataset.ready = 'true';
    toggle.addEventListener('click', () => {
      activeLocale = activeLocale === 'zh' ? 'en' : 'zh';
      localStorage.setItem(LOCALE_STORAGE_KEY, activeLocale);
      applyLocale();
    });
  });
  applyLocale();
}

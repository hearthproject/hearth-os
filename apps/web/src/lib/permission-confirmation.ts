export function confirmDangerPermission(): boolean {
  return window.confirm("完全权限允许任务读写整盘文件并默认开放网络。仅在信任任务内容时启用。确认切换？");
}

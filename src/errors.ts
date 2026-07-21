export class UserVisibleError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "UserVisibleError";
  }
}

export function userMessage(error: unknown): string {
  if (error instanceof UserVisibleError) return error.message;

  console.error("未处理的点歌错误", error);
  return "这次操作失败了，请稍后再试；管理员可以查看服务日志。";
}

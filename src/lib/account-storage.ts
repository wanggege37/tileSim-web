export function accountKey(key: string): string {
  if (import.meta.env.MODE !== "personal") return key;
  const account = window.tilesimAccount;
  if (!account) throw new Error("需要登录后才能读取个人工作区。");
  return ["tilesim", account.user_id, account.workspace_id, key].join(":");
}

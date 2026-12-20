/**
 * 望舒 (WangShu) Creative OS v4.6 — /mcp 根路径别名入口
 * 自动转发至 /api/mcp Streamable HTTP 处理器，使团队成员无论填写 /mcp 或 /api/mcp 均可零报错直连。
 */

import { onRequest as apiOnRequest } from "./api/[[route]].js";

export async function onRequest(context) {
  return apiOnRequest({
    ...context,
    params: { ...(context.params || {}), route: ["mcp"] },
  });
}

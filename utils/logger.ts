// 子系統日誌（與 Toonflow 主日誌分離）
//
// TODO 待實作：
//   - 簡單 prefix 包裝即可（不引入額外依賴）
//   - log.info / log.warn / log.error / log.debug
//   - 所有訊息以 [codex-flow] 為前綴

export const log = {
  info: (...args: unknown[]) => console.log("[codex-flow]", ...args),
  warn: (...args: unknown[]) => console.warn("[codex-flow]", ...args),
  error: (...args: unknown[]) => console.error("[codex-flow]", ...args),
  debug: (...args: unknown[]) => {
    if (process.env.CODEX_FLOW_DEBUG) console.log("[codex-flow:debug]", ...args);
  },
};

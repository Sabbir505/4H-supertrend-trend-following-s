# Bounded live execution rollout plan (Round 10)

Current configured mode in `.env` is `EXECUTION_MODE=off`; no orders are sent.
Risk sizing is already default (`EXECUTION_SIZING=risk`, `RISK_PCT_FULL=0.005`,
`RISK_PCT_HALF=0.0025`) and was verified against a real read-only account read:
`totalMarginBalance=102.2328 USDT`, `availableBalance=92.0030 USDT`.

## Bounded rollout steps
1. **Dry phase (current safe phase):** keep `EXECUTION_MODE=dry` (or `off` for
   signal-only) for at least 10 scans. Confirm `DRY entry` logs show risk-sized
   qty/notional/margin/risk and `executed` fields persisted on positions.
2. **Live canary:** set `EXECUTION_MODE=live` and `EXECUTION_MAX_POSITIONS=3`
   first; keep the default `RISK_PCT_FULL=0.005` / `RISK_PCT_HALF=0.0025` for the first
   20 trades; consider the reviewed 1%/0.5% risk frontier preset only after
   verifying fills, stops, reconciliation and acceptable drawdown on live data.
3. **Staged scale:** increase `EXECUTION_MAX_POSITIONS` to 10, then 25 only after
   20+ live trades reconcile virtual vs exchange P&L and no naked/untracked
   positions appear. Keep leverage at 5x or lower, isolated margin only.
4. **Hard safety limits:** one position per symbol; 25 max concurrent; risk
   0.5% full / 0.25% half of account equity per trade (1%/0.5% only as a reviewed
   higher-risk preset); per-position margin capped
   at 50% equity; disaster stop resting on exchange; failed stop placement
   immediately flattens; `EXECUTION_MODE=off` is the instant kill switch.
5. **Abort conditions:** account equity fetch failure for more than 5 minutes
   in live mode (code falls back to fixed margin and logs a warning), repeated
   order/stop failures, or unexplained virtual-vs-exchange divergence. Switch
   `EXECUTION_MODE=off`, cancel open orders via the executor/API, reconcile.
6. **Account sizing math (real snapshot):** equity $102.2328 at default 0.5% full risk:
   risk budget $0.51; a 10% stop gives $5.11 notional, margin $1.02 at 5x;
   XLMUSDT lot step 1 -> qty 44 = $5.07 notional, risk $0.51. At 0.25% half
   risk the plan is ~$2.54 notional, below the $5 exchange floor, so the
   existing safety cap skips it on a $102 account. Fixed fallback or the
   reviewed 1%/0.5% preset gives half-risk notional ~$5.07 (tradable).
7. **Dry end-to-end verification was run offline** against the real equity
   snapshot and cached XLMUSDT price with `FuturesExecutor.open_position` in
   dry mode: the order path returned `True`, `open_count` became 1, tracked qty
   44, and the entry/stop were logged without network order calls.

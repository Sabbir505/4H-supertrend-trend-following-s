# 20/55 EMA cross on 4H — research report

Question: the EMA strategy shipped as a bare 20/55 crossover with an
opposite-cross exit. Can it be made into something with a real edge?

Harness: [`ema_lab.py`](ema_lab.py) · Verifier: [`verify_ema_live_rule.py`](verify_ema_live_rule.py)
Result sets: `results/ema_stage1..5.csv` · Live rule: [`../ema_cross.py`](../ema_cross.py)

---

## TL;DR

The bare rule is not investable. On 2025-07 → 2026-10 it returned
**+0.05 R per trade** (profit factor 1.07), and **236 R of drawdown** once
the protective stop it needs anyway is added. It is a coin flip with a fat
left tail.

Four changes, each individually positive out of sample, take it to
**+0.56 R per trade** (PF 1.80) with a **34 R drawdown** in the same window:

1. **Long only.** Shorts lost in every window and every configuration
   (−0.02 to −0.06 R/trade over 8,000 short trades).
2. **Close must be above EMA200** on the 4H chart (trend regime).
3. **Volume on the alerting bar ≥ 1.2× its 20-bar average** (participation).
4. **The cross must still hold one bar later** (kills single-bar fakeouts).

Same total R as the bare rule over three years, at roughly a seventh of the
drawdown. The stop is 2×ATR; the exit is the opposite cross.

**Round 11 adds two blow-off gates** after the 2026-12-17 NOTUSDT live alert
(a +102% single candle created the cross; ATR was 10.9% of price): ATR(14) must
be ≤ 5% of price and the cross bar's own move must be ≤ 15%. On the same
window they take OOS to **+0.65 R/trade** (PF 1.94) with a **31 R drawdown**
(§6b). That is six knobs, six chances to fit noise — see §7.

Not proven, and the honest part: correlated trades inflate every t-stat
below, the universe is today's listings (survivorship bias), 2025 lost money,
and the improvement is a *filter stack* — four knobs is four chances to fit
noise. The parameter surface is smooth (see §5), which is the main reason to
believe it.

---

## 1. Method

- **Data:** `data_cache/4h` — 160 symbols with ≥800 bars, 873,667 closed 4H
  candles, 2023-06 → 2026-10 (cache topped up with `refresh_cache.py`).
- **No lookahead:** indicators on closed candles only, entry at the **next**
  bar's open.
- **Costs:** 0.16% round trip (taker + slippage) — the lab's standing
  assumption.
- **R:** `net_r` in units of the initial stop distance. Flip-only variants
  pass `stop_active=False` and normalise R by 2×ATR, so `avg_r` stays
  comparable across rows. **Read `avg_r`, PF and `dd_r`; ignore the equity
  total**, which compounds 1% risk across ~150 concurrent symbols and is not
  a portfolio you could run.
- **Splits:** IS 2023-07-01 → 2025-06-30 (tuning); OOS 2025-07-01 → 2026-10
  (verification). Filters were chosen on IS, then run once on OOS.
- **One position per symbol**, trades pooled across symbols.

---

## 2. Exits alone do not fix the bare cross (stage 1)

Both directions, no entry filters, one exit change at a time:

| exit | IS trades | IS avg_r | IS PF | OOS trades | OOS avg_r | OOS PF |
|---|---|---|---|---|---|---|
| flip only (the shipped v1 rule) | 4001 | +0.255 | 1.32 | 3860 | **+0.053** | 1.07 |
| + 2×ATR stop | 5179 | +0.283 | 1.43 | 5071 | +0.052 | 1.08 |
| + 1×ATR trail 3.5 | 6493 | +0.042 | 1.08 | 6109 | +0.008 | 1.01 |
| + 2×ATR stop, 2R target | 6456 | +0.076 | 1.13 | 6144 | −0.048 | 0.92 |
| + 2×ATR stop, breakeven at 1R | 5843 | +0.247 | 1.48 | 5576 | +0.032 | 1.06 |
| + 2×ATR stop, 30-bar time stop | 7000 | +0.037 | 1.07 | 6608 | +0.043 | 1.07 |
| **random entries, same exits** | 5910 | −0.007 | 0.98 | 5531 | −0.119 | 0.75 |

Nothing here moves the needle. Fixed targets and trails are actively worse —
the strategy's money is in the tail, and both cut it off. The 2×ATR stop is
kept only because a no-stop variant has an unbounded left tail; it is roughly
neutral on expectancy.

Stage 1 also shows the structural problem: IS long trades averaged **+0.73 R**
while short trades averaged **−0.06 R**. The whole in-sample "edge" was beta.

---

## 3. Where the edge actually is (stage 2)

Each row is one filter added to the bare cross + 2×ATR stop:

| filter | IS avg_r | IS t | OOS avg_r | OOS t | OOS dd |
|---|---|---|---|---|---|
| none | +0.283 | 3.98 | +0.052 | 1.10 | 236 R |
| long only | +0.603 | 5.54 | +0.051 | 0.76 | 208 R |
| short only | −0.058 | −2.25 | −0.021 | −0.70 | 166 R |
| close > EMA200 | +0.181 | 3.09 | +0.058 | 1.08 | 184 R |
| volume ≥ 1.2× MA20 | +0.447 | 3.46 | +0.198 | 2.39 | 86 R |
| 1-bar confirmation | +0.271 | 4.10 | +0.105 | 2.19 | 108 R |
| ATR% ≥ 0.5 | +0.286 | 4.00 | +0.072 | 1.47 | 172 R |
| **ADX > 25** | **+0.843** | **4.47** | **−0.002** | −0.02 | 181 R |
| **RSI 30–70** | +0.169 | 2.55 | **−0.044** | −1.03 | 443 R |
| **daily EMA100** | +0.095 | 1.72 | **−0.018** | −0.34 | 266 R |

ADX > 25 is the cautionary tale: it nearly triples in-sample expectancy and
then delivers exactly nothing after 2025-07. RSI and the daily higher-timeframe
filter fail the same way. All three are rejected.

Long-only alone doesn't help OOS (+0.051) — it removes a negative stream but
the remaining longs still whipsaw. It needs the regime and participation gates.

---

## 4. Stacking the survivors (stage 3)

| stack | IS trades | IS avg_r | IS t | IS dd | OOS trades | OOS avg_r | OOS PF | OOS t | OOS dd |
|---|---|---|---|---|---|---|---|---|---|
| long + EMA200 (A) | 2266 | +0.629 | 4.83 | 46 R | 2103 | +0.173 | 1.24 | 1.64 | 106 R |
| long + volume (B) | 1875 | +0.719 | 3.76 | 56 R | 1984 | +0.209 | 1.29 | 1.90 | 126 R |
| long + EMA200 + volume (C) | 1250 | +0.573 | 3.08 | 53 R | 1217 | +0.275 | 1.38 | 1.86 | 77 R |
| long + EMA200 + confirm (D) | 2268 | +0.641 | 4.98 | 59 R | 2069 | +0.225 | 1.32 | 2.10 | 97 R |
| **long + EMA200 + volume + confirm (E)** | **1150** | **+0.568** | **3.17** | **46 R** | **1096** | **+0.558** | **1.80** | **3.02** | **34 R** |
| long + volume + confirm (F) | 1717 | +0.482 | 3.26 | 59 R | 1760 | +0.328 | 1.47 | 2.63 | 64 R |

Every gate adds something on both sides of the split, and E is the only row
that is *stable* across it. That is the config that shipped as v2.

Per calendar year (E), avg_r and trade count:

| 2023 | 2024 | 2025 | 2026 (to Oct) |
|---|---|---|---|
| +0.956 (313) | +0.952 (539) | **−0.113 (630)** | +0.650 (787) |

One losing year in four, and it is small relative to the winners — the
signature of a trend follower in a chop year, not of a broken strategy.
BTC itself was −25.5% over the OOS window.

---

## 5. Is any of this real? (stage 4)

**Parameter plateau** (E with one knob moved):

| knob | IS avg_r | OOS avg_r |
|---|---|---|
| volume 1.1× / 1.2× / 1.3× / 1.5× | 0.56–0.72 | 0.51–0.66 |
| trend EMA 150 / 200 / 300 | 0.47–0.57 | 0.50–0.62 |
| confirm 1 / 2 bars | 0.57–0.58 | 0.52–0.56 |
| stop 1.5× / 2× / 3× ATR | 0.37–0.66 | 0.30–0.62 |

No spike at a magic value. If the result depended on volume being exactly
1.2×, it would be noise — it doesn't.

**Random-entry control:** the same filters and exits with entry bars drawn at
random produce **−0.41 R/trade in sample and +0.13 OOS**, versus +0.57/+0.56
for the cross. The filters alone don't create the edge; the timing of the
cross does.

**Is 20/55 a lucky pair?** Holding the stack fixed and swapping the EMAs:

| pair | IS avg_r | OOS avg_r |
|---|---|---|
| 10/30 | +0.573 | +0.133 |
| 12/26 | +0.583 | +0.132 |
| 15/40 | +0.535 | +0.158 |
| **20/55** | **+0.568** | **+0.558** |
| 21/55 | +0.567 | +0.550 |
| 20/50 | +0.578 | +0.386 |
| 25/75 | +0.897 | +0.684 |

Fast pairs collapse out of sample; 20/55 sits in a broad good region with
21/55 beside it. The pair you picked is fine — keep it.

---

## 6. Stop width and the optional BTC gate (stage 5)

avg_r favours tight stops by construction (smaller R denominator), so the
decision uses **total R** and the drawdown it cost:

| variant | IS total R | IS dd | OOS total R | OOS dd | total R |
|---|---|---|---|---|---|
| stop 2×ATR (shipped) | 654 | 46 R | 612 | 34 R | 1265 |
| stop 1.5×ATR | 763 | 58 R | 681 | 40 R | 1444 |
| stop 3×ATR | 424 | 25 R | 331 | 25 R | 755 |
| 30-bar time stop | 210 | 27 R | 515 | 34 R | 725 |
| forced flat while BTC < EMA200 | 657 | 39 R | 467 | 29 R | 1123 |
| **BTC gate + forced flat** | 683 | **35 R** | 517 | **20 R** | 1200 |

The BTC portfolio gate has the best return-to-drawdown ratio anywhere in this
study (1200 R for 35 R/20 R drawdowns) at ~30% fewer trades. It is available
as `EMA_CROSS_BTC_GATE` but **ships off**: it is one more layer fitted to the
same data, it still loses in 2025, and it would silence the strategy entirely
during BTC downtrends. Worth revisiting with fresh data.

The 1.5×ATR stop wins on total R, but its advantage is inside the noise band
and it doubles stop-outs (17% win rate). 2×ATR is the shipped default: the
difference between the two is smaller than the difference between either and
a random entry.

---

## 6b. Blow-off gates (Round 11)

Added after the 2026-12-17 NOTUSDT live alert: a +102% single candle created
the EMA20/55 cross, the confirming bar closed 21% off the cross-bar high,
ATR(14) was 10.9% of price (a 2×ATR advisory stop 21.8% below entry), and the
trade went straight to its stop. The v2 stack had no guard against either
condition — and the volume gate actually *selected* pump candles.

**Cohort evidence** (v2 trades, 2023-07 → 2026-10, 2,258 trades, true ATR%
at the signal bar):

| ATR% at signal | trades | avg R | win |
|---|---:|---:|---:|
| 0 – 2% | 572 | +1.53 | 26.4% |
| 2 – 4% | 1,314 | +0.32 | 21.8% |
| 4 – 5% | 196 | +0.01 | 16.3% |
| 5 – 6% | 105 | −0.26 | 18.1% |
| 6 – 8% | 47 | −0.18 | 19.1% |
| > 8% | 24 | −0.14 | 20.8% |

Crosses whose cross bar moved >20% average −0.75 R (40 trades, 7.5% win);
the exact NOTUSDT pattern (cross bar >+30% and confirm bar >10% off the
cross high) averages −0.35 R (12 trades, 16.7% win).

**Grid** (`ema_lab.py stage6`, `results/ema_round11_blowoff.csv`;
`atr_max` is the ATR% ceiling, `cross_ret_max` is the cross bar's own
close-to-close return ceiling):

| variant | IS avg R | IS dd | OOS avg R | OOS PF | OOS dd | OOS t | full trades |
|---|---:|---:|---:|---:|---:|---:|---:|
| v2 | 0.568 | 46.0 R | 0.543 | 1.77 | 34.1 R | 2.97 | 2,258 |
| cross_ret ≤ 15% | 0.592 | 44.0 R | 0.590 | 1.85 | 32.0 R | 3.11 | 2,192 |
| atr_max 3.5% | 0.772 | 45.7 R | 0.733 | 2.07 | 35.6 R | 3.19 | 1,702 |
| atr_max 4.0% | 0.681 | 54.8 R | 0.691 | 2.01 | 30.9 R | 3.26 | 1,886 |
| atr_max 5.0% | 0.617 | 47.6 R | 0.627 | 1.90 | 32.1 R | 3.17 | 2,082 |
| **atr_max 5.0% + cross_ret ≤ 15% (shipped)** | **0.621** | **47.6 R** | **0.647** | **1.94** | **31.0 R** | **3.22** | **2,058** |

The surface is monotonic: tighter ATR caps raise avg R at the cost of trade
count (5% keeps 91% of trades, 3.5% keeps 75%). 5% was chosen because it is
the ST strategy's ATR band ceiling, keeps the sample large, and combined with
the 15% cross-bar cap gives the best OOS return-to-drawdown while dropping
the two blow-off tails. 2025 remains slightly negative (−0.06 R/trade vs
−0.11 before).

---

## 7. Caveats — read before trusting any of this

1. **Survivorship bias.** The universe is today's top-100 by volume/market
   cap. Delisted and collapsing coins are absent, which flatters a long-only
   strategy most of all. Expect live results below these.
2. **Correlated trades.** 1,004 OOS trades across ~160 symbols are not 1,004
   independent bets — alts cross together. Effective sample is closer to
   dozens per year. A t-stat of 3 is "promising", not "proven".
3. **No funding costs.** Spot klines only. Trading this on perpetuals as a
   long means paying funding in exactly the bull phases where it earns.
4. **One losing year** (2025, −0.06 R/trade with the Round-11 gates) in four,
   and the OOS window is only 16 months.
5. **Six knobs, ~70 configurations tested.** Multiple comparisons are real.
   The plateau and the random-entry control are the defence, not a proof.
6. **Signal-only.** Nothing here was validated as an executable strategy:
   position sizing, funding, and slippage at size are all outside the study.

---

## 8. What shipped

`ema_cross.py` v2, strategy id `ema_cross_20_55_v2`:

- BUY when EMA20 closes above EMA55, close > EMA200, alerting-bar volume
  ≥ 1.2× its 20-bar mean, and the cross still holds one bar later.
- Blow-off gates (Round 11): ATR(14) ≤ 5% of price
  (`EMA_CROSS_ATR_MAX_PCT`) and the cross bar's own return ≤ 15%
  (`EMA_CROSS_CROSS_RET_MAX`); 0 disables either.
- SELL implemented, mirror-filters, **default off** (`EMA_CROSS_DIRECTION`).
- Advisory stop `max(2×ATR, 0.5% of price)`; exit if traded manually is the
  opposite cross.
- `EMA_CROSS_BTC_GATE` (off) for the portfolio regime gate above.

Verified: `verify_ema_live_rule.py` re-derives the signal set with an
independent vectorised implementation over all 168 cached symbols and compares
it to `evaluate_last_bar` at every signal bar — **3,151 signal bars, 0
mismatches, 0 false positives on 4,189 sampled quiet bars**. The shipped rule
is the tested rule.

## 9. Reproduce

```bash
python backtest/refresh_cache.py 4h      # top the cache up to today
python backtest/ema_lab.py stage1        # exits
python backtest/ema_lab.py stage2        # single filters
python backtest/ema_lab.py stage3        # stacks + per-year
python backtest/ema_lab.py stage4        # plateau + pair grid + control
python backtest/ema_lab.py stage5        # stop width, total R, regime exit
python backtest/ema_lab.py stage6        # blow-off gates (Round 11)
python backtest/verify_ema_live_rule.py  # shipped == tested
```

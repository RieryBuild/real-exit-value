// Human-readable report for an exit evaluation (+ the JSON shape).

import { VERDICTS } from './exit.js';

const VERDICT_TEXT = {
  EXITABLE: 'you keep almost all of it — sell whenever',
  COSTLY: 'you lose a noticeable slice to impact + fees — split the sale or wait for deeper liquidity',
  THIN: 'half or less of the paper value survives — do NOT market-sell the full bag',
  TRAP: 'the paper value is a mirage — selling the full bag destroys most of it',
  EMPTY: 'nothing to sell',
};

export function formatReport(r) {
  const v = VERDICTS[r.verdict] ?? { emoji: '❓', label: r.verdict };
  const lines = [];
  const sym = r.token.symbol;
  const q = r.quoteToken.symbol;

  lines.push(`${v.emoji} ${v.label} — you keep ${r.keepPct}% of the paper value`);
  lines.push(`  bag      ${r.amountIn} ${sym}${r.wallet ? ` (wallet ${r.wallet})` : ' (--amount)'}${r.amountSource === 'wallet' ? '' : ''}`);
  lines.push(`  pool     ${r.pool.type.toUpperCase()} ${r.pool.address} (${r.chainName}, block ${r.block})`);
  if (r.pool.type === 'v3') {
    lines.push(`           fee ${r.pool.feePct}% · tick spacing ${r.pool.tickSpacing} · ticks crossed ${r.ticksCrossed}`);
  } else {
    lines.push(`           fee ${r.pool.feeBps / 100}% · reserves ${r.pool.reserve0.slice(0, 12)}… / ${r.pool.reserve1.slice(0, 12)}… (raw)`);
  }
  lines.push(`  spot     1 ${sym} = ${r.spotPrice.human} ${q}`);
  lines.push(`  paper    ${r.paperValue} ${q}  (bag × spot — what the portfolio tracker shows)`);
  lines.push(`  exit     ${r.exitGross} ${q}  (full-bag swap, before gas)`);
  if (r.gasCostQuote != null) {
    lines.push(`  gas      ~${r.gasCostQuote} ${q}  (${r.gasCostNative} ${r.native} @ ${r.gasPriceWei} wei, ~${r.gasUnits} gas)`);
    lines.push(`  net exit ${r.exitNet} ${q}`);
  } else {
    lines.push(`  gas      ~${r.gasCostNative} ${r.native} @ ${r.gasPriceWei} wei, ~${r.gasUnits} gas (not converted — quote is not the wrapped native)`);
    lines.push(`  net exit ${r.exitNet} ${q}  (gas NOT deducted — see gas line above)`);
  }
  lines.push(`  impact   ${r.priceImpactPct}%  (effective price 1 ${sym} = ${r.effectivePriceHuman} ${q})`);
  lines.push(`  pool fee ${r.feePaid} ${sym}`);
  if (r.exhausted) lines.push(`  sold     only ${r.sold} ${sym} of ${r.amountIn} — the pool ran out of liquidity`);
  lines.push('');
  lines.push(VERDICT_TEXT[r.verdict] ?? '');
  for (const w of r.warnings) lines.push(`  ! ${w}`);
  return lines.join('\n');
}

export function formatJson(r) {
  return JSON.stringify(r, null, 2);
}
